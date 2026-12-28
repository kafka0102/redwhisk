#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(
  process.env.DOC_LINKS_ROOT || path.resolve(scriptDir, ".."),
);

const ALLOWED_BARE_SOURCE_FILENAMES = new Set([
  "vite.config.ts",
  "vitest.config.ts",
  "vitest.browser.config.ts",
  "mod.rs",
  "lib.rs",
  "main.rs",
  "build.rs",
]);

const IGNORED_DOC_SYMBOL_TOKENS = new Set([
  "true",
  "false",
  "null",
  "undefined",
  "none",
  "some",
  "async",
  "await",
  "const",
  "let",
  "fn",
  "pub",
  "export",
  "default",
  "return",
  "import",
  "from",
  "type",
  "interface",
  "struct",
  "enum",
  "mod",
  "use",
  "impl",
  "memo",
  "ref",
  "props",
  "state",
  "error",
  "json",
  "tui",
  "log",
  "jsonl",
  "ok",
  "err",
  "id",
  "path",
  "url",
  "key",
  "value",
  "name",
  "text",
  "data",
  "file",
  "dir",
]);

const PRIVATE_SYMBOL_CONTEXT_RE =
  /(内部|未导出|私有|非导出|\binternal\b|\bprivate\b|\bunexported\b|反例)/i;
const APP_PREFERENCES_REPO_REL = "src-tauri/src/db/app_preferences_repository.rs";
const RETIRED_APP_PREFERENCE_KEYS = new Set(["window_mode"]);
const APP_PREFERENCES_COLUMNS = new Set(["key", "value", "updated_at"]);
const STAGE_PREF_DRAFT_RE =
  /^(issue_board_enable_[a-z0-9_]+|enable_[a-z0-9_]+_stage)$/;

function printUsage() {
  console.log(`用法:
  check-doc-links.mjs              扫描 AGENTS.md、CONTEXT.md 与 docs/**/*.md 的相对链接、现行文档代码路径、显式路径+符号归属、新增裸文件名/未导出符号、新增 ADR 校验与改动/新增 Markdown EOF 换行符（含 docs/domain/、计划状态与偏好键）
  check-doc-links.mjs --cached     仅检查 git 暂存区中的 *.md（跳过 .scratch/）
  check-doc-links.mjs --from <ref> 扫描全量文档并按 <ref>..HEAD 校验现行文档新增裸文件名、未导出符号、新增 ADR 与改动/新增 Markdown EOF 换行符
  check-doc-links.mjs --files ...  仅检查指定相对/绝对路径（测试用；传入的 docs/adr/NNNN-*.md 与 EOF 换行符一并校验）`);
}

function parseArgs(argv) {
  let mode = null;
  let fromRef = "";
  const files = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      printUsage();
      process.exit(0);
    }
    if (arg === "--cached") {
      if (mode && mode !== "cached") {
        console.error("参数冲突：--cached 不能与 --from 或 --files 同时使用");
        printUsage();
        process.exit(2);
      }
      mode = "cached";
      continue;
    }
    if (arg === "--from") {
      if (mode) {
        console.error("参数冲突：--from 不能与其他模式参数同时使用");
        printUsage();
        process.exit(2);
      }
      const value = argv[i + 1];
      if (!value || value.startsWith("-")) {
        console.error("参数错误：--from 缺少 <ref>");
        printUsage();
        process.exit(2);
      }
      mode = "from";
      fromRef = value;
      i += 1;
      continue;
    }
    if (arg.startsWith("--from=")) {
      if (mode) {
        console.error("参数冲突：--from 不能与其他模式参数同时使用");
        printUsage();
        process.exit(2);
      }
      const value = arg.slice("--from=".length);
      if (!value) {
        console.error("参数错误：--from 缺少 <ref>");
        printUsage();
        process.exit(2);
      }
      mode = "from";
      fromRef = value;
      continue;
    }
    if (arg === "--files") {
      if (mode) {
        console.error("参数冲突：--files 不能与 --cached 或 --from 同时使用");
        printUsage();
        process.exit(2);
      }
      mode = "files";
      files.push(...argv.slice(i + 1));
      break;
    }
    console.error(`未知参数: ${arg}`);
    printUsage();
    process.exit(2);
  }

  return { mode: mode ?? "all", fromRef, files };
}

function toRepoRelative(filePath) {
  const abs = path.isAbsolute(filePath)
    ? filePath
    : path.join(repoRoot, filePath);
  return path.relative(repoRoot, abs).split(path.sep).join("/");
}

function isHistoricalArchiveDoc(relPath) {
  return relPath.startsWith("docs/superpowers/plans/");
}

function isNumberedAdrDoc(relPath) {
  return /^docs\/adr\/\d{4}-.+\.md$/.test(relPath);
}

function isLiveDoc(relPath) {
  return (
    relPath === "AGENTS.md" ||
    relPath === "CONTEXT.md" ||
    relPath === "docs/README.md" ||
    /^docs\/(architecture-design|domain|standards|testing|agents)\//.test(
      relPath,
    )
  );
}

