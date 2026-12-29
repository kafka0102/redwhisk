#!/usr/bin/env node
// 基于 scripts/check-diff-gate-checklist.mjs --scope <frontend|rust> --json 的确定性单点变异自证 CLI。
// 对每条可变异项（前端 compound-gate / optional-default / optional-prop-wiring / optional-call / effect-guard / fallback-chain；
// Rust compound-gate / .unwrap_or(bool) fallback-chain）
// 临时就地变异 -> 运行聚焦单测 -> 在 finally（及中断信号）中按原始 Buffer 逐字节还原。
//
// 完成后写入按树态指纹绑定的逐项凭证（前端默认 `<git-dir>/redwhisk-mutation-stamp.json`，
// Rust 默认 `<git-dir>/redwhisk-rust-mutation-stamp.json`），供审查只读复用（--print-stamp）
// 与调试期增量重跑幸存项（--rerun-survived / --only）。
//
// 用法:
//   node scripts/run-diff-mutations.mjs [--scope frontend] --tests <t1> [t2 ...] [--cached | --from <ref> | --base <ref> | --files f1 ...] [--rerun-survived] [--only <file[:line]> ... [--merge-stamp]] [--dry-run] [--json]
//   node scripts/run-diff-mutations.mjs --scope rust --cargo-filter <f1> [f2 ...] [--cached | --from <ref> | --base <ref> | --files f1 ...] [--rerun-survived] [--only <file[:line]> ... [--merge-stamp]] [--dry-run] [--json]
//   node scripts/run-diff-mutations.mjs [--scope <frontend|rust>] --print-stamp [--json]

import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const SCRIPT_DIR = import.meta.dirname;
const CHECKLIST_SCRIPT = path.join(SCRIPT_DIR, "check-diff-gate-checklist.mjs");
const REPO_ROOT = process.env.DIFF_MUTATIONS_REPO_ROOT
  ? path.resolve(process.env.DIFF_MUTATIONS_REPO_ROOT)
  : path.resolve(SCRIPT_DIR, "..");

const VALID_SCOPES = new Set(["frontend", "rust"]);

function printHelp() {
  console.log(
    [
      "用法:",
      "  node scripts/run-diff-mutations.mjs [--scope frontend] [--tests <t1> [t2 ...] | --auto-tests] [--cached | --from <ref> | --base <ref> | --files f1 ...] [--rerun-survived] [--only <file[:line]> ...] [--dry-run] [--json]",
      "  node scripts/run-diff-mutations.mjs --scope rust --cargo-filter <f1> [f2 ...] [--cached | --from <ref> | --base <ref> | --files f1 ...] [--rerun-survived] [--only <file[:line]> ...] [--dry-run] [--json]",
      "  node scripts/run-diff-mutations.mjs [--scope <frontend|rust>] --print-stamp [--json]",
      "",
      "选项:",
      "  --scope <frontend|rust>   选择变异范围（默认 frontend；rust 使用独立凭证 redwhisk-rust-mutation-stamp.json）",
      "  --tests <t1> [t2 ...]     前端聚焦单测文件路径（支持空格或逗号分隔；frontend 非 --dry-run / --print-stamp / --auto-tests 时必填）",
      "  --cargo-filter <f1> ...   Rust --lib 测试过滤名（支持空格或逗号分隔；rust 非 --dry-run / --print-stamp 时必填）",
      "  --auto-tests              自动合并上次凭证测试、当前 diff 变更单测与同目录/共享跨目录引用单测（仅 frontend，可与 --tests 取并集）",
      "  --cached                  仅变异暂存区 diff 检出项",
      "  --from / --base <ref>     变异 <ref>..HEAD diff 检出项",
      "  --files <f1> [f2 ...]     变异显式指定的生产文件",
      "  --rerun-survived          读取凭证，仅重跑上轮 SURVIVED 项及新增项（可与 --only 及可选 --merge-stamp 联用限定文件/行范围；生产代码或模式变更自动回落全量）",
      "  --only <file[:line]> ...  仅执行指定文件（可选精确行号）的变异，默认不覆写完整凭证（可与 --rerun-survived 联用）",
      "  --merge-stamp             配合 --only 按相同 prodFingerprint 增量合并写入凭证；全部变异覆齐时置 complete=true",
      "  --print-stamp             只读查询当前树态与最近一次变异凭证及逐项 KILLED/SURVIVED 明细",
      "  --dry-run                 仅列出计划变异项与跳过项，不修改文件也不跑测试",
      "  --json                    以 JSON 格式输出变异汇总或凭证结果",
      "  -h, --help                显示帮助信息",
      "",
      "环境变量:",
      "  DIFF_MUTATIONS_REPO_ROOT  覆盖目标仓库根目录（测试用）",
      "  DIFF_MUTATIONS_TEST_CMD   覆盖单测命令（通过 sh -c 执行，测试用）",
      "  DIFF_MUTATIONS_STAMP_FILE      覆盖变异凭证 JSON 路径（默认 frontend: <git-dir>/redwhisk-mutation-stamp.json；rust: <git-dir>/redwhisk-rust-mutation-stamp.json）",
      "  DIFF_MUTATIONS_NO_EQUIV_FILTER 设 1 关闭等价变异静态过滤（默认过滤 typeof number 与纯判空 = null）",
    ].join("\n"),
  );
}

function appendSplitItems(target, raw) {
  for (const part of String(raw).split(",")) {
    const trimmed = part.trim();
    if (trimmed) target.push(trimmed);
  }
}

function parseArgs(argv) {
  const tests = [];
  const cargoFilters = [];
  const files = [];
  const onlySpecs = [];
  let scope = "frontend";
  let mode = "worktree";
  let fromRef = "";
  let dryRun = false;
  let json = false;
  let rerunSurvived = false;
  let mergeStamp = false;
  let autoTests = false;
  let printStamp = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--scope") {
      scope = argv[i + 1] ?? "";
      i += 1;
    } else if (arg.startsWith("--scope=")) {
      scope = arg.slice("--scope=".length);
    } else if (arg === "--tests") {
      for (let j = i + 1; j < argv.length; j += 1) {
        if (argv[j].startsWith("-")) break;
        appendSplitItems(tests, argv[j]);
        i = j;
      }
    } else if (arg.startsWith("--tests=")) {
      appendSplitItems(tests, arg.slice("--tests=".length));
    } else if (arg === "--cargo-filter") {
      for (let j = i + 1; j < argv.length; j += 1) {
        if (argv[j].startsWith("-")) break;
        appendSplitItems(cargoFilters, argv[j]);
        i = j;
      }
    } else if (arg.startsWith("--cargo-filter=")) {
      appendSplitItems(cargoFilters, arg.slice("--cargo-filter=".length));
    } else if (arg === "--files") {
      mode = "files";
      for (let j = i + 1; j < argv.length; j += 1) {
        if (argv[j].startsWith("-")) break;
        appendSplitItems(files, argv[j]);
        i = j;
      }
    } else if (arg === "--only") {
      for (let j = i + 1; j < argv.length; j += 1) {
        if (argv[j].startsWith("-")) break;
        appendSplitItems(onlySpecs, argv[j]);
        i = j;
      }
    } else if (arg.startsWith("--only=")) {
      appendSplitItems(onlySpecs, arg.slice("--only=".length));
    } else if (arg === "--cached") {
      mode = "cached";
    } else if (arg === "--from" || arg === "--base") {
      mode = "from";
      fromRef = argv[i + 1] ?? "";
      i += 1;
    } else if (arg.startsWith("--from=") || arg.startsWith("--base=")) {
      mode = "from";
      fromRef = arg.slice(arg.indexOf("=") + 1);
    } else if (arg === "--rerun-survived") {
      rerunSurvived = true;
    } else if (arg === "--merge-stamp") {
      mergeStamp = true;
    } else if (arg === "--auto-tests") {
      autoTests = true;
    } else if (arg === "--print-stamp") {
      printStamp = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "-h" || arg === "--help") {
      printHelp();
      process.exit(0);
    } else {
      console.error(`未知参数: ${arg}`);
      process.exit(2);
    }
  }

  if (!VALID_SCOPES.has(scope)) {
    console.error(`错误: --scope 仅支持 frontend 或 rust，收到 "${scope}"`);
    process.exit(2);
  }
  if (
    printStamp &&
    (tests.length > 0 ||
      cargoFilters.length > 0 ||
      dryRun ||
      rerunSurvived ||
      mergeStamp ||
      autoTests ||
      onlySpecs.length > 0 ||
      mode !== "worktree")
  ) {
    console.error(
      "参数冲突: --print-stamp 不能与 --tests / --cargo-filter / --auto-tests / --dry-run / --rerun-survived / --merge-stamp / --only / --cached / --from / --files 同时使用",
    );
    process.exit(2);
  }
  if (mergeStamp && onlySpecs.length === 0) {
    console.error("参数冲突: --merge-stamp 必须与 --only 配合使用");
    process.exit(2);
  }
  if (mergeStamp && dryRun) {
    console.error("参数冲突: --merge-stamp 不能与 --dry-run 同时使用");
    process.exit(2);
  }
  if (scope === "frontend" && cargoFilters.length > 0) {
    console.error("参数冲突: --cargo-filter 仅适用于 --scope rust");
    process.exit(2);
  }
  if (scope === "rust" && (tests.length > 0 || autoTests)) {
    console.error("参数冲突: --scope rust 请使用 --cargo-filter，不能与 --tests / --auto-tests 同时使用");
    process.exit(2);
  }
  if (scope === "frontend" && !printStamp && !dryRun && !autoTests && tests.length === 0) {
    console.error("错误: 非 --dry-run / --print-stamp / --auto-tests 模式下必须通过 --tests 指定聚焦单测文件");
    process.exit(2);
  }
  if (scope === "rust" && !printStamp && !dryRun && cargoFilters.length === 0) {
    console.error("错误: --scope rust 非 --dry-run / --print-stamp 模式下必须通过 --cargo-filter 指定过滤名");
    process.exit(2);
  }
  if (mode === "from" && !fromRef) {
    console.error("错误: --from / --base 需要提供 git ref");
    process.exit(2);
  }
  if (mode === "files" && files.length === 0) {
    console.error("错误: --files 至少需要一个路径");
    process.exit(2);
  }

  return {
    scope,
    tests,
    cargoFilters,
    files,
    onlySpecs,
    mode,
    fromRef,
    dryRun,
    json,
    rerunSurvived,
    mergeStamp,
    autoTests,
    printStamp,
  };
}

