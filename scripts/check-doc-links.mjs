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

function printUsage() {
  console.log(`用法:
  check-doc-links.mjs              扫描 AGENTS.md、CONTEXT.md 与 docs/**/*.md 的相对链接、现行文档代码路径与未提交新增裸文件名
  check-doc-links.mjs --cached     仅检查 git 暂存区中的 *.md（跳过 .scratch/）
  check-doc-links.mjs --from <ref> 扫描全量文档并按 <ref>..HEAD 校验现行文档新增裸文件名
  check-doc-links.mjs --files ...  仅检查指定相对/绝对路径（测试用）`);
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

function isLiveDoc(relPath) {
  return (
    relPath === "AGENTS.md" ||
    relPath === "CONTEXT.md" ||
    relPath === "docs/README.md" ||
    /^docs\/(architecture-design|standards|testing|agents)\//.test(relPath)
  );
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

function parseAddedLinesFromDiff(rawDiff, targetMap) {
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
      if (isLiveDoc(currentFile)) {
        const lineSet = targetMap.get(currentFile) ?? new Set();
        lineSet.add(currentLine);
        targetMap.set(currentFile, lineSet);
      }
      currentLine += 1;
    }
  }
}

function collectAddedLiveDocLines(mode, fromRef) {
  const addedMap = new Map();
  if (mode === "files") {
    return addedMap;
  }

  if (mode === "from") {
    const raw =
      tryExecGit(["diff", "--unified=0", `${fromRef}..HEAD`]) ?? "";
    parseAddedLinesFromDiff(raw, addedMap);
    return addedMap;
  }

  if (mode === "cached") {
    const raw = tryExecGit(["diff", "--cached", "--unified=0"]) ?? "";
    parseAddedLinesFromDiff(raw, addedMap);
    return addedMap;
  }

  // 默认模式：对比 HEAD 覆盖未提交暂存+工作区修改；无 HEAD 时退化为 --cached；再叠加未跟踪现行文档全行
  const hasHead = tryExecGit(["rev-parse", "--verify", "HEAD"]) !== null;
  const diffRaw = hasHead
    ? (tryExecGit(["diff", "--unified=0", "HEAD"]) ?? "")
    : (tryExecGit(["diff", "--cached", "--unified=0"]) ?? "");
  parseAddedLinesFromDiff(diffRaw, addedMap);

  const untrackedRaw =
    tryExecGit(["ls-files", "--others", "--exclude-standard"]) ?? "";
  for (const rel of untrackedRaw.split(/\r?\n/)) {
    const trimmed = rel.trim();
    if (trimmed && isLiveDoc(trimmed)) {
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

function checkFile(relInput, addedLines) {
  const absPath = path.isAbsolute(relInput)
    ? relInput
    : path.join(repoRoot, relInput);
  if (!existsSync(absPath) || !statSync(absPath).isFile()) {
    return { brokenLinks: [], missingCodePaths: [], bareFilenames: [] };
  }

  const relPath = toRepoRelative(absPath);
  const historicalArchive = isHistoricalArchiveDoc(relPath);
  const liveDoc = isLiveDoc(relPath);
  const lines = readFileSync(absPath, "utf8").split(/\r?\n/);

  const brokenLinks = [];
  const missingCodePaths = [];
  const bareFilenames = [];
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
  }

  return { brokenLinks, missingCodePaths, bareFilenames };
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

const addedLinesByFile = collectAddedLiveDocLines(mode, fromRef);
const allBrokenLinks = [];
const allMissingCodePaths = [];
const allBareFilenames = [];

for (const file of targetFiles) {
  const rel = toRepoRelative(file);
  const { brokenLinks, missingCodePaths, bareFilenames } = checkFile(
    file,
    addedLinesByFile.get(rel),
  );
  allBrokenLinks.push(...brokenLinks);
  allMissingCodePaths.push(...missingCodePaths);
  allBareFilenames.push(...bareFilenames);
}

if (
  allBrokenLinks.length > 0 ||
  allMissingCodePaths.length > 0 ||
  allBareFilenames.length > 0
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
  process.exit(1);
}

console.log(
  `文档相对链接检查通过（${targetFiles.length} 个文件，0 断链，现行文档代码路径与新增裸文件名 0 违规）`,
);