function collectAddedAdrFiles(mode, fromRef, files) {
  const result = new Set();
  if (mode === "files") {
    for (const f of files) {
      const rel = toRepoRelative(f);
      if (isNumberedAdrDoc(rel)) {
        result.add(rel);
      }
    }
    return result;
  }

  const addLines = (raw) => {
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed && isNumberedAdrDoc(trimmed)) {
        result.add(trimmed);
      }
    }
  };

  if (mode === "from") {
    addLines(
      tryExecGit(["diff", "--name-only", "--diff-filter=A", `${fromRef}..HEAD`]) ??
        "",
    );
    return result;
  }

  if (mode === "cached") {
    addLines(
      tryExecGit(["diff", "--cached", "--name-only", "--diff-filter=A"]) ?? "",
    );
    return result;
  }

  const hasHead = tryExecGit(["rev-parse", "--verify", "HEAD"]) !== null;
  if (hasHead) {
    addLines(
      tryExecGit(["diff", "--name-only", "--diff-filter=A", "HEAD"]) ?? "",
    );
  } else {
    addLines(
      tryExecGit(["diff", "--cached", "--name-only", "--diff-filter=A"]) ?? "",
    );
  }
  addLines(tryExecGit(["ls-files", "--others", "--exclude-standard"]) ?? "");
  return result;
}

function collectTouchedMarkdownFiles(mode, fromRef, files) {
  const result = new Set();
  const addLines = (raw) => {
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (
        trimmed &&
        trimmed.endsWith(".md") &&
        !trimmed.startsWith(".scratch/")
      ) {
        result.add(trimmed);
      }
    }
  };

  if (mode === "files") {
    for (const f of files) {
      const rel = toRepoRelative(f);
      if (rel.endsWith(".md")) {
        result.add(rel);
      }
    }
    return [...result].sort();
  }

  if (mode === "from") {
    addLines(
      tryExecGit([
        "diff",
        "--name-only",
        "--diff-filter=ACMR",
        `${fromRef}..HEAD`,
      ]) ?? "",
    );
    return [...result].sort();
  }

  if (mode === "cached") {
    addLines(
      tryExecGit(["diff", "--cached", "--name-only", "--diff-filter=ACMR"]) ??
        "",
    );
    return [...result].sort();
  }

  const hasHead = tryExecGit(["rev-parse", "--verify", "HEAD"]) !== null;
  if (hasHead) {
    addLines(
      tryExecGit(["diff", "--name-only", "--diff-filter=ACMR", "HEAD"]) ?? "",
    );
  } else {
    addLines(
      tryExecGit(["diff", "--cached", "--name-only", "--diff-filter=ACMR"]) ??
        "",
    );
  }
  addLines(tryExecGit(["ls-files", "--others", "--exclude-standard"]) ?? "");
  return [...result].sort();
}

function tryExecGit(args) {
  try {
    return execFileSync("git", ["-C", repoRoot, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    return null;
  }
}

function collectDefaultFiles() {
  const result = [];
  for (const rootFile of ["AGENTS.md", "CONTEXT.md"]) {
    const full = path.join(repoRoot, rootFile);
    if (existsSync(full)) {
      result.push(rootFile);
    }
  }
  const docsDir = path.join(repoRoot, "docs");
  if (existsSync(docsDir)) {
    walkMarkdown(docsDir, result);
  }
  return result.sort();
}

function walkMarkdown(dir, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkMarkdown(full, out);
    } else if (entry.name.endsWith(".md")) {
      out.push(path.relative(repoRoot, full).split(path.sep).join("/"));
    }
  }
}

function collectCachedFiles() {
  const raw =
    tryExecGit([
      "diff",
      "--cached",
      "--name-only",
      "--diff-filter=ACMR",
    ]) ?? "";
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 &&
        line.endsWith(".md") &&
        !line.startsWith(".scratch/"),
    );
}

function addAllLinesForFile(relPath, targetMap) {
  const abs = path.join(repoRoot, relPath);
  if (!existsSync(abs) || !statSync(abs).isFile()) {
    return;
  }
  const lineCount = readFileSync(abs, "utf8").split(/\r?\n/).length;
  const lineSet = targetMap.get(relPath) ?? new Set();
  for (let lineNo = 1; lineNo <= lineCount; lineNo += 1) {
    lineSet.add(lineNo);
  }
  targetMap.set(relPath, lineSet);
}