function runGit(args, { allowFailure = false } = {}) {
  try {
    return execFileSync("git", ["-C", REPO_ROOT, ...args], {
      encoding: "utf8",
      maxBuffer: 20 * 1024 * 1024,
      stdio: allowFailure ? ["ignore", "pipe", "ignore"] : "pipe",
    });
  } catch (err) {
    if (allowFailure) return "";
    throw err;
  }
}

function resolveStampPath(scope = "frontend") {
  const override = process.env.DIFF_MUTATIONS_STAMP_FILE?.trim() ?? "";
  if (override) return path.resolve(override);
  const gitDir = runGit(["rev-parse", "--git-dir"], { allowFailure: true }).trim();
  if (!gitDir) return null;
  const absGitDir = path.isAbsolute(gitDir) ? gitDir : path.resolve(REPO_ROOT, gitDir);
  const fileName =
    scope === "rust"
      ? "redwhisk-rust-mutation-stamp.json"
      : "redwhisk-mutation-stamp.json";
  return path.join(absGitDir, fileName);
}

function readStampFile(stampPath) {
  if (!stampPath || !fs.existsSync(stampPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(stampPath, "utf8"));
  } catch {
    return null;
  }
}

function writeStampFile(stampPath, payload) {
  if (!stampPath) return;
  fs.mkdirSync(path.dirname(stampPath), { recursive: true });
  fs.writeFileSync(stampPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

function computeHashForPaths(relPaths, headSha, extraHeader = "") {
  const hash = crypto.createHash("sha256");
  hash.update(`head:${headSha}\n`);
  if (extraHeader) hash.update(`${extraHeader}\n`);
  const sorted = [...new Set(relPaths)]
    .map((p) => p.replace(/\\/g, "/"))
    .filter((p) => p && !p.startsWith(".scratch/"))
    .sort((a, b) => a.localeCompare(b));
  for (const rel of sorted) {
    const abs = path.join(REPO_ROOT, rel);
    hash.update(`path:${rel}\n`);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      hash.update(fs.readFileSync(abs));
    } else {
      hash.update("<deleted>");
    }
    hash.update("\n");
  }
  return hash.digest("hex");
}

function listWorktreeChangedPaths() {
  const tracked = runGit(["diff", "--name-only", "HEAD"], { allowFailure: true });
  const staged = runGit(["diff", "--cached", "--name-only"], { allowFailure: true });
  const untracked = runGit(["ls-files", "--others", "--exclude-standard"], {
    allowFailure: true,
  });
  return `${tracked}\n${staged}\n${untracked}`
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith(".scratch/"));
}

function computeTreeFingerprint(mode, fromRef, headSha) {
  if (mode === "from") {
    const changed = runGit(["diff", "--name-only", `${fromRef}..HEAD`], {
      allowFailure: true,
    })
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith(".scratch/"));
    return computeHashForPaths(changed, headSha, `mode:from:${fromRef}`);
  }
  if (mode === "cached") {
    const staged = runGit(["diff", "--cached", "--name-only"], { allowFailure: true })
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith(".scratch/"));
    const stagedPatch = runGit(["diff", "--cached"], { allowFailure: true });
    const hash = crypto.createHash("sha256");
    hash.update(`head:${headSha}\nmode:cached\n`);
    hash.update(staged.sort((a, b) => a.localeCompare(b)).join("\n"));
    hash.update("\n");
    hash.update(stagedPatch);
    return hash.digest("hex");
  }
  return computeHashForPaths(listWorktreeChangedPaths(), headSha, `mode:${mode}`);
}

function computeProdFingerprint(sourceCache) {
  const hash = crypto.createHash("sha256");
  const keys = [...sourceCache.keys()].sort((a, b) => a.localeCompare(b));
  for (const rel of keys) {
    hash.update(`prod:${rel}\n`);
    hash.update(sourceCache.get(rel).buf);
    hash.update("\n");
  }
  return hash.digest("hex");
}

function mutationIdOf(m) {
  return `${m.file}:${m.line}:${m.kind}:${m.label}`;
}

function parseOnlySpecs(rawSpecs) {
  return rawSpecs.map((spec) => {
    const match = spec.match(/^(.+):(\d+)$/);
    if (match) {
      return {
        file: match[1].replace(/^\.\//, ""),
        line: Number.parseInt(match[2], 10),
      };
    }
    return {
      file: spec.replace(/^\.\//, ""),
      line: null,
    };
  });
}

function matchesOnlySpec(mutation, parsedSpecs) {
  return parsedSpecs.some(
    (s) =>
      mutation.file === s.file && (s.line === null || mutation.line === s.line),
  );
}

function handlePrintStamp(opts) {
  const stampPath = resolveStampPath(opts.scope);
  const stamp = readStampFile(stampPath);
  const headSha = runGit(["rev-parse", "HEAD"], { allowFailure: true }).trim() || "NO_HEAD";
  if (!stamp) {
    if (opts.json) {
      console.log(
        JSON.stringify(
          {
            found: false,
            scope: opts.scope,
            stampPath,
            treeMatch: false,
            prodMatch: false,
            currentHead: headSha,
          },
          null,
          2,
        ),
      );
    } else {
      console.log(`尚未生成变异自证凭证：${stampPath ?? "(未在 Git 仓库中)"}`);
      console.log(`currentHead=${headSha}`);
    }
    process.exit(0);
  }

  const curTreeFp = computeTreeFingerprint(
    stamp.mode ?? "worktree",
    stamp.fromRef ?? "",
    headSha,
  );
  const prodPaths = [
    ...new Set((stamp.results ?? []).map((r) => r.file).filter(Boolean)),
  ];
  const hash = crypto.createHash("sha256");
  for (const rel of prodPaths.sort((a, b) => a.localeCompare(b))) {
    const abs = path.join(REPO_ROOT, rel);
    hash.update(`prod:${rel}\n`);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      hash.update(fs.readFileSync(abs));
    } else {
      hash.update("<deleted>");
    }
    hash.update("\n");
  }
  const curProdFp = prodPaths.length > 0 ? hash.digest("hex") : stamp.prodFingerprint;
  const treeMatch = stamp.treeFingerprint === curTreeFp;
  const prodMatch = stamp.prodFingerprint === curProdFp;

  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          found: true,
          stampPath,
          treeMatch,
          prodMatch,
          ...stamp,
        },
        null,
        2,
      ),
    );
    process.exit(0);
  }

  console.log(`变异自证凭证: ${stampPath}`);
  console.log(
    `treeMatch=${treeMatch} prodMatch=${prodMatch} complete=${Boolean(stamp.complete)} head=${stamp.head ?? ""} updatedAt=${stamp.updatedAt ?? ""}`,
  );
  console.log(
    `summary=${stamp.killed ?? 0}/${stamp.total ?? 0} KILLED (SURVIVED=${stamp.survived ?? 0}, SKIPPED=${(stamp.skipped ?? []).length})`,
  );
  if (!prodMatch) {
    console.log(
      "提示：prodMatch=false（若在变异自证后执行了 prettier 或修改了生产文件，请先跑 --static-only 格式化后再重跑 run-diff-mutations.mjs 刷新凭证）。",
    );
  }
  for (const r of stamp.results ?? []) {
    console.log(`  [${r.status}] ${r.file}:${r.line} ${r.label}`);
  }
  process.exit(0);
}

