import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { join, resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

import { loadAppStylesheets } from "../../../test/browser-stylesheets";
import {
  CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  runChromeMeasurement,
} from "../../../test/chrome-measurement";

/**
 * 真实 Chromium 布局测试：用 Vite（含 Tailwind）把真实组件与 `app.css` 打成单文件 IIFE，
 * 注入到无头 Chrome 中执行并在页面内测量，避免 jsdom 无布局引擎导致的假通过。
 * Tauri 命令层以 `window.__invoke` 桩替换，其余组件、样式与 Tailwind 工具类均为真实产物。
 */

const ROOT = process.cwd();
const HARNESS_FILE = resolve(ROOT, "src/__studio-skills-layout-harness__.jsx");
const COMMAND_STUB_FILE = resolve(ROOT, "src/__studio-command-stub__.js");
const DIALOG_STUB_FILE = resolve(ROOT, "src/__studio-dialog-stub__.js");
const EVENT_STUB_FILE = resolve(ROOT, "src/__studio-event-stub__.js");

function src(path: string): string {
  return JSON.stringify(resolve(ROOT, "src", path));
}

const HARNESS_SOURCE = `
import { createRoot } from "react-dom/client";
import ${src("app/app.css")};
import { I18nProvider } from ${src("shared/i18n/i18n")};
import { StudioSkillDetail } from ${src("features/studio/skills/studio-skill-detail")};
import { StudioSkillAddDialog } from ${src("features/studio/skills/studio-skill-add-dialog")};

const out = document.getElementById("out");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function waitFor(read, label) {
  for (let index = 0; index < 100; index += 1) {
    const value = read();
    if (value) return value;
    await sleep(20);
  }
  throw new Error("timeout waiting for " + label);
}

function buttonByText(scope, text) {
  return [...scope.querySelectorAll("button")].find(
    (button) => button.textContent.trim() === text,
  );
}

function press(element) {
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
    const Ctor = type.startsWith("pointer") ? PointerEvent : MouseEvent;
    element.dispatchEvent(
      new Ctor(type, { bubbles: true, cancelable: true, button: 0, pointerType: "mouse", isPrimary: true }),
    );
  }
}

const LONG_CODE = "x".repeat(400);
const MARKDOWN = "# Title\\n\\nParagraph text.\\n\\n\`\`\`\\n" + LONG_CODE + "\\n\`\`\`\\n";

function skill(kind) {
  const managed = kind === "managed";
  return {
    id: managed ? 1 : 2,
    name: managed ? "managed-skill" : "local-skill",
    scope: "global",
    projectId: null,
    skillPaths: managed ? [] : [{ agentType: "codex", path: "/Users/me/.codex/skills/local-skill" }],
    sourceKind: kind,
    sourceOrigin: managed ? "git" : "local_scan",
    sourceUrl: null,
    managedPath: managed ? "/data/skills/managed-skill" : null,
    contentSha256: managed ? "sha-managed" : null,
    summary: "summary",
  };
}

function detailProps(kind) {
  const record = skill(kind);
  return {
    skill: record,
    contentState: {
      skillId: record.id,
      status: "ready",
      data: {
        skillId: record.id,
        content: MARKDOWN,
        editable: kind === "managed",
        resolvedPath: "/path/SKILL.md",
        contentSha256: null,
      },
      errorMessage: null,
      revision: 1,
    },
    refsState: {
      skillId: record.id,
      status: "ready",
      impact: { skillId: record.id, sourceKind: kind, location: "/loc", labelRefs: [], teamMemberRefs: [] },
    },
    onSaveContent: async () => undefined,
    onCheckUpdate: async () => undefined,
    onRequestDelete: () => undefined,
  };
}

function measureDetail(name, host, failures) {
  const detailRoot = host.children[1];
  const rootRect = detailRoot.getBoundingClientRect();
  const previews = [...detailRoot.querySelectorAll(".studio-md-preview")];
  const cards = [...detailRoot.querySelectorAll(".studio-card")];
  const pre = detailRoot.querySelector(".studio-md-preview pre");
  if (previews.length !== 1 || cards.length !== 3 || !pre) {
    failures.push(name + ": detail structure missing");
    return;
  }
  const epsilon = 1;
  cards.forEach((card, index) => {
    const rect = card.getBoundingClientRect();
    if (rect.right > rootRect.right + epsilon) {
      failures.push(name + ": card " + index + " exceeds detail column " + rect.right + " > " + rootRect.right);
    }
    if (card.scrollWidth > card.clientWidth + epsilon) {
      failures.push(name + ": card " + index + " horizontal overflow " + card.scrollWidth + " > " + card.clientWidth);
    }
  });
  const preview = previews[0];
  const previewRect = preview.getBoundingClientRect();
  if (previewRect.right > rootRect.right + epsilon) {
    failures.push(name + ": md-preview exceeds detail column " + previewRect.right + " > " + rootRect.right);
  }
  if (preview.scrollWidth > preview.clientWidth + epsilon) {
    failures.push(name + ": md-preview content spills " + preview.scrollWidth + " > " + preview.clientWidth);
  }
  const preRect = pre.getBoundingClientRect();
  if (preRect.right > previewRect.right + epsilon) {
    failures.push(name + ": pre wider than preview " + preRect.right + " > " + previewRect.right);
  }
  const overflowX = getComputedStyle(pre).overflowX;
  if (overflowX !== "auto" && overflowX !== "scroll") {
    failures.push(name + ": pre overflow-x is " + overflowX);
  }
  if (pre.scrollWidth <= pre.clientWidth + epsilon) {
    failures.push(name + ": pre is not locally scrollable " + pre.scrollWidth + " <= " + pre.clientWidth);
  }
}

async function runDetail(root) {
  const failures = [];
  root.render(
    <I18nProvider fixedLocale="zh">
      <div style={{ width: 800, padding: 8 }}>
        <div id="host-managed" className="studio-master-detail">
          <div />
          <StudioSkillDetail {...detailProps("managed")} />
        </div>
        <div id="host-local" className="studio-master-detail" style={{ marginTop: 16 }}>
          <div />
          <StudioSkillDetail {...detailProps("local")} />
        </div>
      </div>
    </I18nProvider>,
  );
  const managedHost = await waitFor(() => document.getElementById("host-managed"), "managed host");
  const previewButton = await waitFor(() => buttonByText(managedHost, "预览"), "preview toggle");
  press(previewButton);
  await waitFor(() => managedHost.querySelector(".studio-md-preview pre"), "managed preview pre");
  await waitFor(() => document.querySelector("#host-local .studio-md-preview pre"), "local preview pre");
  await sleep(100);
  measureDetail("managed", managedHost, failures);
  measureDetail("local", document.getElementById("host-local"), failures);
  return { failures };
}

async function runPopover(root) {
  const failures = [];
  const longName = "a-very-long-local-skill-name-" + "segment-".repeat(24) + "end";
  const records = [longName, "alpha-skill", "beta-skill", "gamma-skill"].map((name) => ({
    name,
    path: "/Users/me/.codex/skills/" + name,
    agentType: "codex",
    scope: "global",
    projectId: null,
    sourceRoot: "/Users/me/.codex/skills",
    description: null,
    userInvocable: true,
    disableModelInvocation: false,
    overridesGlobal: false,
  }));
  window.__invoke = async (command) => {
    if (command === "list_agent_skills") {
      return { skills: records, globalStatus: "ready", projectStatus: "idle", lastError: null };
    }
    return undefined;
  };
  root.render(
    <I18nProvider fixedLocale="zh">
      <StudioSkillAddDialog
        open
        existingSkillNames={[]}
        onOpenChange={() => undefined}
        onInstallFromGit={async () => undefined}
        onInstallFromZip={async () => undefined}
        onAddLocalSkill={async () => undefined}
        onRefreshLocalScan={async () => undefined}
      />
    </I18nProvider>,
  );
  const dialog = await waitFor(() => document.querySelector('[role="dialog"]'), "dialog");
  const localTab = await waitFor(() => buttonByText(dialog, "本地目录"), "local tab");
  press(localTab);
  const trigger = await waitFor(() => dialog.querySelector("#studio-local-skill-trigger"), "combobox trigger");
  press(trigger);
  const popup = await waitFor(() => document.querySelector('[data-slot="popover-content"]'), "popover content");
  await waitFor(() => popup.querySelectorAll('[role="option"]').length >= 4, "options");
  await sleep(100);

  const popupRect = popup.getBoundingClientRect();
  const triggerRect = trigger.getBoundingClientRect();
  const epsilon = 1;

  let portalHost = popup;
  while (portalHost.parentElement && portalHost.parentElement !== document.body) {
    portalHost = portalHost.parentElement;
  }
  if (portalHost.parentElement !== document.body) {
    failures.push("popover is not mounted under document.body");
  }
  if (dialog.contains(popup)) {
    failures.push("popover is rendered inside the dialog instead of a body portal");
  }
  if (
    popupRect.left < -epsilon ||
    popupRect.top < -epsilon ||
    popupRect.right > window.innerWidth + epsilon ||
    popupRect.bottom > window.innerHeight + epsilon
  ) {
    failures.push("popover outside viewport " + JSON.stringify(popupRect));
  }
  if (popupRect.width < triggerRect.width - epsilon) {
    failures.push("popover narrower than trigger " + popupRect.width + " < " + triggerRect.width);
  }
  const probes = [
    [popupRect.left + 6, popupRect.top + 6],
    [popupRect.right - 6, popupRect.top + 6],
    [popupRect.left + 6, popupRect.bottom - 6],
    [popupRect.right - 6, popupRect.bottom - 6],
    [(popupRect.left + popupRect.right) / 2, (popupRect.top + popupRect.bottom) / 2],
  ];
  probes.forEach(([x, y], index) => {
    const hit = document.elementFromPoint(x, y);
    if (!hit || !popup.contains(hit)) {
      failures.push("popover probe " + index + " is covered by " + (hit ? hit.tagName + "." + hit.className : "nothing"));
    }
  });
  const footer = dialog.querySelector('[data-slot="dialog-footer"]');
  if (!footer) {
    failures.push("dialog footer missing");
  }

  const options = [...popup.querySelectorAll('[role="option"]')];
  const longOption = options.find((option) => option.textContent.includes("a-very-long-local-skill-name"));
  const listbox = popup.querySelector('[role="listbox"]');
  const nameSpan = longOption ? longOption.querySelector("span.truncate") : null;
  if (!longOption || !nameSpan || !listbox) {
    failures.push("long option structure missing");
  } else {
    if (nameSpan.scrollWidth <= nameSpan.clientWidth + epsilon) {
      failures.push("long skill name is not truncated " + nameSpan.scrollWidth + " <= " + nameSpan.clientWidth);
    }
    if (getComputedStyle(nameSpan).textOverflow !== "ellipsis") {
      failures.push("long skill name has no ellipsis");
    }
    if (listbox.scrollWidth > listbox.clientWidth + epsilon) {
      failures.push("listbox horizontal overflow " + listbox.scrollWidth + " > " + listbox.clientWidth);
    }
    const optionRect = longOption.getBoundingClientRect();
    if (optionRect.right > popupRect.right + epsilon) {
      failures.push("long option exceeds popover " + optionRect.right + " > " + popupRect.right);
    }
  }
  return { failures };
}

async function main() {
  const root = createRoot(document.getElementById("root"));
  try {
    const result = window.__SCENARIO__ === "popover" ? await runPopover(root) : await runDetail(root);
    out.textContent = JSON.stringify(result);
  } catch (error) {
    out.textContent = JSON.stringify({
      failures: ["harness error: " + String(error && error.message).replace(/[<>&]/g, "_")],
    });
  }
}

// 测量完成后摘掉内联样式与脚本，避免 --dump-dom 输出体积超出同步子进程的输出缓冲上限。
void main().then(() => {
  document.querySelectorAll("style, script, #root").forEach((node) => node.remove());
});
`;

/**
 * esbuild 在 jsdom 测试环境中会因 `TextEncoder` 实例检查失败而无法运行，
 * 因此在独立的 Node 子进程中调用 Vite 构建，再把产物读回测试进程。
 */
const BUILD_SCRIPT = `
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { build } from "vite";

const files = new Map(JSON.parse(process.env.HARNESS_FILES));
const harnessFile = process.env.HARNESS_FILE;
const outDir = process.env.HARNESS_OUT_DIR;
const root = process.cwd();

const plugin = {
  name: "studio-skills-layout-harness",
  enforce: "pre",
  resolveId(source) {
    if (files.has(source)) return source;
    if (source.endsWith("/command-client")) return process.env.COMMAND_STUB_FILE;
    if (source === "@tauri-apps/plugin-dialog") return process.env.DIALOG_STUB_FILE;
    if (source === "@tauri-apps/api/event") return process.env.EVENT_STUB_FILE;
    return null;
  },
  load(id) {
    return files.get(id) ?? null;
  },
};

const result = await build({
  configFile: false,
  root,
  mode: "production",
  logLevel: "silent",
  plugins: [react(), tailwindcss(), plugin],
  resolve: { alias: { "@": join(root, "src") } },
  build: {
    write: false,
    minify: false,
    cssCodeSplit: false,
    reportCompressedSize: false,
    rollupOptions: {
      input: harnessFile,
      output: { format: "iife", inlineDynamicImports: true },
    },
  },
});
const outputs = (Array.isArray(result) ? result : [result]).flatMap((item) =>
  "output" in item ? item.output : [],
);
let js = "";
let css = "";
for (const item of outputs) {
  if (item.type === "chunk") js += item.code;
  else if (item.fileName.endsWith(".css")) css += String(item.source);
}
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "harness.js"), js);
writeFileSync(join(outDir, "harness.css"), css);
`;

const execFileAsync = promisify(execFile);
const BUILD_TIMEOUT_MS = 150_000;

/** 异步子进程构建：避免同步阻塞 vitest worker 事件循环而触发 worker 心跳超时。 */
async function buildHarnessAssets(): Promise<{ js: string; css: string }> {
  const outDir = mkdtempSync(join(tmpdir(), "redwhisk-studio-skills-build-"));
  try {
    const files: Array<[string, string]> = [
      [HARNESS_FILE, HARNESS_SOURCE],
      [
        COMMAND_STUB_FILE,
        "export async function invokeCommand(command, args) { return window.__invoke(command, args); }",
      ],
      [DIALOG_STUB_FILE, "export async function open() { return null; }"],
      [
        EVENT_STUB_FILE,
        "export async function listen() { return () => undefined; }",
      ],
    ];
    await execFileAsync(
      process.execPath,
      ["--input-type=module", "-e", BUILD_SCRIPT],
      {
        cwd: ROOT,
        encoding: "utf8",
        timeout: BUILD_TIMEOUT_MS,
        env: {
          ...process.env,
          HARNESS_FILES: JSON.stringify(files),
          HARNESS_FILE,
          HARNESS_OUT_DIR: outDir,
          COMMAND_STUB_FILE,
          DIALOG_STUB_FILE,
          EVENT_STUB_FILE,
        },
      },
    );
    const js = readFileSync(join(outDir, "harness.js"), "utf8");
    const css = readFileSync(join(outDir, "harness.css"), "utf8");
    if (js === "" || css === "") {
      throw new Error("studio skills layout harness build produced no assets");
    }
    return { js, css };
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}

interface LayoutMeasurement {
  failures: string[];
}

function measure(
  assets: { js: string; css: string },
  scenario: "detail" | "popover",
): LayoutMeasurement {
  const script = assets.js.replace(/<\/script/gi, "<\\/script");
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
${assets.css}
*, *::before, *::after { animation: none !important; transition: none !important; }
</style>
</head>
<body>
<div id="root"></div>
<pre id="out"></pre>
<script>window.__SCENARIO__ = ${JSON.stringify(scenario)};</script>
<script>
${script}
</script>
</body>
</html>`;
  return runChromeMeasurement<LayoutMeasurement>({
    html,
    tempPrefix: "redwhisk-studio-skills-layout-",
    windowSize: "1280,800",
    label: `studio skills ${scenario}`,
  });
}

describe("Studio 技能页真实浏览器布局", () => {
  let assets: { js: string; css: string };

  beforeAll(async () => {
    assets = await buildHarnessAssets();
  }, BUILD_TIMEOUT_MS + 10_000);

  it("harness 产物的 CSS 级联包含 app.css 导入的 studio.css", () => {
    const studioCss = loadAppStylesheets(["src/shared/styles/studio.css"]);
    expect(studioCss).toContain(".studio-md-preview");
    expect(assets.css).toContain(".studio-md-preview");
    expect(assets.css).toContain(".studio-card__body");
  });

  it(
    "本机只读预览与托管预览注入超长无空格代码块时不撑破卡片，`<pre>` 局部横向滚动",
    () => {
      expect(measure(assets, "detail").failures).toEqual([]);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );

  it(
    "添加技能弹窗本地目录下拉浮层挂 body、位于视口内、不被底栏遮挡、不窄于触发器且长名省略",
    () => {
      expect(measure(assets, "popover").failures).toEqual([]);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );
});