function parseAddedLinesFromDiff(rawDiff, targetMap, addedAdrFiles) {
  let currentFile = null;
  let currentLine = 0;

  for (const line of rawDiff.split(/\r?\n/)) {
    if (line.startsWith("+++ b/")) {
      currentFile = line.slice(6).trim();
      currentLine = 0;
      continue;
    }
    if (line.startsWith("+++ ") || line.startsWith("--- ")) {
      if (line === "+++ /dev/null") {
        currentFile = null;
        currentLine = 0;
      }
      continue;
    }
    if (line.startsWith("@@ ")) {
      const match = /^@@\s+-\d+(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(line);
      currentLine = match ? Number.parseInt(match[1], 10) : 0;
      continue;
    }
    if (
      currentFile &&
      currentLine > 0 &&
      line.startsWith("+") &&
      !line.startsWith("+++")
    ) {
      if (isLiveDoc(currentFile) || addedAdrFiles.has(currentFile)) {
        const lineSet = targetMap.get(currentFile) ?? new Set();
        lineSet.add(currentLine);
        targetMap.set(currentFile, lineSet);
      }
      currentLine += 1;
    }
  }
}

function collectAddedLiveDocLines(mode, fromRef, addedAdrFiles) {
  const addedMap = new Map();
  if (mode === "files") {
    for (const rel of addedAdrFiles) {
      addAllLinesForFile(rel, addedMap);
    }
    return addedMap;
  }

  if (mode === "from") {
    const raw =
      tryExecGit(["diff", "--unified=0", `${fromRef}..HEAD`]) ?? "";
    parseAddedLinesFromDiff(raw, addedMap, addedAdrFiles);
    return addedMap;
  }

  if (mode === "cached") {
    const raw = tryExecGit(["diff", "--cached", "--unified=0"]) ?? "";
    parseAddedLinesFromDiff(raw, addedMap, addedAdrFiles);
    return addedMap;
  }

  // 默认模式：对比 HEAD 覆盖未提交暂存+工作区修改；无 HEAD 时退化为 --cached；再叠加未跟踪现行文档与新增 ADR 全行
  const hasHead = tryExecGit(["rev-parse", "--verify", "HEAD"]) !== null;
  const diffRaw = hasHead
    ? (tryExecGit(["diff", "--unified=0", "HEAD"]) ?? "")
    : (tryExecGit(["diff", "--cached", "--unified=0"]) ?? "");
  parseAddedLinesFromDiff(diffRaw, addedMap, addedAdrFiles);

  const untrackedRaw =
    tryExecGit(["ls-files", "--others", "--exclude-standard"]) ?? "";
  for (const rel of untrackedRaw.split(/\r?\n/)) {
    const trimmed = rel.trim();
    if (trimmed && (isLiveDoc(trimmed) || addedAdrFiles.has(trimmed))) {
      addAllLinesForFile(trimmed, addedMap);
    }
  }

  return addedMap;
}

function normalizeTarget(rawTarget) {
  let target = rawTarget.trim();
  if (target.startsWith("<") && target.endsWith(">")) {
    target = target.slice(1, -1).trim();
  }
  // 去掉可选标题（例如 `[label](path "title")`）
  const titleMatch = /^(\S+)\s+["']/.exec(target);
  if (titleMatch) {
    target = titleMatch[1];
  }
  return target;
}

function shouldSkipTarget(target) {
  return (
    !target ||
    target.startsWith("#") ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target)
  );
}

function resolveSingleBacktickFilePath(relPath, token) {
  if (
    !token ||
    /[\s*{}$?|<>,;=()]/.test(token) ||
    token.includes("..")
  ) {
    return null;
  }

  const clean = token.replace(
    /(:[0-9]+(-[0-9]+)?|#L[0-9]+(-L?[0-9]+)?)$/,
    "",
  );
  if (
    clean.startsWith("src-tauri/target/") ||
    clean.startsWith("dist/") ||
    clean.startsWith("node_modules/")
  ) {
    return null;
  }

  if (/^(src|src-tauri|scripts|eslint-rules|docs)\/.+\.[a-zA-Z0-9]+$/.test(clean)) {
    return clean;
  }

  if (relPath === "docs/architecture-design/tauri-contract.md") {
    if (
      /^(features|agent|agent_skill|git|db|types|logging|commands)\/.+\.rs$/.test(
        clean,
      )
    ) {
      return `src-tauri/src/${clean}`;
    }
    if (
      /^(app|features|shared|components|lib)\/.+\.(ts|tsx|css|json)$/.test(
        clean,
      )
    ) {
      return `src/${clean}`;
    }
  }

  return null;
}

function resolveSingleBacktickDirPath(token) {
  if (
    !token ||
    /[\s*{}$?|<>,;=()]/.test(token) ||
    token.includes("..")
  ) {
    return null;
  }
  const stripped = token.replace(/\/+$/, "");
  if (
    stripped.startsWith("src-tauri/target/") ||
    stripped.startsWith("dist/") ||
    stripped.startsWith("node_modules/")
  ) {
    return null;
  }
  if (/^(src|src-tauri|scripts|eslint-rules|docs)\/.+$/.test(stripped)) {
    return stripped;
  }
  if (/^(app|features|shared|components|lib)\/.+$/.test(stripped)) {
    return `src/${stripped}`;
  }
  return null;
}

function expandBacktickBraces(token) {
  const match = /^([^{}]*)\{([^{}]+,[^{}]+)\}([^{}]*)$/.exec(token);
  if (!match) {
    return null;
  }
  const [, prefix, body, suffix] = match;
  const parts = body.split(",").map((part) => part.trim());
  if (parts.some((part) => !part || /[\s*{}$?|<>;=()]/.test(part))) {
    return null;
  }
  return parts.map((part) => `${prefix}${part}${suffix}`);
}

function resolveBacktickCodePaths(relPath, rawToken) {
  const token = rawToken.trim();
  if (!token || /[\s*$?|<>;=()]/.test(token) || token.includes("..")) {
    return [];
  }

  if (!token.includes("{") && !token.includes("}")) {
    const single = resolveSingleBacktickFilePath(relPath, token);
    return single ? [single] : [];
  }

  const expanded = expandBacktickBraces(token);
  if (!expanded) {
    return [];
  }

  const isDirShorthand = token.endsWith("/");
  const resolved = [];
  for (const item of expanded) {
    const candidate = isDirShorthand
      ? resolveSingleBacktickDirPath(item)
      : resolveSingleBacktickFilePath(relPath, item);
    if (candidate) {
      resolved.push(candidate);
    }
  }
  return resolved;
}

function isDisallowedBareFilename(rawToken) {
  const token = rawToken.trim();
  if (!token || token.includes("/") || /[\s*{}$?|<>,;=():]/.test(token)) {
    return false;
  }
  if (!/^[a-zA-Z0-9._-]+\.(ts|tsx|rs|css)$/.test(token)) {
    return false;
  }
  return !ALLOWED_BARE_SOURCE_FILENAMES.has(token);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractExplicitPathSymbolRefs(relPath, line) {
  const refs = [];
  const seen = new Set();

  const tryAdd = (rawFileToken, symbol) => {
    if (!rawFileToken || !symbol) {
      return;
    }
    if (IGNORED_DOC_SYMBOL_TOKENS.has(symbol.toLowerCase())) {
      return;
    }
    const candidate = resolveSingleBacktickFilePath(
      relPath,
      rawFileToken.trim(),
    );
    if (!candidate || !/\.(?:ts|tsx|rs)$/.test(candidate)) {
      return;
    }
    const dedupeKey = `${candidate}::${symbol}`;
    if (seen.has(dedupeKey)) {
      return;
    }
    seen.add(dedupeKey);
    refs.push({ filePath: candidate, symbol });
  };

  for (const match of line.matchAll(
    /`([^`\s:;{}()[\]<>]+?\.(?:ts|tsx|rs))::([A-Za-z_][A-Za-z0-9_]*)`/g,
  )) {
    tryAdd(match[1], match[2]);
  }

  for (const match of line.matchAll(
    /`([A-Za-z_][A-Za-z0-9_]*)`\s*[（(]\s*`([^`\s]+)`\s*[）)]/g,
  )) {
    tryAdd(match[2], match[1]);
  }

  for (const match of line.matchAll(
    /`([^`\s]+)`\s*[（(]\s*`([A-Za-z_][A-Za-z0-9_]*)`\s*[）)]/g,
  )) {
    tryAdd(match[1], match[2]);
  }

  for (const match of line.matchAll(
    /`([^`\s]+)`\s*(?:的|中的|内|里)\s*`([A-Za-z_][A-Za-z0-9_]*)`/g,
  )) {
    tryAdd(match[1], match[2]);
  }

  return refs;
}

function getCachedSourceText(repoRelativePath, sourceCache) {
  if (sourceCache.has(repoRelativePath)) {
    return sourceCache.get(repoRelativePath);
  }
  const absPath = path.join(repoRoot, repoRelativePath);
  if (!existsSync(absPath) || !statSync(absPath).isFile()) {
    sourceCache.set(repoRelativePath, null);
    return null;
  }
  const content = readFileSync(absPath, "utf8");
  sourceCache.set(repoRelativePath, content);
  return content;
}

function isSymbolExportedInSource(filePath, sourceText, symbol) {
  const escaped = escapeRegExp(symbol);
  if (filePath.endsWith(".rs")) {
    const pubDeclRe = new RegExp(
      `\\bpub(?:\\s*\\([^)]*\\))?\\s+(?:async\\s+)?(?:unsafe\\s+)?(?:const\\s+)?(?:fn|struct|enum|trait|type|const|static|mod)\\s+${escaped}\\b`,
    );
    const pubUseRe = new RegExp(
      `\\bpub(?:\\s*\\([^)]*\\))?\\s+use\\s+[^;]*\\b${escaped}\\b`,
    );
    return pubDeclRe.test(sourceText) || pubUseRe.test(sourceText);
  }

  const tsDeclRe = new RegExp(
    `\\bexport\\s+(?:default\\s+)?(?:declare\\s+)?(?:async\\s+)?(?:function|const|let|var|class|interface|type|enum)\\s+${escaped}\\b`,
  );
  const tsListRe = new RegExp(
    `\\bexport\\s+(?:type\\s+)?\\{[^}]*\\b${escaped}\\b`,
  );
  const tsDefaultRe = new RegExp(`\\bexport\\s+default\\s+${escaped}\\b`);
  return (
    tsDeclRe.test(sourceText) ||
    tsListRe.test(sourceText) ||
    tsDefaultRe.test(sourceText)
  );
}

function loadAllowedAppPreferenceKeys() {
  const absPath = path.join(repoRoot, APP_PREFERENCES_REPO_REL);
  if (!existsSync(absPath) || !statSync(absPath).isFile()) {
    return null;
  }
  const source = readFileSync(absPath, "utf8");
  const keys = new Set();
  for (const match of source.matchAll(
    /\bpub\s+const\s+[A-Z0-9_]+_PREFERENCE_KEY\s*:\s*&str\s*=\s*"([^"]+)"/g,
  )) {
    keys.add(match[1]);
  }
  return keys.size > 0 ? keys : null;
}