function loadChecklist(opts) {
  const args = [CHECKLIST_SCRIPT, "--scope", opts.scope, "--json"];
  if (opts.mode === "cached") {
    args.push("--cached");
  } else if (opts.mode === "from") {
    args.push("--from", opts.fromRef);
  } else if (opts.mode === "files") {
    args.push("--files", ...opts.files);
  }

  const proc = spawnSync(process.execPath, args, {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      DIFF_GATE_CHECKLIST_REPO_ROOT: REPO_ROOT,
    },
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  });

  if (proc.error) {
    console.error(`错误: 执行 check-diff-gate-checklist.mjs 失败: ${proc.error.message}`);
    process.exit(2);
  }
  if (proc.status !== 0) {
    if (proc.stderr) process.stderr.write(proc.stderr);
    console.error(`错误: check-diff-gate-checklist.mjs 退出码 ${proc.status}`);
    process.exit(proc.status ?? 2);
  }

  try {
    return JSON.parse(proc.stdout);
  } catch (err) {
    console.error(
      `错误: 无法解析 check-diff-gate-checklist.mjs JSON 输出: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(2);
  }
}

function isValidRange(start, end, length) {
  return (
    Number.isInteger(start) &&
    Number.isInteger(end) &&
    start >= 0 &&
    end >= start &&
    end <= length
  );
}

let cachedTsModule = undefined;
function loadTypeScriptSync() {
  if (cachedTsModule !== undefined) return cachedTsModule;
  const candidates = [];
  if (process.env.REDWHISK_TS_MODULE_PATH?.trim()) {
    candidates.push(process.env.REDWHISK_TS_MODULE_PATH.trim());
  }
  candidates.push(
    path.join(REPO_ROOT, "node_modules/typescript/lib/typescript.js"),
    path.join(SCRIPT_DIR, "../node_modules/typescript/lib/typescript.js"),
  );
  const req = createRequire(import.meta.url);
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      try {
        const mod = req(candidate);
        if (mod?.createSourceFile) {
          cachedTsModule = mod;
          return cachedTsModule;
        }
      } catch {
        // try next candidate
      }
    }
  }
  try {
    const mod = req("typescript");
    if (mod?.createSourceFile) {
      cachedTsModule = mod;
      return cachedTsModule;
    }
  } catch {
    // ignore missing typescript
  }
  cachedTsModule = null;
  return null;
}

function stripOuterParens(text) {
  let s = String(text).replace(/\s+/g, " ").trim();
  while (s.startsWith("(") && s.endsWith(")")) {
    let depth = 0;
    let wrapsWhole = true;
    for (let i = 0; i < s.length; i += 1) {
      const ch = s[i];
      if (ch === "(") depth += 1;
      else if (ch === ")") depth -= 1;
      if (depth === 0 && i < s.length - 1) {
        wrapsWhole = false;
        break;
      }
    }
    if (!wrapsWhole) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}

function unwrapExprAssertions(node, ts) {
  let cur = node;
  while (cur) {
    if (ts.isParenthesizedExpression(cur)) {
      cur = cur.expression;
    } else if (ts.isAsExpression(cur)) {
      cur = cur.expression;
    } else if (typeof ts.isSatisfiesExpression === "function" && ts.isSatisfiesExpression(cur)) {
      cur = cur.expression;
    } else {
      break;
    }
  }
  return cur;
}

function getSourceFileCached(relPath, text, ts, tsSourceCache) {
  let sf = tsSourceCache.get(relPath);
  if (!sf) {
    const scriptKind = relPath.endsWith(".tsx")
      ? ts.ScriptKind.TSX
      : relPath.endsWith(".jsx")
        ? ts.ScriptKind.JSX
        : relPath.endsWith(".js") || relPath.endsWith(".mjs")
          ? ts.ScriptKind.JS
          : ts.ScriptKind.TS;
    sf = ts.createSourceFile(relPath, text, ts.ScriptTarget.Latest, true, scriptKind);
    tsSourceCache.set(relPath, sf);
  }
  return sf;
}

function findTopLogicalAndAtRange(sf, start, end, ts) {
  let matched = null;
  const visit = (node) => {
    if (matched) return;
    if (node.pos <= start && node.end >= end) {
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
        matched = node;
        return;
      }
      ts.forEachChild(node, visit);
    }
  };
  visit(sf);
  return matched;
}

function extractNullInequalityIdentifier(clauseText) {
  const raw = stripOuterParens(clauseText ?? "");
  const m =
    raw.match(/^([A-Za-z_$][A-Za-z0-9_$]*)\s*!==?\s*null$/) ??
    raw.match(/^null\s*!==?\s*([A-Za-z_$][A-Za-z0-9_$]*)$/);
  return m ? m[1] : null;
}

function extractObjectOrNotArrayIdentifier(clauseText) {
  const raw = stripOuterParens(clauseText ?? "");
  const typeofMatch =
    raw.match(/^typeof\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*===\s*["']object["']$/) ??
    raw.match(/^["']object["']\s*===\s*typeof\s+([A-Za-z_$][A-Za-z0-9_$]*)$/);
  if (typeofMatch) {
    return typeofMatch[1];
  }
  const arrayMatch = raw.match(/^!\s*Array\.isArray\(\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\)$/);
  return arrayMatch ? arrayMatch[1] : null;
}

function isReturnNullStmt(stmt, ts) {
  return (
    Boolean(stmt) &&
    ts.isReturnStatement(stmt) &&
    stmt.expression !== undefined &&
    unwrapExprAssertions(stmt.expression, ts).kind === ts.SyntaxKind.NullKeyword
  );
}

function isReturnIdentStmt(stmt, identName, ts) {
  if (!stmt || !ts.isReturnStatement(stmt) || !stmt.expression) {
    return false;
  }
  const expr = unwrapExprAssertions(stmt.expression, ts);
  return ts.isIdentifier(expr) && expr.text === identName;
}

function getPassthroughGuardContext(relPath, text, clause, identName, tsSourceCache) {
  const ts = loadTypeScriptSync();
  if (!ts || !clause) return null;
  const sf = getSourceFileCached(relPath, text, ts, tsSourceCache);
  const topAnd = findTopLogicalAndAtRange(sf, clause.start, clause.end, ts);
  if (!topAnd) return null;
  const wrapped = unwrapParensUp(topAnd, ts);
  const parent = wrapped.parent;
  if (!parent) return null;

  if (ts.isConditionalExpression(parent) && parent.condition === wrapped) {
    const trueExpr = unwrapExprAssertions(parent.whenTrue, ts);
    const falseExpr = unwrapExprAssertions(parent.whenFalse, ts);
    if (
      ts.isIdentifier(trueExpr) &&
      trueExpr.text === identName &&
      falseExpr.kind === ts.SyntaxKind.NullKeyword
    ) {
      return { sf, ts, anchorNode: parent };
    }
    return null;
  }

  if (ts.isIfStatement(parent) && parent.expression === wrapped) {
    const thenStmt =
      ts.isBlock(parent.thenStatement) && parent.thenStatement.statements.length === 1
        ? parent.thenStatement.statements[0]
        : parent.thenStatement;
    if (!isReturnIdentStmt(thenStmt, identName, ts)) {
      return null;
    }
    if (parent.elseStatement) {
      const elseStmt =
        ts.isBlock(parent.elseStatement) && parent.elseStatement.statements.length === 1
          ? parent.elseStatement.statements[0]
          : parent.elseStatement;
      return isReturnNullStmt(elseStmt, ts) ? { sf, ts, anchorNode: parent } : null;
    }
    const ifParent = parent.parent;
    if (ifParent && ts.isBlock(ifParent)) {
      const idx = ifParent.statements.indexOf(parent);
      if (idx >= 0 && isReturnNullStmt(ifParent.statements[idx + 1], ts)) {
        return { sf, ts, anchorNode: parent };
      }
    }
  }
  return null;
}

function isEquivalentNullPassthroughGuard(relPath, text, clauses, idx, tsSourceCache) {
  const identName = extractNullInequalityIdentifier(clauses[idx]?.text ?? "");
  if (!identName) return false;
  return getPassthroughGuardContext(relPath, text, clauses[idx], identName, tsSourceCache) !== null;
}

function isOptionalChainPropertyRead(idNode, ts) {
  const cur = unwrapParensUp(idNode, ts);
  const parent = cur.parent;
  if (!parent) return false;
  return (
    (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
    Boolean(parent.questionDotToken) &&
    parent.expression === cur
  );
}

function hasExportModifier(node, ts) {
  const modifiers = ts.canHaveModifiers?.(node) ? ts.getModifiers(node) : node.modifiers;
  return Boolean(modifiers?.some((mod) => mod.kind === ts.SyntaxKind.ExportKeyword));
}

function isVariableScopeReadOnlyOptionalChain(idName, declNode, scopeBody, ts) {
  let refCount = 0;
  let allOk = true;
  const visit = (node, shadowed) => {
    if (!allOk) return;
    const nextShadowed =
      shadowed ||
      (node !== scopeBody && collectsShadowedName(node, idName, ts));
    if (nextShadowed && node !== scopeBody) {
      return;
    }
    if (ts.isIdentifier(node) && node.text === idName) {
      if (node === declNode || isDeclarationNameNode(node, ts) || isInTypePosition(node, ts)) {
        return;
      }
      refCount += 1;
      if (!isOptionalChainPropertyRead(node, ts)) {
        allOk = false;
      }
      return;
    }
    ts.forEachChild(node, (child) => visit(child, nextShadowed));
  };
  visit(scopeBody, false);
  return refCount > 0 && allOk;
}

function isEquivalentUnknownRecordGuard(relPath, text, clauses, idx, tsSourceCache) {
  const identName = extractObjectOrNotArrayIdentifier(clauses[idx]?.text ?? "");
  if (!identName) return false;
  const ctx = getPassthroughGuardContext(relPath, text, clauses[idx], identName, tsSourceCache);
  if (!ctx) return false;
  const { sf, ts, anchorNode } = ctx;

  // 必须位于未导出单参辅助函数内，且函数体仅直接返回该透传守卫。
  let fnNode = anchorNode.parent;
  while (fnNode && !isFunctionLikeWithBody(fnNode, ts)) {
    fnNode = fnNode.parent;
  }
  if (!fnNode || fnNode.parameters.length !== 1) return false;
  const param = fnNode.parameters[0];
  if (!ts.isIdentifier(param.name) || param.name.text !== identName) return false;

  let fnName = null;
  if (ts.isFunctionDeclaration(fnNode) && fnNode.name) {
    if (hasExportModifier(fnNode, ts)) return false;
    fnName = fnNode.name.text;
  } else if (
    ts.isArrowFunction(fnNode) ||
    ts.isFunctionExpression(fnNode)
  ) {
    const varDecl = fnNode.parent;
    if (!varDecl || !ts.isVariableDeclaration(varDecl) || !ts.isIdentifier(varDecl.name)) {
      return false;
    }
    const varStmt = varDecl.parent?.parent;
    if (varStmt && hasExportModifier(varStmt, ts)) return false;
    fnName = varDecl.name.text;
  } else {
    return false;
  }

  // 禁止函数被 default export / export { fn } 导出。
  let exportedByStmt = false;
  let callCount = 0;
  let allCallsSafe = true;
  const visitFile = (node) => {
    if (!allCallsSafe || exportedByStmt) return;
    if (ts.isExportAssignment(node) && ts.isIdentifier(node.expression) && node.expression.text === fnName) {
      exportedByStmt = true;
      return;
    }
    if (ts.isExportSpecifier(node) && (node.propertyName?.text ?? node.name.text) === fnName) {
      exportedByStmt = true;
      return;
    }
    if (ts.isIdentifier(node) && node.text === fnName) {
      if (isDeclarationNameNode(node, ts) || isInTypePosition(node, ts)) {
        return;
      }
      const callParent = node.parent;
      if (!callParent || !ts.isCallExpression(callParent) || callParent.expression !== node) {
        allCallsSafe = false;
        return;
      }
      callCount += 1;
      const wrappedCall = unwrapParensUp(callParent, ts);
      const useParent = wrappedCall.parent;
      if (
        useParent &&
        (ts.isPropertyAccessExpression(useParent) || ts.isElementAccessExpression(useParent)) &&
        Boolean(useParent.questionDotToken) &&
        useParent.expression === wrappedCall
      ) {
        return;
      }
      if (
        useParent &&
        ts.isVariableDeclaration(useParent) &&
        useParent.initializer === wrappedCall &&
        ts.isIdentifier(useParent.name)
      ) {
        let scopeBody = useParent.parent;
        while (scopeBody && !ts.isBlock(scopeBody) && !ts.isSourceFile(scopeBody)) {
          scopeBody = scopeBody.parent;
        }
        if (
          scopeBody &&
          isVariableScopeReadOnlyOptionalChain(useParent.name.text, useParent.name, scopeBody, ts)
        ) {
          return;
        }
      }
      allCallsSafe = false;
      return;
    }
    ts.forEachChild(node, visitFile);
  };
  visitFile(sf);
  return !exportedByStmt && callCount > 0 && allCallsSafe;
}

function isEquivalentTypeofNumberGuard(clauses, idx) {
  const raw = stripOuterParens(clauses[idx]?.text ?? "");
  const m =
    raw.match(/^typeof\s+(.+?)\s*===\s*["']number["']$/) ??
    raw.match(/^["']number["']\s*===\s*typeof\s+(.+?)$/);
  if (!m) return false;
  const targetExpr = stripOuterParens(m[1]).replace(/\s+/g, "");
  if (!targetExpr) return false;
  const checkRe = new RegExp(
    `Number\\.(?:isFinite|isInteger|isNaN)\\(\\s*${escapeRegex(targetExpr)}\\s*\\)`,
  );
  for (let j = idx + 1; j < clauses.length; j += 1) {
    const laterNorm = String(clauses[j]?.text ?? "").replace(/\s+/g, " ");
    if (checkRe.test(laterNorm)) {
      return true;
    }
  }
  return false;
}

function unwrapParensUp(node, ts) {
  let cur = node;
  while (cur.parent && ts.isParenthesizedExpression(cur.parent)) {
    cur = cur.parent;
  }
  return cur;
}

function isNullOrUndefinedLiteral(node, ts) {
  if (node.kind === ts.SyntaxKind.NullKeyword) return true;
  if (ts.isIdentifier(node) && node.text === "undefined") return true;
  return false;
}

function isNullishTruthinessOnlyUse(idNode, ts) {
  const cur = unwrapParensUp(idNode, ts);
  const parent = cur.parent;
  if (!parent) return false;
  if (
    ts.isPrefixUnaryExpression(parent) &&
    parent.operator === ts.SyntaxKind.ExclamationToken &&
    parent.operand === cur
  ) {
    return true;
  }
  if (ts.isIfStatement(parent) && parent.expression === cur) {
    return true;
  }
  if (ts.isConditionalExpression(parent) && parent.condition === cur) {
    return true;
  }
  if (ts.isBinaryExpression(parent)) {
    const op = parent.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) {
      return parent.left === cur || parent.right === cur;
    }
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) {
      return parent.left === cur;
    }
    if (
      op === ts.SyntaxKind.EqualsEqualsToken ||
      op === ts.SyntaxKind.ExclamationEqualsToken
    ) {
      const other = parent.left === cur ? parent.right : parent.left;
      return isNullOrUndefinedLiteral(other, ts);
    }
  }
  if (
    (ts.isPropertyAccessExpression(parent) ||
      ts.isElementAccessExpression(parent) ||
      ts.isCallExpression(parent)) &&
    Boolean(parent.questionDotToken) &&
    parent.expression === cur
  ) {
    return true;
  }
  return false;
}

function isFunctionLikeWithBody(node, ts) {
  return (
    (ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isConstructorDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node)) &&
    Boolean(node.body)
  );
}

function isInTypePosition(node, ts) {
  let cur = node;
  while (cur.parent) {
    const p = cur.parent;
    if (ts.isTypeNode(p) || ts.isTypeAliasDeclaration(p) || ts.isInterfaceDeclaration(p)) {
      return true;
    }
    if (
      (ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isPropertyDeclaration(p)) &&
      p.type === cur
    ) {
      return true;
    }
    if (isFunctionLikeWithBody(p, ts) && p.type === cur) {
      return true;
    }
    cur = p;
  }
  return false;
}

function collectsShadowedName(node, name, ts) {
  const names = new Set();
  const collectBinding = (binding) => {
    if (!binding) return;
    if (ts.isIdentifier(binding)) {
      names.add(binding.text);
    } else if (ts.isObjectBindingPattern(binding) || ts.isArrayBindingPattern(binding)) {
      for (const el of binding.elements) {
        if (ts.isBindingElement(el)) collectBinding(el.name);
      }
    }
  };
  if (ts.isFunctionLike(node) && node.parameters) {
    for (const p of node.parameters) collectBinding(p.name);
    if (
      (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) &&
      node.name &&
      ts.isIdentifier(node.name)
    ) {
      names.add(node.name.text);
    }
  } else if (ts.isBlock(node) || ts.isCaseClause(node) || ts.isDefaultClause(node)) {
    const stmts = node.statements ?? [];
    for (const st of stmts) {
      if (ts.isVariableStatement(st)) {
        for (const decl of st.declarationList.declarations) collectBinding(decl.name);
      } else if (ts.isFunctionDeclaration(st) && st.name) {
        names.add(st.name.text);
      } else if (ts.isClassDeclaration(st) && st.name) {
        names.add(st.name.text);
      }
    }
  } else if (ts.isCatchClause(node) && node.variableDeclaration) {
    collectBinding(node.variableDeclaration.name);
  } else if (ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node)) {
    if (node.initializer && ts.isVariableDeclarationList(node.initializer)) {
      for (const decl of node.initializer.declarations) collectBinding(decl.name);
    }
  }
  return names.has(name);
}

function isDeclarationNameNode(idNode, ts) {
  const parent = idNode.parent;
  if (!parent) return false;
  if (
    (ts.isVariableDeclaration(parent) ||
      ts.isBindingElement(parent) ||
      ts.isParameter(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isFunctionExpression(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isClassExpression(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent)) &&
    parent.name === idNode
  ) {
    return true;
  }
  if (ts.isPropertyAccessExpression(parent) && parent.name === idNode) {
    return true;
  }
  if (ts.isLabeledStatement(parent) && parent.label === idNode) {
    return true;
  }
  if (
    (ts.isBreakStatement(parent) || ts.isContinueStatement(parent)) &&
    parent.label === idNode
  ) {
    return true;
  }
  return false;
}

function isEquivalentNullDefault(relPath, text, initializerStart, tsSourceCache) {
  const ts = loadTypeScriptSync();
  if (!ts) return false;
  let sf = tsSourceCache.get(relPath);
  if (!sf) {
    const scriptKind = relPath.endsWith(".tsx")
      ? ts.ScriptKind.TSX
      : relPath.endsWith(".jsx")
        ? ts.ScriptKind.JSX
        : relPath.endsWith(".js") || relPath.endsWith(".mjs")
          ? ts.ScriptKind.JS
          : ts.ScriptKind.TS;
    sf = ts.createSourceFile(relPath, text, ts.ScriptTarget.Latest, true, scriptKind);
    tsSourceCache.set(relPath, sf);
  }

  let targetNode = null;
  const findTarget = (node) => {
    if (
      (ts.isBindingElement(node) || ts.isParameter(node)) &&
      node.initializer &&
      node.initializer.getStart(sf) === initializerStart
    ) {
      targetNode = node;
      return;
    }
    if (node.pos <= initializerStart && node.end >= initializerStart) {
      ts.forEachChild(node, findTarget);
    }
  };
  findTarget(sf);
  if (!targetNode || !ts.isIdentifier(targetNode.name)) {
    return false;
  }
  const idName = targetNode.name.text;
  let fnNode = targetNode.parent;
  while (fnNode && !isFunctionLikeWithBody(fnNode, ts)) {
    fnNode = fnNode.parent;
  }
  if (!fnNode || !fnNode.body) {
    return false;
  }

  let refCount = 0;
  let allOnlyNullish = true;
  const visitBody = (node, shadowed) => {
    if (!allOnlyNullish) return;
    const nextShadowed =
      shadowed ||
      (node !== fnNode.body && collectsShadowedName(node, idName, ts));
    if (nextShadowed && node !== fnNode.body) {
      return;
    }
    if (ts.isIdentifier(node) && node.text === idName) {
      if (isDeclarationNameNode(node, ts) || isInTypePosition(node, ts)) {
        return;
      }
      refCount += 1;
      if (!isNullishTruthinessOnlyUse(node, ts)) {
        allOnlyNullish = false;
      }
      return;
    }
    ts.forEachChild(node, (child) => visitBody(child, nextShadowed));
  };
  visitBody(fnNode.body, false);
  return refCount > 0 && allOnlyNullish;
}

function buildMutationPlan(checklist) {
  const mutations = [];
  const skipped = [];
  const sourceCache = new Map();
  const tsSourceCache = new Map();
  const disableEquivFilter = process.env.DIFF_MUTATIONS_NO_EQUIV_FILTER === "1";

  const readSource = (relPath) => {
    if (!sourceCache.has(relPath)) {
      const absPath = path.join(REPO_ROOT, relPath);
      const buf = fs.readFileSync(absPath);
      sourceCache.set(relPath, { absPath, buf, text: buf.toString("utf8") });
    }
    return sourceCache.get(relPath);
  };

  for (const fileEntry of checklist.files ?? []) {
    const relPath = fileEntry.relPath;
    if (!relPath || !fs.existsSync(path.join(REPO_ROOT, relPath))) {
      for (const item of fileEntry.findings ?? []) {
        skipped.push({
          file: relPath,
          line: item.line,
          kind: item.kind,
          reason: "target-file-missing",
        });
      }
      continue;
    }
    const { text } = readSource(relPath);

    for (const item of fileEntry.findings ?? []) {
      if (Array.isArray(item.mutations) && item.mutations.length > 0) {
        for (const mut of item.mutations) {
          if (!isValidRange(mut.start, mut.end, text.length)) {
            skipped.push({
              file: relPath,
              line: item.line,
              kind: item.kind,
              reason: "invalid-mutation-range",
            });
            continue;
          }
          const m = {
            file: relPath,
            line: item.line,
            kind: item.kind,
            label: mut.label,
            start: mut.start,
            end: mut.end,
            replacement: String(mut.replacement),
          };
          m.id = mut.id || mutationIdOf(m);
          mutations.push(m);
        }
        continue;
      }

      const meta = item.meta ?? null;
      if (item.kind === "compound-gate" && meta && Array.isArray(meta.clauses)) {
        const replacement = meta.operator === "&&" ? "(true)" : "(false)";
        for (let ci = 0; ci < meta.clauses.length; ci += 1) {
          const clause = meta.clauses[ci];
          if (!isValidRange(clause.start, clause.end, text.length)) {
            skipped.push({
              file: relPath,
              line: item.line,
              kind: item.kind,
              reason: "invalid-clause-range",
            });
            continue;
          }
          if (
            !disableEquivFilter &&
            meta.operator === "&&" &&
            isEquivalentTypeofNumberGuard(meta.clauses, ci)
          ) {
            skipped.push({
              file: relPath,
              line: item.line,
              kind: item.kind,
              reason: "equivalent-typeof-number-guard",
            });
            continue;
          }
          if (
            !disableEquivFilter &&
            meta.operator === "&&" &&
            isEquivalentNullPassthroughGuard(relPath, text, meta.clauses, ci, tsSourceCache)
          ) {
            skipped.push({
              file: relPath,
              line: item.line,
              kind: item.kind,
              reason: "equivalent-null-passthrough-guard",
            });
            continue;
          }
          if (
            !disableEquivFilter &&
            meta.operator === "&&" &&
            isEquivalentUnknownRecordGuard(relPath, text, meta.clauses, ci, tsSourceCache)
          ) {
            skipped.push({
              file: relPath,
              line: item.line,
              kind: item.kind,
              reason: "equivalent-unknown-record-guard",
            });
            continue;
          }
          const m = {
            file: relPath,
            line: item.line,
            kind: item.kind,
            label: `compound-gate [${clause.index}/${meta.clauses.length}] (${meta.operator}) "${clause.text}" -> ${replacement}`,
            start: clause.start,
            end: clause.end,
            replacement,
          };
          m.id = mutationIdOf(m);
          mutations.push(m);
        }
        continue;
      }

      if (item.kind === "optional-default" && meta) {
        if (
          !isValidRange(meta.initializerStart, meta.initializerEnd, text.length)
        ) {
          skipped.push({
            file: relPath,
            line: item.line,
            kind: item.kind,
            reason: "invalid-initializer-range",
          });
          continue;
        }
        const trimmed = String(meta.defaultText ?? "").trim();
        if (trimmed === "undefined") {
          skipped.push({
            file: relPath,
            line: item.line,
            kind: item.kind,
            reason: "default-already-undefined",
          });
          continue;
        }
        if (
          !disableEquivFilter &&
          trimmed === "null" &&
          isEquivalentNullDefault(
            relPath,
            text,
            meta.initializerStart,
            tsSourceCache,
          )
        ) {
          skipped.push({
            file: relPath,
            line: item.line,
            kind: item.kind,
            reason: "equivalent-null-default",
          });
          continue;
        }
        const replacement =
          trimmed === "true" ? "false" : trimmed === "false" ? "true" : "undefined";
        const m = {
          file: relPath,
          line: item.line,
          kind: item.kind,
          label: `optional-default "${trimmed}" -> "${replacement}"`,
          start: meta.initializerStart,
          end: meta.initializerEnd,
          replacement,
        };
        m.id = mutationIdOf(m);
        mutations.push(m);
        continue;
      }

      if (item.kind === "optional-prop-wiring" && meta) {
        if (!isValidRange(meta.start, meta.end, text.length)) {
          skipped.push({
            file: relPath,
            line: item.line,
            kind: item.kind,
            reason: "invalid-wiring-range",
          });
          continue;
        }
        const m = {
          file: relPath,
          line: item.line,
          kind: item.kind,
          label: `optional-prop-wiring remove <${meta.tagName} ${meta.propName}={...}>`,
          start: meta.start,
          end: meta.end,
          replacement: "",
        };
        m.id = mutationIdOf(m);
        mutations.push(m);
        continue;
      }

      if (item.kind === "optional-call" && meta) {
        if (
          !isValidRange(meta.questionDotStart, meta.questionDotEnd, text.length)
        ) {
          skipped.push({
            file: relPath,
            line: item.line,
            kind: item.kind,
            reason: "invalid-optional-call-range",
          });
          continue;
        }
        const m = {
          file: relPath,
          line: item.line,
          kind: item.kind,
          label: `optional-call "${meta.callText}" remove ?.`,
          start: meta.questionDotStart,
          end: meta.questionDotEnd,
          replacement: "",
        };
        m.id = mutationIdOf(m);
        mutations.push(m);
        continue;
      }

      if (item.kind === "effect-guard" && meta) {
        if (!isValidRange(meta.start, meta.end, text.length)) {
          skipped.push({
            file: relPath,
            line: item.line,
            kind: item.kind,
            reason: "invalid-effect-guard-range",
          });
          continue;
        }
        const m = {
          file: relPath,
          line: item.line,
          kind: item.kind,
          label: `effect-guard "${item.snippet}"`,
          start: meta.start,
          end: meta.end,
          replacement: String(meta.replacement),
        };
        m.id = mutationIdOf(m);
        mutations.push(m);
        continue;
      }

      if (
        item.kind === "fallback-chain" &&
        meta &&
        meta.operator === "??" &&
        Array.isArray(meta.clauses)
      ) {
        for (const clause of meta.clauses) {
          if (!isValidRange(clause.start, clause.end, text.length)) {
            skipped.push({
              file: relPath,
              line: item.line,
              kind: item.kind,
              reason: "invalid-fallback-range",
            });
            continue;
          }
          const m = {
            file: relPath,
            line: item.line,
            kind: item.kind,
            label: `fallback-chain [${clause.index}/${meta.clauses.length}] (??) "${clause.text}" -> (undefined)`,
            start: clause.start,
            end: clause.end,
            replacement: "(undefined)",
          };
          m.id = mutationIdOf(m);
          mutations.push(m);
        }
        continue;
      }

      skipped.push({
        file: relPath,
        line: item.line,
        kind: item.kind,
        reason: meta ? "unsupported-kind" : "no-mutation-meta",
      });
    }
  }

  return { mutations, skipped, sourceCache };
}

function runFocusedTests(opts) {
  const customCmd = process.env.DIFF_MUTATIONS_TEST_CMD?.trim() ?? "";
  if (customCmd) {
    const proc = spawnSync("sh", ["-c", customCmd], {
      cwd: REPO_ROOT,
      env: process.env,
      encoding: "utf8",
      maxBuffer: 20 * 1024 * 1024,
    });
    return { status: proc.status ?? 1, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
  }
  if (opts.scope === "rust") {
    const cargoScript = path.join(SCRIPT_DIR, "run-cargo-filter.sh");
    const proc = spawnSync("bash", [cargoScript, "--lib", ...opts.cargoFilters], {
      cwd: REPO_ROOT,
      env: process.env,
      encoding: "utf8",
      maxBuffer: 20 * 1024 * 1024,
    });
    return { status: proc.status ?? 1, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
  }
  const proc = spawnSync(
    "pnpm",
    ["exec", "vitest", "run", "--bail=1", ...opts.tests],
    {
      cwd: REPO_ROOT,
      env: { ...process.env, CI: "true" },
      encoding: "utf8",
      maxBuffer: 20 * 1024 * 1024,
    },
  );
  return { status: proc.status ?? 1, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

function partitionTestsForFile(prodFile, allTests) {
  if (allTests.length <= 1) {
    return { primary: allTests, secondary: [] };
  }
  const normProd = normalizeRelPath(prodFile);
  const dir = path.posix.dirname(normProd);
  const base = path.posix.basename(normProd);
  const stem = base.replace(/\.[^.]+$/, "");
  const primary = [];
  const secondary = [];
  const importRe =
    stem.length >= 3
      ? new RegExp(
          `(?:from|import)\\s*\\(?\\s*['"](?:\\.\\/|[^'"]*\\/)${escapeRegex(stem)}(?:['"]|\\.[a-z]+['"])`,
        )
      : null;
  for (const testRel of allTests) {
    const normTest = normalizeRelPath(testRel);
    const testDir = path.posix.dirname(normTest);
    const testBase = path.posix.basename(normTest);
    const isSameStem =
      testDir === dir &&
      ["test.ts", "test.tsx", "spec.ts", "spec.tsx"].some(
        (ext) => testBase === `${stem}.${ext}`,
      );
    let importsTarget = false;
    if (!isSameStem && importRe) {
      const absTest = path.join(REPO_ROOT, normTest);
      if (fs.existsSync(absTest) && fs.statSync(absTest).isFile()) {
        try {
          importsTarget = importRe.test(fs.readFileSync(absTest, "utf8"));
        } catch {
          importsTarget = false;
        }
      }
    }
    if (isSameStem || importsTarget) {
      primary.push(testRel);
    } else {
      secondary.push(testRel);
    }
  }
  return { primary, secondary };
}

function runFocusedTestsForMutation(prodFile, opts) {
  const customCmd = process.env.DIFF_MUTATIONS_TEST_CMD?.trim() ?? "";
  if (opts.scope === "rust" || customCmd || opts.tests.length <= 1) {
    return runFocusedTests(opts);
  }
  const { primary, secondary } = partitionTestsForFile(prodFile, opts.tests);
  if (primary.length === 0 || secondary.length === 0) {
    return runFocusedTests(opts);
  }
  const firstRun = runFocusedTests({ ...opts, tests: primary });
  if (firstRun.status !== 0) {
    return firstRun;
  }
  return runFocusedTests({ ...opts, tests: secondary });
}

function escapeRegex(raw) {
  return String(raw).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeRelPath(raw) {
  return String(raw).replace(/\\/g, "/").replace(/^\.\//, "").trim();
}

function isUnitTestFile(relRaw) {
  const rel = normalizeRelPath(relRaw);
  if (!/^src\/.*\.(?:test|spec)\.(?:ts|tsx)$/.test(rel)) return false;
  if (/\.browser\.(?:test|spec)\.(?:ts|tsx)$/.test(rel)) return false;
  const abs = path.join(REPO_ROOT, rel);
  return fs.existsSync(abs) && fs.statSync(abs).isFile();
}

function listScopedChangedPaths(opts) {
  if (opts.mode === "from") {
    return runGit(["diff", "--name-only", `${opts.fromRef}..HEAD`], {
      allowFailure: true,
    })
      .split(/\r?\n/)
      .map(normalizeRelPath)
      .filter((p) => p && !p.startsWith(".scratch/"));
  }
  if (opts.mode === "cached") {
    return runGit(["diff", "--cached", "--name-only"], { allowFailure: true })
      .split(/\r?\n/)
      .map(normalizeRelPath)
      .filter((p) => p && !p.startsWith(".scratch/"));
  }
  if (opts.mode === "worktree") {
    return listWorktreeChangedPaths().map(normalizeRelPath);
  }
  return [];
}

function discoverAutoTests(opts, prodPaths, prevStamp) {
  const collected = new Set();
  const addIfUnitTest = (candidate) => {
    const rel = normalizeRelPath(candidate);
    if (isUnitTestFile(rel)) {
      collected.add(rel);
    }
  };

  for (const explicit of opts.tests) {
    collected.add(normalizeRelPath(explicit));
  }

  if (
    prevStamp &&
    prevStamp.mode === opts.mode &&
    (prevStamp.fromRef ?? "") === opts.fromRef &&
    Array.isArray(prevStamp.tests)
  ) {
    for (const prevTest of prevStamp.tests) {
      addIfUnitTest(prevTest);
    }
  }

  for (const rawProd of prodPaths) {
    const rel = normalizeRelPath(rawProd);
    if (!rel) continue;
    const dir = path.posix.dirname(rel);
    const base = path.posix.basename(rel);
    const stem = base.replace(/\.[^.]+$/, "");
    let localFound = false;

    for (const ext of ["test.ts", "test.tsx", "spec.ts", "spec.tsx"]) {
      const candidate = dir === "." ? `${stem}.${ext}` : `${dir}/${stem}.${ext}`;
      if (isUnitTestFile(candidate)) {
        collected.add(candidate);
        localFound = true;
      }
    }

    if (stem.length >= 3) {
      const escapedStem = escapeRegex(stem);
      const localMatches = runGit(
        [
          "grep",
          "-l",
          "-E",
          `(from|import).*['"]\\./${escapedStem}(['"]|\\.[a-z]+['"])`,
          "--",
          dir,
        ],
        { allowFailure: true },
      );
      for (const match of localMatches.split(/\r?\n/)) {
        const norm = normalizeRelPath(match);
        if (isUnitTestFile(norm)) {
          collected.add(norm);
          localFound = true;
        }
      }

      if (!localFound || rel.startsWith("src/shared/")) {
        const crossMatches = runGit(
          [
            "grep",
            "-l",
            "-E",
            `(from|import).*['"][^'"]*/${escapedStem}(['"]|\\.[a-z]+['"])`,
            "--",
            "src",
          ],
          { allowFailure: true },
        );
        for (const match of crossMatches.split(/\r?\n/)) {
          addIfUnitTest(match);
        }
      }
    }
  }

  for (const changed of listScopedChangedPaths(opts)) {
    addIfUnitTest(changed);
  }

  return [...collected].sort((a, b) => a.localeCompare(b));
}

function isSameStringList(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.every((v, i) => v === sb[i]);
}

function buildStampPayload(
  opts,
  headSha,
  treeFingerprint,
  prodFingerprint,
  skipped,
  results,
  complete = true,
) {
  const killed = results.filter((r) => r.status === "KILLED").length;
  const survived = results.filter((r) => r.status === "SURVIVED").length;
  const payload = {
    version: 1,
    scope: opts.scope,
    head: headSha,
    mode: opts.mode,
    fromRef: opts.fromRef,
    treeFingerprint,
    prodFingerprint,
    updatedAt: new Date().toISOString(),
    complete,
    tests: opts.tests,
    total: results.length,
    killed,
    survived,
    skipped,
    results,
  };
  if (opts.scope === "rust") {
    payload.cargoFilters = opts.cargoFilters;
  }
  return payload;
}

function collectDeletedNormalizedLines(opts) {
  const deleted = new Set();
  if (opts.mode === "files") return deleted;
  const diffArgs =
    opts.mode === "cached"
      ? ["diff", "--cached", "-U0"]
      : opts.mode === "from"
        ? ["diff", "-U0", `${opts.fromRef}..HEAD`]
        : ["diff", "-U0", "HEAD"];
  const raw = runGit(diffArgs, { allowFailure: true });
  for (const line of raw.split(/\r?\n/)) {
    if (!line.startsWith("-") || line.startsWith("---")) continue;
    const normalized = line.slice(1).trim();
    if (normalized.length >= 12) {
      deleted.add(normalized);
    }
  }
  return deleted;
}

function annotateMovedLegacyMutations(mutations, sourceCache, deletedLines) {
  if (deletedLines.size === 0) {
    for (const m of mutations) {
      m.movedLegacy = false;
    }
    return;
  }
  const lineCache = new Map();
  for (const m of mutations) {
    let lines = lineCache.get(m.file);
    if (!lines) {
      lines = (sourceCache.get(m.file)?.text ?? "").split(/\r?\n/);
      lineCache.set(m.file, lines);
    }
    const lineText = (lines[m.line - 1] ?? "").trim();
    m.movedLegacy = lineText.length >= 12 && deletedLines.has(lineText);
  }
}

function formatMovedSuffix(item) {
  return item.movedLegacy ? " [moved-legacy?]" : "";
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.printStamp) {
    handlePrintStamp(opts);
    return;
  }

  const checklist = loadChecklist(opts);
  const { mutations, skipped, sourceCache } = buildMutationPlan(checklist);
  const deletedLines = collectDeletedNormalizedLines(opts);
  annotateMovedLegacyMutations(mutations, sourceCache, deletedLines);
  const stampPath = resolveStampPath(opts.scope);
  const headSha = runGit(["rev-parse", "HEAD"], { allowFailure: true }).trim() || "NO_HEAD";
  const treeFingerprint = computeTreeFingerprint(opts.mode, opts.fromRef, headSha);
  const prodFingerprint = computeProdFingerprint(sourceCache);
  const prevStamp = readStampFile(stampPath);
  const parsedOnly =
    opts.onlySpecs.length > 0 ? parseOnlySpecs(opts.onlySpecs) : [];
  const scopedMutations =
    opts.onlySpecs.length > 0
      ? mutations.filter((m) => matchesOnlySpec(m, parsedOnly))
      : mutations;
  const canReusePrev =
    prevStamp &&
    (prevStamp.scope ?? "frontend") === opts.scope &&
    prevStamp.mode === opts.mode &&
    (prevStamp.fromRef ?? "") === opts.fromRef &&
    prevStamp.prodFingerprint === prodFingerprint &&
    Array.isArray(prevStamp.results);
  const carriedKilledById = new Map();
  if (opts.rerunSurvived && canReusePrev) {
    for (const r of prevStamp.results) {
      if (r.status === "KILLED" && r.id) {
        carriedKilledById.set(r.id, r);
      }
    }
  }

  if (opts.autoTests && !opts.dryRun) {
    const autoProdPaths =
      sourceCache.size > 0
        ? [...sourceCache.keys()]
        : opts.mode === "files"
          ? opts.files
          : [];
    opts.tests = discoverAutoTests(opts, autoProdPaths, prevStamp);
    if (mutations.length > 0 && opts.tests.length === 0) {
      console.error(
        "错误: --auto-tests 未匹配到任何关联单元测试，请通过 --tests <file> 显式指定。",
      );
      process.exit(2);
    }
    if (!opts.json) {
      console.log(
        `自动匹配单测（${opts.tests.length} 个）: ${opts.tests.join(", ") || "(无)"}`,
      );
    }
  }

  if (opts.dryRun) {
    const selected =
      opts.rerunSurvived && canReusePrev
        ? scopedMutations.filter((m) => !carriedKilledById.has(m.id))
        : scopedMutations;
    const payload = {
      dryRun: true,
      total: selected.length,
      killed: 0,
      survived: 0,
      skipped,
      mutations: selected.map((m) => ({
        id: m.id,
        file: m.file,
        line: m.line,
        kind: m.kind,
        label: m.label,
        replacement: m.replacement,
        movedLegacy: Boolean(m.movedLegacy),
      })),
    };
    if (opts.json) {
      console.log(JSON.stringify(payload, null, 2));
    } else {
      console.log(
        `变异计划（dry-run，共 ${selected.length} 项待击杀，跳过 ${skipped.length} 项）:`,
      );
      for (const m of selected) {
        console.log(`  - ${m.file}:${m.line} ${m.label}${formatMovedSuffix(m)}`);
      }
      for (const s of skipped) {
        console.log(`  [SKIPPED] ${s.file}:${s.line} [${s.kind}] (${s.reason})`);
      }
    }
    process.exit(0);
  }

  let targets = scopedMutations;
  let reusedAll = false;
  let shouldWriteStamp = opts.onlySpecs.length === 0 || opts.mergeStamp;
  let modeNote = "";

  if (opts.onlySpecs.length > 0 && opts.rerunSurvived) {
    if (!canReusePrev) {
      modeNote = `only-rerun-fallback(${opts.onlySpecs.join(",")})`;
      if (!opts.json) {
        console.log("提示: 无匹配的上轮变异凭证或生产文件/模式已变更，仅对 --only 范围回落全量变异。");
      }
    } else {
      targets = scopedMutations.filter((m) => !carriedKilledById.has(m.id));
      if (scopedMutations.length > 0 && targets.length === 0) {
        reusedAll = true;
        modeNote = `only-rerun-reused-all(${opts.onlySpecs.join(",")})`;
      } else {
        modeNote = `only-rerun-survived(${targets.length}/${scopedMutations.length})`;
      }
    }
  } else if (opts.onlySpecs.length > 0) {
    modeNote = opts.mergeStamp
      ? `only-merge(${opts.onlySpecs.join(",")})`
      : `only(${opts.onlySpecs.join(",")})`;
  } else if (opts.rerunSurvived) {
    if (!canReusePrev) {
      modeNote = "rerun-fallback-full";
      if (!opts.json) {
        console.log("提示: 无匹配的上轮变异凭证或生产文件/模式已变更，自动回落全量变异。");
      }
    } else if (
      prevStamp.complete === true &&
      prevStamp.survived === 0 &&
      mutations.every((m) => carriedKilledById.has(m.id))
    ) {
      targets = [];
      reusedAll = true;
      modeNote = "rerun-reused-all";
    } else {
      targets = mutations.filter((m) => !carriedKilledById.has(m.id));
      modeNote = `rerun-survived(${targets.length}/${mutations.length})`;
    }
  }

  if (mutations.length === 0) {
    if (shouldWriteStamp) {
      writeStampFile(
        stampPath,
        buildStampPayload(opts, headSha, treeFingerprint, prodFingerprint, skipped, []),
      );
    }
    if (opts.json) {
      console.log(
        JSON.stringify(
          {
            dryRun: false,
            total: 0,
            killed: 0,
            survived: 0,
            skipped,
            results: [],
          },
          null,
          2,
        ),
      );
    } else {
      console.log(
        `变异自证汇总：0/0 KILLED（SURVIVED=0, SKIPPED=${skipped.length}）`,
      );
    }
    process.exit(0);
  }

  if (reusedAll) {
    const testsChanged =
      opts.scope === "rust"
        ? !isSameStringList(prevStamp.cargoFilters, opts.cargoFilters)
        : !isSameStringList(prevStamp.tests, opts.tests);
    if (testsChanged) {
      const baseline = runFocusedTests(opts);
      if (baseline.status !== 0) {
        if (baseline.stdout) process.stderr.write(baseline.stdout);
        if (baseline.stderr) process.stderr.write(baseline.stderr);
        console.error("错误: 基线单测未通过，中止变异复用。");
        process.exit(2);
      }
    }
    const mergedResults = scopedMutations.map((m) => ({
      ...carriedKilledById.get(m.id),
      movedLegacy: Boolean(m.movedLegacy),
    }));
    if (shouldWriteStamp) {
      if (opts.onlySpecs.length > 0 && opts.mergeStamp) {
        const mergedById = new Map();
        for (const r of prevStamp.results) {
          if (r && r.id) mergedById.set(r.id, r);
        }
        for (const r of mergedResults) {
          if (r && r.id) mergedById.set(r.id, r);
        }
        const stampResults = mutations
          .map((m) => mergedById.get(m.id))
          .filter(Boolean);
        const isComplete = mutations.every((m) => mergedById.has(m.id));
        writeStampFile(
          stampPath,
          buildStampPayload(
            opts,
            headSha,
            treeFingerprint,
            prodFingerprint,
            skipped,
            stampResults,
            isComplete,
          ),
        );
      } else {
        writeStampFile(
          stampPath,
          buildStampPayload(
            opts,
            headSha,
            treeFingerprint,
            prodFingerprint,
            skipped,
            mergedResults,
          ),
        );
      }
    }
    if (opts.json) {
      console.log(
        JSON.stringify(
          {
            dryRun: false,
            reused: true,
            modeNote,
            rerunCount: 0,
            total: mergedResults.length,
            killed: mergedResults.length,
            survived: 0,
            skipped,
            results: mergedResults,
          },
          null,
          2,
        ),
      );
    } else {
      console.log(
        `变异自证汇总：${mergedResults.length}/${mergedResults.length} KILLED（SURVIVED=0, SKIPPED=${skipped.length}, reused=true）`,
      );
    }
    process.exit(0);
  }

  if (targets.length === 0) {
    if (opts.json) {
      console.log(
        JSON.stringify(
          {
            dryRun: false,
            total: 0,
            killed: 0,
            survived: 0,
            skipped,
            results: [],
          },
          null,
          2,
        ),
      );
    } else {
      console.log("变异自证汇总：0/0 KILLED（SURVIVED=0, 无匹配变异项）");
    }
    process.exit(0);
  }

  const baseline = runFocusedTests(opts);
  if (baseline.status !== 0) {
    if (baseline.stdout) process.stderr.write(baseline.stdout);
    if (baseline.stderr) process.stderr.write(baseline.stderr);
    console.error("错误: 基线单测未通过，中止变异自证以避免假击杀。");
    process.exit(2);
  }

  let activeBackup = null;
  const restoreActive = () => {
    if (activeBackup) {
      fs.writeFileSync(activeBackup.absPath, activeBackup.buf);
      activeBackup = null;
    }
  };
  const onSignal = (sig) => {
    restoreActive();
    const exitCode = sig === "SIGINT" ? 130 : sig === "SIGTERM" ? 143 : 129;
    process.exit(exitCode);
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  process.on("SIGHUP", onSignal);

  const ranResultsById = new Map();

  try {
    for (const m of targets) {
      const entry = sourceCache.get(m.file);
      const mutatedText =
        entry.text.slice(0, m.start) + m.replacement + entry.text.slice(m.end);
      activeBackup = { absPath: entry.absPath, buf: entry.buf };
      let status = "SURVIVED";
      try {
        fs.writeFileSync(entry.absPath, mutatedText, "utf8");
        const run = runFocusedTestsForMutation(m.file, opts);
        if (run.status !== 0) {
          status = "KILLED";
        }
      } finally {
        restoreActive();
      }
      ranResultsById.set(m.id, {
        id: m.id,
        file: m.file,
        line: m.line,
        kind: m.kind,
        label: m.label,
        status,
        movedLegacy: Boolean(m.movedLegacy),
      });
    }
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    process.off("SIGHUP", onSignal);
  }

  for (const [relPath, entry] of sourceCache.entries()) {
    const currentBuf = fs.readFileSync(entry.absPath);
    if (Buffer.compare(currentBuf, entry.buf) !== 0) {
      fs.writeFileSync(entry.absPath, entry.buf);
      console.error(`错误: 文件 ${relPath} 还原校验失败，已强制重写原始字节。`);
      process.exit(2);
    }
  }

  const finalResults =
    opts.onlySpecs.length > 0
      ? scopedMutations.map(
          (m) =>
            ranResultsById.get(m.id) ??
            (carriedKilledById.has(m.id)
              ? { ...carriedKilledById.get(m.id), movedLegacy: Boolean(m.movedLegacy) }
              : undefined),
        ).filter(Boolean)
      : mutations.map((m) => ranResultsById.get(m.id) ?? carriedKilledById.get(m.id));
  const killed = finalResults.filter((r) => r.status === "KILLED").length;
  const survivors = finalResults.filter((r) => r.status === "SURVIVED");
  const survived = survivors.length;

  if (shouldWriteStamp) {
    if (opts.onlySpecs.length > 0 && opts.mergeStamp) {
      const mergedById = new Map();
      if (canReusePrev) {
        for (const r of prevStamp.results) {
          if (r && r.id) mergedById.set(r.id, r);
        }
      }
      for (const r of finalResults) {
        if (r && r.id) mergedById.set(r.id, r);
      }
      const mergedResults = mutations
        .map((m) => mergedById.get(m.id))
        .filter(Boolean);
      const isComplete = mutations.every((m) => mergedById.has(m.id));
      writeStampFile(
        stampPath,
        buildStampPayload(
          opts,
          headSha,
          treeFingerprint,
          prodFingerprint,
          skipped,
          mergedResults,
          isComplete,
        ),
      );
    } else {
      writeStampFile(
        stampPath,
        buildStampPayload(opts, headSha, treeFingerprint, prodFingerprint, skipped, finalResults),
      );
    }
  }

  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          dryRun: false,
          modeNote: modeNote || "full",
          rerunCount: targets.length,
          total: finalResults.length,
          killed,
          survived,
          skipped,
          results: finalResults,
        },
        null,
        2,
      ),
    );
  } else {
    for (const r of finalResults) {
      const movedTag = r.status === "SURVIVED" ? formatMovedSuffix(r) : "";
      console.log(`[${r.status}] ${r.file}:${r.line} ${r.label}${movedTag}`);
    }
    for (const s of skipped) {
      console.log(`[SKIPPED] ${s.file}:${s.line} [${s.kind}] (${s.reason})`);
    }
    const suffix = modeNote ? `, ${modeNote}, rerun=${targets.length}` : "";
    console.log(
      `变异自证汇总：${killed}/${finalResults.length} KILLED（SURVIVED=${survived}, SKIPPED=${skipped.length}${suffix}）`,
    );
    if (survivors.length > 0) {
      console.error("幸存项（需补齐删掉即红隔离测试）：");
      for (const s of survivors) {
        console.error(`  - ${s.file}:${s.line} ${s.label}${formatMovedSuffix(s)}`);
      }
    }
  }

  process.exitCode = survived > 0 ? 1 : 0;
  return;
}

main();
