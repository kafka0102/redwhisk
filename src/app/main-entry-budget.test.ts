import { execFile } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const ROOT = process.cwd();
const HOOK_TIMEOUT_MS = 240_000;
const CHILD_TIMEOUT_MS = 210_000;
// 实测入口 index-*.js 约 322 KB，session-monitor-surface-*.js 约 5 KB；设防回退预算上限。
const ENTRY_JS_BUDGET_BYTES = 450 * 1024;
const MONITOR_JS_BUDGET_BYTES = 30 * 1024;

const WORKBENCH_ENTRY = "src/app/single-window/single-window-workbench-app.tsx";
const MONITOR_ENTRY =
  "src/features/agents/session-notifications/session-monitor-surface.tsx";
const SESSIONS_ENTRY =
  "src/features/agents/single-window/single-window-sessions-pane.tsx";
const feat = (p: string): string => `src/features/${p}`;

const HEAVY_DEPS_ALL =
  "monaco-editor,@monaco-editor/react,quill,@xterm,react-markdown,remark-gfm,highlight.js,react-arborist,mermaid".split(
    ",",
  );
const HEAVY_DEPS_SESSIONS =
  "@xterm,@monaco-editor/react,monaco-editor,react-arborist,quill,mermaid".split(
    ",",
  );
const VENDOR_CHUNKS =
  "vendor-xterm,vendor-markdown,vendor-monaco,vendor-quill,vendor-arborist,vendor-mermaid".split(
    ",",
  );
const FORBIDDEN_NM_RE =
  /\/node_modules\/(?:@xterm|react-markdown|remark-gfm|highlight\.js|react-arborist|monaco-editor|@monaco-editor|quill|mermaid)(?:\/|$)/;
const EXT_CANDIDATES =
  ".ts,.tsx,.js,.jsx,.mts,.mjs,.cts,.cjs,/index.ts,/index.tsx,/index.js,/index.jsx".split(
    ",",
  );

interface ChunkInfo {
  readonly fileName: string;
  readonly isEntry: boolean;
  readonly facadeModuleId: string | null;
  readonly moduleIds: readonly string[];
  readonly imports: readonly string[];
  readonly importedCss: readonly string[];
  readonly byteLength: number;
}
interface BuildSummary {
  readonly warnings: readonly string[];
  readonly chunks: readonly ChunkInfo[];
  readonly cssByName: Readonly<Record<string, string>>;
}

const astCache = new Map<string, readonly string[]>();
const norm = (p: string): string => p.replace(/\\/g, "/");
const readSrc = (rel: string): string =>
  fs.readFileSync(resolve(ROOT, rel), "utf8");
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const toRel = (abs: string): string =>
  norm(abs).startsWith(`${norm(ROOT)}/`)
    ? norm(abs).slice(norm(ROOT).length + 1)
    : norm(abs);