function readPlanDocText(relPath, mode) {
  if (mode === "cached") {
    const staged = tryExecGit(["show", `:${relPath}`]);
    if (staged !== null) {
      return staged;
    }
  } else if (mode === "from") {
    const committed = tryExecGit(["show", `HEAD:${relPath}`]);
    if (committed !== null) {
      return committed;
    }
  }
  const absPath = path.join(repoRoot, relPath);
  if (!existsSync(absPath) || !statSync(absPath).isFile()) {
    return null;
  }
  return readFileSync(absPath, "utf8");
}

function collectTouchedPlanDirs(mode, fromRef, files, targetFiles) {
  const planDirs = new Set();
  const addIfPlanDoc = (relPath) => {
    const normalized = relPath.trim().replace(/\\/g, "/");
    const match = /^(docs\/superpowers\/plans\/[^/]+)\//.exec(normalized);
    if (match) {
      planDirs.add(match[1]);
    }
  };

  if (mode === "files") {
    for (const file of files) {
      addIfPlanDoc(toRepoRelative(file));
    }
    return [...planDirs].sort();
  }

  if (mode === "cached") {
    for (const rel of targetFiles) {
      addIfPlanDoc(rel);
    }
    return [...planDirs].sort();
  }

  if (mode === "from") {
    const raw =
      tryExecGit([
        "diff",
        "--name-only",
        `${fromRef}..HEAD`,
        "--",
        "docs/superpowers/plans",
      ]) ?? "";
    for (const line of raw.split(/\r?\n/)) {
      addIfPlanDoc(line);
    }
    return [...planDirs].sort();
  }

  const hasHead = tryExecGit(["rev-parse", "--verify", "HEAD"]) !== null;
  const diffRaw = hasHead
    ? (tryExecGit([
        "diff",
        "--name-only",
        "HEAD",
        "--",
        "docs/superpowers/plans",
      ]) ?? "")
    : (tryExecGit([
        "diff",
        "--cached",
        "--name-only",
        "--",
        "docs/superpowers/plans",
      ]) ?? "");
  for (const line of diffRaw.split(/\r?\n/)) {
    addIfPlanDoc(line);
  }
  const untrackedRaw =
    tryExecGit([
      "ls-files",
      "--others",
      "--exclude-standard",
      "--",
      "docs/superpowers/plans",
    ]) ?? "";
  for (const line of untrackedRaw.split(/\r?\n/)) {
    addIfPlanDoc(line);
  }
  return [...planDirs].sort();
}

function splitMarkdownTableRow(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|")) {
    return null;
  }
  return trimmed
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

const ADR_CANONICAL_STATUS_RE =
  /^(草案（Draft）|采纳（待执行|采纳（已执行)/;
const ADR_STATUS_MIN_NUMBER = 60;

function extractAdrStatusLine(text) {
  const match = /^## 状态\s*\r?\n+(?:\s*\r?\n)*([^\r\n]+)/m.exec(text);
  return match ? match[1].trim() : null;
}

function getAdrNumber(relPath) {
  const match = /^docs\/adr\/(\d{4})-.+\.md$/.exec(relPath);
  return match ? Number(match[1]) : null;
}

function checkAdrStatusConsistency(mode, touchedMdFiles) {
  const issues = [];
  const adrReadmeRel = "docs/adr/README.md";
  const adrReadmeText = readPlanDocText(adrReadmeRel, mode);
  const touchedAdrs = [...touchedMdFiles].filter(
    (rel) => isNumberedAdrDoc(rel) && (getAdrNumber(rel) ?? 0) >= ADR_STATUS_MIN_NUMBER,
  );
  const shouldScanReadme =
    adrReadmeText !== null &&
    (touchedMdFiles.includes(adrReadmeRel) || touchedAdrs.length > 0);

  const readmePendingLinks = new Set();
  if (shouldScanReadme) {
    for (const match of adrReadmeText.matchAll(
      /\[[^\]]+\]\(\.\/(\d{4}-[^)#?\s]+\.md)\)(（待执行）)?/g,
    )) {
      const targetName = match[1];
      const hasPendingTag = Boolean(match[2]);
      if (!hasPendingTag) {
        continue;
      }
      readmePendingLinks.add(`docs/adr/${targetName}`);
      const targetText = readPlanDocText(`docs/adr/${targetName}`, mode);
      if (!targetText) {
        continue;
      }
      const statusLine = extractAdrStatusLine(targetText);
      if (statusLine && !statusLine.includes("待执行")) {
        issues.push(
          `${adrReadmeRel} -> ./${targetName} 仍标注「（待执行）」，但目标 ADR 状态为「${statusLine}」`,
        );
      }
    }
  }

  for (const adrRel of touchedAdrs) {
    const adrText = readPlanDocText(adrRel, mode);
    if (!adrText) {
      continue;
    }
    const statusLine = extractAdrStatusLine(adrText);
    if (!statusLine) {
      if (adrReadmeText !== null || /^## 状态\b/m.test(adrText)) {
        issues.push(`${adrRel} -> 缺少「## 状态」段或状态行为空`);
      }
      continue;
    }
    if (!ADR_CANONICAL_STATUS_RE.test(statusLine)) {
      issues.push(
        `${adrRel} -> 状态行「${statusLine}」未采用统一术语（草案（Draft） / 采纳（待执行） / 采纳（已执行））`,
      );
      continue;
    }
    if (
      adrReadmeText !== null &&
      statusLine.includes("待执行") &&
      !readmePendingLinks.has(adrRel)
    ) {
      const fileName = adrRel.slice("docs/adr/".length);
      const readmeHasLink = adrReadmeText.includes(`./${fileName}`);
      if (readmeHasLink) {
        issues.push(
          `${adrReadmeRel} -> ./${fileName} 对应 ADR 状态为「${statusLine}」，索引链接缺少「（待执行）」`,
        );
      }
    }
  }

  return issues;
}

function checkPlanReadmeStatuses(mode, fromRef, files, targetFiles) {
  const mismatches = [];
  const planDirs = collectTouchedPlanDirs(mode, fromRef, files, targetFiles);

  for (const planDir of planDirs) {
    const readmeRel = `${planDir}/README.md`;
    const readmeText = readPlanDocText(readmeRel, mode);
    if (!readmeText) {
      continue;
    }

    const lines = readmeText.split(/\r?\n/);
    let pendingHeader = null;
    let statusColIndex = -1;

    for (const line of lines) {
      const cells = splitMarkdownTableRow(line);
      if (!cells) {
        pendingHeader = null;
        statusColIndex = -1;
        continue;
      }

      const isSeparator = cells.every((cell) => /^:?-{3,}:?$/.test(cell));
      if (isSeparator && pendingHeader) {
        statusColIndex = pendingHeader.findIndex((cell) => cell === "状态");
        pendingHeader = null;
        continue;
      }

      if (statusColIndex < 0) {
        pendingHeader = cells;
        continue;
      }

      if (statusColIndex >= cells.length) {
        continue;
      }

      const readmeStatus = cells[statusColIndex].replace(/`/g, "").trim();
      let taskLinkRel = null;
      for (const cell of cells) {
        const linkMatch = /\[[^\]]+\]\(\.?\/?(task-[^)#?\s]+\.md)\)/.exec(cell);
        if (linkMatch) {
          taskLinkRel = linkMatch[1];
          break;
        }
      }
      if (!taskLinkRel || !readmeStatus) {
        continue;
      }

      const taskRel = path.posix.join(planDir, taskLinkRel);
      const taskText = readPlanDocText(taskRel, mode);
      if (!taskText) {
        continue;
      }
      const taskStatusMatch = /^\|\s*状态\s*\|\s*([^|\n]+?)\s*\|/m.exec(
        taskText,
      );
      if (!taskStatusMatch) {
        continue;
      }
      const taskStatus = taskStatusMatch[1].replace(/`/g, "").trim();
      if (readmeStatus !== taskStatus) {
        mismatches.push(
          `${readmeRel} -> \`${taskLinkRel}\` 总览表状态为「${readmeStatus}」，但任务文件 \`${taskRel}\` 元数据状态为「${taskStatus}」`,
        );
      }
    }
  }

  return mismatches;
}

function checkFile(
  relInput,
  addedLines,
  sourceCache,
  allowedPreferenceKeys,
  isLiveOverride = false,
) {
  const absPath = path.isAbsolute(relInput)
    ? relInput
    : path.join(repoRoot, relInput);
  if (!existsSync(absPath) || !statSync(absPath).isFile()) {
    return {
      brokenLinks: [],
      missingCodePaths: [],
      bareFilenames: [],
      missingSymbols: [],
      unexportedSymbols: [],
      unknownPreferenceKeys: [],
    };
  }

  const relPath = toRepoRelative(absPath);
  const historicalArchive = isHistoricalArchiveDoc(relPath);
  const liveDoc = isLiveDoc(relPath) || isLiveOverride;
  const lines = readFileSync(absPath, "utf8").split(/\r?\n/);

  const brokenLinks = [];
  const missingCodePaths = [];
  const bareFilenames = [];
  const missingSymbols = [];
  const unexportedSymbols = [];
  const unknownPreferenceKeys = [];
  let activeFence = null;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const lineNo = index + 1;
    const fenceMatch = /^\s*(```+|~~~+)/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!activeFence) {
        activeFence = marker;
      } else if (activeFence === marker) {
        activeFence = null;
      }
      continue;
    }
    if (activeFence) {
      continue;
    }

    const withoutInlineCode = line.replace(/`[^`]*`/g, "");
    for (const match of withoutInlineCode.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/g)) {
      const rawTarget = normalizeTarget(match[1]);
      if (shouldSkipTarget(rawTarget)) {
        continue;
      }
      const cleanPath = rawTarget.split("#")[0].split("?")[0];
      if (!cleanPath) {
        continue;
      }
      const resolved = path.resolve(path.dirname(absPath), cleanPath);
      if (historicalArchive) {
        const resolvedRel = path
          .relative(repoRoot, resolved)
          .split(path.sep)
          .join("/");
        if (
          resolvedRel.startsWith("src/") ||
          resolvedRel.startsWith("src-tauri/")
        ) {
          continue;
        }
      }
      if (!existsSync(resolved)) {
        brokenLinks.push(`${relPath}:${lineNo} -> ${rawTarget}`);
      }
    }

    if (!liveDoc) {
      continue;
    }

    for (const match of line.matchAll(/`([^`]+)`/g)) {
      const rawToken = match[1];
      for (const candidate of resolveBacktickCodePaths(relPath, rawToken)) {
        if (!existsSync(path.join(repoRoot, candidate))) {
          missingCodePaths.push(
            `${relPath}:${lineNo} -> ${rawToken.trim()} (预期文件: ${candidate})`,
          );
        }
      }
    }

    if (addedLines?.has(lineNo)) {
      const withoutLinks = line.replace(/!?\[[^\]]*\]\([^)]+\)/g, "");
      for (const match of withoutLinks.matchAll(/`([^`]+)`/g)) {
        const rawToken = match[1].trim();
        if (isDisallowedBareFilename(rawToken)) {
          bareFilenames.push(
            `${relPath}:${lineNo} -> \`${rawToken}\`（现行文档须使用完整仓库相对路径，禁止裸文件名缩写）`,
          );
        }
      }
    }

    for (const ref of extractExplicitPathSymbolRefs(relPath, line)) {
      const sourceText = getCachedSourceText(ref.filePath, sourceCache);
      if (sourceText === null) {
        continue;
      }
      const symRe = new RegExp(`\\b${escapeRegExp(ref.symbol)}\\b`);
      if (!symRe.test(sourceText)) {
        missingSymbols.push(
          `${relPath}:${lineNo} -> ${ref.filePath} 中未找到符号 \`${ref.symbol}\``,
        );
        continue;
      }
      const lineProse = line.replace(/`[^`]*`/g, "");
      if (
        addedLines?.has(lineNo) &&
        !PRIVATE_SYMBOL_CONTEXT_RE.test(lineProse) &&
        !isSymbolExportedInSource(ref.filePath, sourceText, ref.symbol)
      ) {
        unexportedSymbols.push(
          `${relPath}:${lineNo} -> \`${ref.symbol}\` 在 ${ref.filePath} 中未导出（若确指内部实现请加注「内部」/「未导出」等定语）`,
        );
      }
    }

    if (allowedPreferenceKeys) {
      for (const match of line.matchAll(
        /\bapp_preferences\.([a-z][a-z0-9_]*)\b/g,
      )) {
        const prefKey = match[1];
        if (
          !APP_PREFERENCES_COLUMNS.has(prefKey) &&
          !RETIRED_APP_PREFERENCE_KEYS.has(prefKey) &&
          !allowedPreferenceKeys.has(prefKey)
        ) {
          unknownPreferenceKeys.push(
            `${relPath}:${lineNo} -> \`app_preferences.${prefKey}\` 未在 ${APP_PREFERENCES_REPO_REL} 中定义`,
          );
        }
      }

      for (const match of line.matchAll(/`([^`]+)`/g)) {
        const token = match[1].trim();
        if (
          STAGE_PREF_DRAFT_RE.test(token) &&
          !allowedPreferenceKeys.has(token)
        ) {
          unknownPreferenceKeys.push(
            `${relPath}:${lineNo} -> 偏好键 \`${token}\` 未在 ${APP_PREFERENCES_REPO_REL} 中定义（疑似旧草案命名）`,
          );
        }
      }
    }
  }

  return {
    brokenLinks,
    missingCodePaths,
    bareFilenames,
    missingSymbols,
    unexportedSymbols,
    unknownPreferenceKeys,
  };
}