/** 断言 `file | dynImport1,dynImport2 | bannedStaticSymbol1,bannedStaticSymbol2` 规则。 */
function assertLazySpecs(specs: readonly string[]): void {
  for (const row of specs) {
    const [file, mods, banned = ""] = row.split(" | ");
    const src = readSrc(file);
    expect(src, file).toMatch(/lazy\(/);
    for (const m of mods.split(","))
      expect(src, `${file}->${m}`).toMatch(
        new RegExp(`import\\(["']${esc(m)}["']\\)`),
      );
    for (const s of banned ? banned.split(",") : []) {
      expect(src, `${file}!${s}`).not.toMatch(
        new RegExp(`import\\s*\\{[^}]*\\b${esc(s)}\\b[^}]*\\}\\s*from`),
      );
    }
  }
}

/** 断言 `file | lazyHelperModule | bannedDirectMod1,bannedDirectMod2` 规则。 */
function assertDelegatedSpecs(specs: readonly string[]): void {
  for (const row of specs) {
    const [file, via, banned] = row.split(" | ");
    const src = readSrc(file);
    expect(src, `${file}->${via}`).toMatch(
      new RegExp(`from\\s+["']${esc(via)}["']`),
    );
    for (const m of banned.split(",")) {
      expect(src, `${file}!${m}`).not.toMatch(
        new RegExp(`from\\s+["'][^"']*${esc(m)}["']`),
      );
    }
  }
}

function getRuntimeSpecifiers(filePath: string): readonly string[] {
  const cached = astCache.get(filePath);
  if (cached) return cached;
  const kind = filePath.endsWith(".tsx")
    ? ts.ScriptKind.TSX
    : filePath.endsWith(".jsx")
      ? ts.ScriptKind.JSX
      : /\.[cm]?js$/.test(filePath)
        ? ts.ScriptKind.JS
        : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(
    filePath,
    fs.readFileSync(filePath, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    kind,
  );
  const specs: string[] = [];
  for (const s of sf.statements) {
    if (ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier)) {
      const c = s.importClause;
      const nb = c?.namedBindings;
      if (
        !c ||
        (!c.isTypeOnly &&
          (Boolean(c.name) ||
            (nb !== undefined &&
              (ts.isNamespaceImport(nb) ||
                nb.elements.some((e) => !e.isTypeOnly)))))
      ) {
        specs.push(s.moduleSpecifier.text);
      }
    } else if (
      ts.isExportDeclaration(s) &&
      s.moduleSpecifier &&
      ts.isStringLiteral(s.moduleSpecifier)
    ) {
      const ec = s.exportClause;
      if (
        !s.isTypeOnly &&
        (!ec ||
          ts.isNamespaceExport(ec) ||
          ec.elements.some((e) => !e.isTypeOnly))
      ) {
        specs.push(s.moduleSpecifier.text);
      }
    } else if (
      ts.isImportEqualsDeclaration(s) &&
      !s.isTypeOnly &&
      ts.isExternalModuleReference(s.moduleReference) &&
      ts.isStringLiteral(s.moduleReference.expression)
    ) {
      specs.push(s.moduleReference.expression.text);
    }
  }
  astCache.set(filePath, specs);
  return specs;
}

function resolveLocal(fromFile: string, spec: string): string | null {
  const base = spec.startsWith("@/")
    ? resolve(ROOT, "src", spec.slice(2))
    : resolve(dirname(fromFile), spec);
  if (fs.existsSync(base) && fs.statSync(base).isFile()) return base;
  for (const ext of EXT_CANDIDATES)
    if (fs.existsSync(`${base}${ext}`)) return `${base}${ext}`;
  return null;
}

function assertClosure(
  entryRel: string,
  mustReach: readonly string[],
  bannedDeps: readonly string[],
  forbiddenTargets: readonly string[] = [],
  forbiddenPrefix?: string,
): void {
  const entryAbs = resolve(ROOT, entryRel);
  const reached = new Map<string, readonly string[]>([[entryAbs, [entryRel]]]);
  const externals = new Map<string, readonly string[]>();
  const queue = [entryAbs];
  while (queue.length > 0) {
    const cur = queue.shift();
    if (!cur || !/\.(?:[cm]?[jt]sx?)$/.test(cur)) continue;
    const chain = reached.get(cur) ?? [toRel(cur)];
    for (const spec of getRuntimeSpecifiers(cur)) {
      if (
        !spec.startsWith("@/") &&
        !spec.startsWith("./") &&
        !spec.startsWith("../")
      ) {
        if (!externals.has(spec)) externals.set(spec, [...chain, spec]);
        continue;
      }
      const target = resolveLocal(cur, spec);
      if (!target)
        throw new Error(`Cannot resolve "${spec}" from "${toRel(cur)}"`);
      if (!reached.has(target)) {
        reached.set(target, [...chain, toRel(target)]);
        queue.push(target);
      }
    }
  }
  for (const req of mustReach)
    expect(reached.has(resolve(ROOT, req)), `${entryRel} -> ${req}`).toBe(true);
  const depHits = [...externals.entries()].flatMap(([spec, chain]) =>
    bannedDeps
      .filter((d) => spec === d || spec.startsWith(`${d}/`))
      .map((d) => ({ d, spec, chain })),
  );
  expect(depHits).toEqual([]);
  const targetHits = forbiddenTargets.flatMap((t) => {
    const chain = reached.get(resolve(ROOT, t));
    return chain ? [{ t, chain }] : [];
  });
  expect(targetHits).toEqual([]);
  if (forbiddenPrefix) {
    const p = `${norm(resolve(ROOT, forbiddenPrefix))}/`;
    const leaks = [...reached.entries()]
      .filter(([a]) => norm(a).startsWith(p))
      .map(([a, c]) => ({ f: toRel(a), c }));
    expect(leaks).toEqual([]);
  }
}

const VITE_SCRIPT = `
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { build, createLogger } from "vite";
const warnings = [], logger = createLogger("silent", { allowClearScreen: false });
const w0 = logger.warn.bind(logger), w1 = logger.warnOnce.bind(logger);
logger.warn = (m, o) => { warnings.push(String(m)); w0(m, o); };
logger.warnOnce = (m, o) => { warnings.push(String(m)); w1(m, o); };
const res = await build({
  configFile: resolve(process.cwd(), "vite.config.ts"),
  root: process.cwd(), mode: "production", logLevel: "silent", customLogger: logger,
  build: { write: false, reportCompressedSize: false, rollupOptions: { onwarn(w) { warnings.push(\`\${w.code ?? "WARN"}: \${w.message}\`); } } },
});
const out = (Array.isArray(res) ? res : [res]).flatMap((r) => ("output" in r ? r.output : []));
const chunks = [], cssByName = {};
for (const i of out) {
  if (i.type === "chunk") chunks.push({ fileName: i.fileName, isEntry: i.isEntry, facadeModuleId: i.facadeModuleId, moduleIds: i.moduleIds, imports: i.imports, importedCss: Array.from(i.viteMetadata?.importedCss ?? []), byteLength: Buffer.byteLength(i.code, "utf8") });
  else if (i.fileName.endsWith(".css")) cssByName[i.fileName] = typeof i.source === "string" ? i.source : Buffer.from(i.source).toString("utf8");
}
writeFileSync(process.env.BUDGET_OUT, JSON.stringify({ warnings, chunks, cssByName }));
`;

async function runViteBuild(): Promise<BuildSummary> {
  const summaryCachePath = process.env.REDWHISK_ENTRY_BUDGET_SUMMARY_FILE;
  if (summaryCachePath && fs.existsSync(summaryCachePath)) {
    return JSON.parse(
      fs.readFileSync(summaryCachePath, "utf8"),
    ) as BuildSummary;
  }
  const dir = fs.mkdtempSync(join(tmpdir(), "redwhisk-vite-budget-"));
  const out = join(dir, "summary.json");
  try {
    await execFileAsync(
      process.execPath,
      ["--input-type=module", "-e", VITE_SCRIPT],
      {
        cwd: ROOT,
        encoding: "utf8",
        timeout: CHILD_TIMEOUT_MS,
        maxBuffer: 32 * 1024 * 1024,
        env: { ...process.env, BUDGET_OUT: out },
      },
    );
    const summary = JSON.parse(fs.readFileSync(out, "utf8")) as BuildSummary;
    if (summaryCachePath) {
      const tmpCache = `${summaryCachePath}.tmp`;
      fs.writeFileSync(tmpCache, JSON.stringify(summary));
      fs.renameSync(tmpCache, summaryCachePath);
    }
    return summary;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function getCoreChunks(chunks: readonly ChunkInfo[]) {
  const find = (suffix: string): ChunkInfo => {
    const hit =
      chunks.find(
        (c) =>
          c.facadeModuleId !== null && norm(c.facadeModuleId).endsWith(suffix),
      ) ??
      chunks.find((c) => c.moduleIds.some((id) => norm(id).endsWith(suffix)));
    if (!hit) throw new Error(`Missing chunk for ${suffix}`);
    return hit;
  };
  const entry = chunks.find((c) => c.isEntry);
  if (!entry) throw new Error("Missing entry chunk");
  return {
    entry,
    workbench: find(`/${WORKBENCH_ENTRY}`),
    monitor: find(`/${MONITOR_ENTRY}`),
  };
}

interface ChunkClosureNode {
  readonly chunk: ChunkInfo;
  readonly chain: readonly string[];
}

function traceChunkClosure(
  root: ChunkInfo,
  byName: ReadonlyMap<string, ChunkInfo>,
): ChunkClosureNode[] {
  const seen = new Set([root.fileName]);
  const q: ChunkClosureNode[] = [{ chunk: root, chain: [root.fileName] }];
  const res: ChunkClosureNode[] = [];
  while (q.length > 0) {
    const cur = q.shift();
    if (!cur) continue;
    res.push(cur);
    for (const imp of cur.chunk.imports) {
      if (!seen.has(imp)) {
        seen.add(imp);
        const n = byName.get(imp);
        if (n) {
          q.push({ chunk: n, chain: [...cur.chain, n.fileName] });
        }
      }
    }
  }
  return res;
}

const formatModuleSample = (chunk: ChunkInfo): string =>
  chunk.moduleIds
    .map((id) => toRel(id))
    .slice(0, 8)
    .join(", ");

const VENDOR_PACKAGE_RULES: ReadonlyArray<
  readonly [vendorChunk: string, pattern: RegExp]
> = [
  ["vendor-mermaid", /\/node_modules\/(?:mermaid|@mermaid-js)\//],
  ["vendor-xterm", /\/node_modules\/@xterm\//],
  ["vendor-monaco", /\/node_modules\/(?:@monaco-editor|monaco-editor)\//],
  ["vendor-quill", /\/node_modules\/(?:quill|parchment|quill-delta)\//],
  ["vendor-arborist", /\/node_modules\/react-arborist\//],
];

const isVendorFile = (file: string, vendor: string): boolean =>
  new RegExp(`(?:^|/)${vendor}-[^/]+\\.js$`).test(file);

describe("main entry startup budget", () => {
  it("does not eagerly import monaco-editor or workbench surfaces on the app entry path", () => {
    const mainSrc = readSrc("src/main.tsx");
    expect(mainSrc).not.toMatch(
      /monaco-editor-setup|monaco-editor|configureMonacoEditor/,
    );
    expect(mainSrc).toMatch(/import \{ App \} from "\.\/app\/app"/);
    assertLazySpecs([
      "src/app/app.tsx | ./single-window/single-window-workbench-app,../features/agents/session-notifications/session-monitor-surface",
    ]);
    const appSrc = readSrc("src/app/app.tsx");
    expect(appSrc).toMatch(/useLayoutEffect\(/);
    expect(appSrc).toMatch(/session-monitor-window/);
  });

  it("keeps non-default views behind dynamic import() on the single-window entry path", () => {
    assertLazySpecs([
      "src/app/single-window/single-window-workspace-project-view.tsx | ../../features/code/code-activity,../../features/changes/changes-activity",
      "src/app/single-window/single-window-terminal-host-pane.tsx | ../../features/terminals/project-terminals-activity",
      `${WORKBENCH_ENTRY} | ../../features/settings/unified-settings-activity,../../features/studio/studio-activity,../../features/agents/single-window/single-window-sessions-pane | SingleWindowSessionsPane`,
      `${feat("agents/workflow-run/workflow-bridge-lazy-views.ts")} | ./team-collab-overview-panel,./workflow-member-tab-host`,
      `${feat("issues/change-request-panel.tsx")} | ./change-request-detail | ChangeRequestDetailPage`,
    ]);
    assertDelegatedSpecs([
      `${feat("agents/workflow-run/use-workflow-bridge-actions.tsx")} | ./workflow-bridge-lazy-views | ./team-collab-overview-panel,./workflow-member-tab-host`,
    ]);
    expect(readSrc(WORKBENCH_ENTRY)).toMatch(
      /import \{ SingleWindowIssuesView \} from "\.\/single-window-issues-view"/,
    );
  });

  it("keeps issue detail pages behind dynamic import() on the issues activity path", () => {
    assertLazySpecs([
      `${feat("issues/issues-activity.tsx")} | ./issue-detail/issue-editable-page | IssueEditablePage,IssueReadOnlyPage`,
      `${feat("issues/issues-activity-readonly-slot.tsx")} | ./issue-detail/issue-read-only-page | IssueReadOnlyPage`,
    ]);
  });

  it("keeps heavy session editors, terminals, diffs and file tree behind dynamic import()", () => {
    assertLazySpecs([
      `${feat("agents/session-pane/session-workspace-pane.tsx")} | ./agent-tui-session-view | AgentTuiSessionView`,
      `${feat("agents/workflow-run/workflow-member-tab-host.tsx")} | ../session-pane/agent-tui-session-view | AgentTuiSessionView`,
      `${feat("agents/session-workspace/session-workspace-lazy-views.ts")} | ./session-file-viewer,../../../shared/workspace/multi-diff-viewer,./session-change-diff,./session-terminal-tab`,
      `${feat("agents/session-side-panel/session-side-panel.tsx")} | ../session-workspace/session-file-tree-panel | SessionFileTreePanel`,
    ]);
    assertDelegatedSpecs([
      `${feat("agents/single-window/use-single-window-session-actions.tsx")} | ../session-workspace/session-workspace-lazy-views | session-terminal-tab`,
      `${feat("agents/session-workspace/session-workspace-tabs.tsx")} | ./session-workspace-lazy-views | ./session-file-viewer,multi-diff-viewer,./session-change-diff`,
    ]);
  });

  it("isolates src/main.tsx static ES value closure from heavy deps and both lazy surfaces", () => {
    assertClosure("src/main.tsx", ["src/app/app.tsx"], HEAVY_DEPS_ALL, [
      WORKBENCH_ENTRY,
      MONITOR_ENTRY,
    ]);
  });

  it("isolates SingleWindowWorkbenchApp static ES value closure from heavy deps and lazy views", () => {
    const lazyTargets =
      "agents/single-window/single-window-sessions-pane.tsx,agents/workflow-run/team-collab-overview-panel.tsx,agents/workflow-run/workflow-member-tab-host.tsx,issues/change-request-detail.tsx,settings/unified-settings-activity.tsx,studio/studio-activity.tsx,code/code-activity.tsx,changes/changes-activity.tsx,terminals/project-terminals-activity.tsx,issues/issue-detail/issue-editable-page.tsx,issues/issue-detail/issue-read-only-page.tsx"
        .split(",")
        .map(feat);
    assertClosure(
      WORKBENCH_ENTRY,
      ["src/app/single-window/single-window-issues-view.tsx"],
      HEAVY_DEPS_ALL,
      lazyTargets,
    );
  });

  it("isolates SessionMonitorSurface static ES value closure from heavy deps and workbench modules", () => {
    assertClosure(
      MONITOR_ENTRY,
      [feat("agents/session-notifications/agent-session-monitor-button.tsx")],
      HEAVY_DEPS_ALL,
      [],
      "src/app/single-window",
    );
  });

  it("isolates SingleWindowSessionsPane static ES value closure from heavy tool panels", () => {
    const toolTargets =
      "agents/session-pane/agent-tui-session-view.tsx,agents/session-workspace/session-terminal-tab.tsx,agents/session-workspace/session-file-viewer.tsx,agents/session-workspace/session-change-diff.tsx,agents/session-workspace/session-file-tree-panel.tsx"
        .split(",")
        .map(feat)
        .concat(["src/shared/workspace/multi-diff-viewer.tsx"]);
    assertClosure(
      SESSIONS_ENTRY,
      [feat("agents/session-pane/agents-session-pane.tsx")],
      HEAVY_DEPS_SESSIONS,
      toolTargets,
    );
  });

  it("isolates StudioActivity static ES value closure from markdown deps and lazy section panels", () => {
    const studioPanelTargets =
      "studio/agents/studio-agents-panel.tsx,studio/skills/studio-skills-panel.tsx,studio/teams/studio-teams-panel.tsx,studio/studio-labels-panel.tsx,studio/workflows/studio-workflows-panel.tsx"
        .split(",")
        .map(feat);
    assertClosure(
      feat("studio/studio-activity.tsx"),
      [],
      ["react-markdown", "remark-gfm"],
      studioPanelTargets,
    );
    assertLazySpecs([
      `${feat("studio/studio-activity-lazy-views.ts")} | ./agents/studio-agents-panel,./skills/studio-skills-panel,./teams/studio-teams-panel,./studio-labels-panel,./workflows/studio-workflows-panel`,
    ]);
    assertDelegatedSpecs([
      `${feat("studio/studio-activity.tsx")} | ./studio-activity-lazy-views | ./agents/studio-agents-panel,./skills/studio-skills-panel,./teams/studio-teams-panel,./studio-labels-panel,./workflows/studio-workflows-panel`,
    ]);
  });
});

describe("vite production bundle isolation", () => {
  let summary: BuildSummary;
  beforeAll(async () => {
    summary = await runViteBuild();
  }, HOOK_TIMEOUT_MS);

  it("emits zero Circular chunk warnings and builds all vendor-* chunks as non-entry chunks", () => {
    expect(summary.warnings.filter((w) => /circular chunk/i.test(w))).toEqual(
      [],
    );
    for (const vendor of VENDOR_CHUNKS) {
      const matched = summary.chunks.filter((c) =>
        isVendorFile(c.fileName, vendor),
      );
      expect(matched.length).toBeGreaterThanOrEqual(1);
      for (const c of matched) {
        expect(c.isEntry).toBe(false);
        expect(c.byteLength).toBeGreaterThan(0);
      }
    }
  });

  it("keeps entry, workbench, and session-monitor static chunk closures free of heavy vendors", () => {
    const byName = new Map(summary.chunks.map((c) => [c.fileName, c]));
    const { entry, workbench, monitor } = getCoreChunks(summary.chunks);
    const namedClosures: ReadonlyArray<
      readonly [name: string, nodes: ChunkClosureNode[]]
    > = [
      ["entry", traceChunkClosure(entry, byName)],
      ["workbench", traceChunkClosure(workbench, byName)],
      ["monitor", traceChunkClosure(monitor, byName)],
    ];
    const diagnostics: string[] = [];
    for (const [rootName, nodes] of namedClosures) {
      for (const { chunk, chain } of nodes) {
        const forbiddenModules = chunk.moduleIds
          .map(norm)
          .filter((id) => FORBIDDEN_NM_RE.test(id))
          .map((id) => toRel(id));
        if (forbiddenModules.length > 0) {
          diagnostics.push(
            `[${rootName}] ${chain.join(" -> ")} 包含禁止依赖 [${forbiddenModules.join(", ")}]（chunk 模块样本: ${formatModuleSample(chunk)}）`,
          );
        }
        const leakedVendors = VENDOR_CHUNKS.flatMap((v) => [
          ...(isVendorFile(chunk.fileName, v) ? [chunk.fileName] : []),
          ...chunk.imports.filter((i) => isVendorFile(i, v)),
        ]);
        if (leakedVendors.length > 0) {
          diagnostics.push(
            `[${rootName}] ${chain.join(" -> ")} 静态引入重依赖分块 [${leakedVendors.join(", ")}]（chunk 模块样本: ${formatModuleSample(chunk)}）`,
          );
        }
      }
    }
    expect(diagnostics).toEqual([]);

    const entryFiles = new Set(
      namedClosures[0][1].map((n) => n.chunk.fileName),
    );
    expect(entryFiles.has(workbench.fileName)).toBe(false);
    expect(entryFiles.has(monitor.fileName)).toBe(false);
    expect(
      new Set(namedClosures[2][1].map((n) => n.chunk.fileName)).has(
        workbench.fileName,
      ),
    ).toBe(false);
  });

  it("keeps heavy vendor packages and scoped sub-packages inside their dedicated vendor-* chunks", () => {
    const leaks: string[] = [];
    for (const chunk of summary.chunks) {
      for (const [vendorChunk, pattern] of VENDOR_PACKAGE_RULES) {
        if (isVendorFile(chunk.fileName, vendorChunk)) continue;
        const hits = chunk.moduleIds.map(norm).filter((id) => pattern.test(id));
        if (hits.length > 0) {
          const srcSample = chunk.moduleIds
            .map(toRel)
            .filter((rel) => rel.startsWith("src/"))
            .slice(0, 5);
          leaks.push(
            `${chunk.fileName} 混入应归属 ${vendorChunk} 的依赖 [${hits.map(toRel).slice(0, 4).join(", ")}]（同分块 src 模块: ${srcSample.join(", ") || "无"}）`,
          );
        }
      }
    }
    expect(leaks).toEqual([]);
  });

  it("keeps entry CSS transparent for session-monitor-window without workbench selectors", () => {
    const { entry } = getCoreChunks(summary.chunks);
    const entryCss = entry.importedCss
      .map((n) => summary.cssByName[n])
      .filter((s): s is string => s !== undefined);
    expect(entryCss.length).toBeGreaterThanOrEqual(1);
    const cssText = entryCss.join("\n");
    expect(cssText).toContain(":root.session-monitor-window");
    expect(cssText).toContain("body.session-monitor-window");
    expect(cssText).toMatch(
      /session-monitor-window[^{]*\{[^}]*background:\s*(?:transparent|0\s+0|none)\b/i,
    );
    for (const sel of ".sw-workbench,.issues-board,.code-workspace,.agents-sidebar".split(
      ",",
    ))
      expect(cssText).not.toContain(sel);
  });

  it("enforces entry and session-monitor JS byte budgets", () => {
    const { entry, monitor } = getCoreChunks(summary.chunks);
    expect(entry.byteLength).toBeGreaterThan(0);
    expect(entry.byteLength).toBeLessThanOrEqual(ENTRY_JS_BUDGET_BYTES);
    expect(monitor.byteLength).toBeGreaterThan(0);
    expect(monitor.byteLength).toBeLessThanOrEqual(MONITOR_JS_BUDGET_BYTES);
  });
});