const { mode, fromRef, files } = parseArgs(process.argv.slice(2));
const targetFiles =
  mode === "cached"
    ? collectCachedFiles()
    : mode === "files"
      ? files
      : collectDefaultFiles();

if (targetFiles.length === 0) {
  console.log("  (无待检查的 Markdown 文件，跳过相对链接检查)");
  process.exit(0);
}

const addedAdrFiles = collectAddedAdrFiles(mode, fromRef, files);
const touchedMdFiles = collectTouchedMarkdownFiles(mode, fromRef, files);
const addedLinesByFile = collectAddedLiveDocLines(mode, fromRef, addedAdrFiles);
const allowedPreferenceKeys = loadAllowedAppPreferenceKeys();
const sourceCache = new Map();
const allBrokenLinks = [];
const allMissingCodePaths = [];
const allBareFilenames = [];
const allMissingSymbols = [];
const allUnexportedSymbols = [];
const allUnknownPreferenceKeys = [];
const allMissingTrailingNewlines = [];

for (const file of targetFiles) {
  const rel = toRepoRelative(file);
  const {
    brokenLinks,
    missingCodePaths,
    bareFilenames,
    missingSymbols,
    unexportedSymbols,
    unknownPreferenceKeys,
  } = checkFile(
    file,
    addedLinesByFile.get(rel),
    sourceCache,
    allowedPreferenceKeys,
    addedAdrFiles.has(rel),
  );
  allBrokenLinks.push(...brokenLinks);
  allMissingCodePaths.push(...missingCodePaths);
  allBareFilenames.push(...bareFilenames);
  allMissingSymbols.push(...missingSymbols);
  allUnexportedSymbols.push(...unexportedSymbols);
  allUnknownPreferenceKeys.push(...unknownPreferenceKeys);
}

for (const rel of touchedMdFiles) {
  const abs = path.join(repoRoot, rel);
  if (!existsSync(abs) || !statSync(abs).isFile()) {
    continue;
  }
  const raw = readFileSync(abs, "utf8");
  if (raw.length > 0 && !raw.endsWith("\n")) {
    allMissingTrailingNewlines.push(`${rel} -> 缺少文件末尾换行符（EOF newline）`);
  }
}

const allPlanStatusMismatches = checkPlanReadmeStatuses(
  mode,
  fromRef,
  files,
  targetFiles,
);
const allAdrStatusIssues = checkAdrStatusConsistency(mode, touchedMdFiles);

if (
  allBrokenLinks.length > 0 ||
  allMissingCodePaths.length > 0 ||
  allBareFilenames.length > 0 ||
  allMissingSymbols.length > 0 ||
  allUnexportedSymbols.length > 0 ||
  allUnknownPreferenceKeys.length > 0 ||
  allMissingTrailingNewlines.length > 0 ||
  allPlanStatusMismatches.length > 0 ||
  allAdrStatusIssues.length > 0
) {
  if (allBrokenLinks.length > 0) {
    console.error("发现失效 Markdown 相对链接:");
    for (const item of allBrokenLinks) {
      console.error(`  ${item}`);
    }
  }
  if (allMissingCodePaths.length > 0) {
    console.error("发现现行文档中的失效反引号代码路径:");
    for (const item of allMissingCodePaths) {
      console.error(`  ${item}`);
    }
  }
  if (allBareFilenames.length > 0) {
    console.error("发现现行文档新增/改动行中的裸源码文件名缩写:");
    for (const item of allBareFilenames) {
      console.error(`  ${item}`);
    }
  }
  if (allMissingSymbols.length > 0) {
    console.error("发现现行文档中缺失的显式路径+符号定义:");
    for (const item of allMissingSymbols) {
      console.error(`  ${item}`);
    }
  }
  if (allUnexportedSymbols.length > 0) {
    console.error("发现现行文档新增/改动行中引用了未导出符号（缺少内部/未导出定语）:");
    for (const item of allUnexportedSymbols) {
      console.error(`  ${item}`);
    }
  }
  if (allUnknownPreferenceKeys.length > 0) {
    console.error("发现现行文档引用了未在 app_preferences_repository.rs 中定义的偏好键:");
    for (const item of allUnknownPreferenceKeys) {
      console.error(`  ${item}`);
    }
  }
  if (allMissingTrailingNewlines.length > 0) {
    console.error("发现改动/新增 Markdown 文件缺少末尾换行符:");
    for (const item of allMissingTrailingNewlines) {
      console.error(`  ${item}`);
    }
  }
  if (allPlanStatusMismatches.length > 0) {
    console.error("发现计划 README.md 与任务文件状态不一致:");
    for (const item of allPlanStatusMismatches) {
      console.error(`  ${item}`);
    }
  }
  if (allAdrStatusIssues.length > 0) {
    console.error("发现 ADR 状态术语或 docs/adr/README.md 索引状态不一致:");
    for (const item of allAdrStatusIssues) {
      console.error(`  ${item}`);
    }
  }
  process.exit(1);
}

if (mode === "from") {
  const skippedMd = new Set();
  const hasHead = tryExecGit(["rev-parse", "--verify", "HEAD"]) !== null;
  if (hasHead) {
    for (const line of (
      tryExecGit(["diff", "--name-only", "--diff-filter=ACMR", "HEAD"]) ?? ""
    ).split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.endsWith(".md")) skippedMd.add(trimmed);
    }
  }
  for (const line of (
    tryExecGit(["ls-files", "--others", "--exclude-standard"]) ?? ""
  ).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.endsWith(".md")) skippedMd.add(trimmed);
  }
  if (skippedMd.size > 0) {
    console.warn(
      `[告警] --from ${fromRef} 仅校验 ${fromRef}..HEAD 已提交改动，已跳过工作区 ${skippedMd.size} 个未提交/未跟踪 Markdown 改动；提交前请运行不带 --from 的 node scripts/check-doc-links.mjs`,
    );
  }
}

console.log(
  `文档相对链接检查通过（${targetFiles.length} 个文件，0 断链，现行文档/新增 ADR 代码路径、显式符号归属、新增裸文件名/未导出符号与 EOF 换行符 0 违规）`,
);
