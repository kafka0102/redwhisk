#!/usr/bin/env node
// Diff 级静态门禁：拦截前端 src/**/*.{ts,tsx} 中新增的规则抑制注解或跳过/聚焦测试：
//   - eslint-disable / eslint-disable-next-line / eslint-disable-line
//   - @ts-ignore / @ts-nocheck
//   - describe.skip / it.skip / test.skip / describe.only / it.only / test.only
// 仅检查 diff 新增行（及未跟踪新文件全文），存量未触碰行不误报（与 Rust check-rust-warning-allows.sh 对称）。
//
// 用法:
//   node scripts/check-frontend-suppressions.mjs              检查工作区未提交/未跟踪改动
//   node scripts/check-frontend-suppressions.mjs --cached     仅检查暂存区改动（pre-commit 用）
//   node scripts/check-frontend-suppressions.mjs --from <ref> 检查 <ref>..HEAD 改动

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const REPO_ROOT = process.env.SUPPRESSION_GATE_REPO_ROOT
  ? path.resolve(process.env.SUPPRESSION_GATE_REPO_ROOT)
  : path.resolve(import.meta.dirname, "..");

const SOURCE_FILE_PATTERN = /^src\/.*\.(ts|tsx)$/;
const FORBIDDEN_PATTERNS = [
  { label: "eslint-disable", regex: /\beslint-disable(?:-next-line|-line)?\b/ },
  { label: "@ts-ignore", regex: /@ts-ignore\b/ },
  { label: "@ts-nocheck", regex: /@ts-nocheck\b/ },
  {
    label: "跳过或聚焦测试",
    regex: /\b(?:describe|it|test)\.(?:skip|only)\s*\(/,
  },
];

function parseArgs(argv) {
  let mode = "worktree";
  let fromRef = "";

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--cached") {
      mode = "cached";
    } else if (arg === "--from") {
      mode = "from";
      fromRef = argv[i + 1] ?? "";
      i += 1;
    } else if (arg.startsWith("--from=")) {
      mode = "from";
      fromRef = arg.slice("--from=".length);
    } else if (arg === "-h" || arg === "--help") {
      console.log(
        "用法: check-frontend-suppressions.mjs [--cached | --from <ref>]",
      );
      process.exit(0);
    } else {
      console.error(`未知参数: ${arg}`);
      process.exit(2);
    }
  }

  if (mode === "from" && !fromRef) {
    console.error("错误: --from 需要提供 git ref");
    process.exit(2);
  }

  return { mode, fromRef };
}

function runGit(args) {
  return execFileSync("git", args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  });
}

function collectDiffLines(diffText) {
  const diffByFile = new Map();
  let currentFile = null;
  let currentLine = 0;

  for (const line of diffText.split(/\r?\n/)) {
    if (line.startsWith("+++ b/")) {
      currentFile = line.slice("+++ b/".length).trim();
      continue;
    }
    if (line.startsWith("+++ /dev/null")) {
      currentFile = null;
      continue;
    }
    const hunkMatch = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunkMatch) {
      currentLine = Number(hunkMatch[1]);
      continue;
    }
    if (!currentFile || !SOURCE_FILE_PATTERN.test(currentFile)) {
      continue;
    }
    if (line.startsWith("+") && !line.startsWith("+++")) {
      const entry = diffByFile.get(currentFile) ?? { added: [], removed: [] };
      entry.added.push({ lineNumber: currentLine, text: line.slice(1) });
      diffByFile.set(currentFile, entry);
      currentLine += 1;
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      const entry = diffByFile.get(currentFile) ?? { added: [], removed: [] };
      entry.removed.push({ text: line.slice(1) });
      diffByFile.set(currentFile, entry);
    } else if (!line.startsWith("\\")) {
      currentLine += 1;
    }
  }

  return diffByFile;
}

function collectCandidates(mode, fromRef) {
  const diffArgs =
    mode === "cached"
      ? ["diff", "--cached", "-U0", "--diff-filter=ACMR", "--", "src"]
      : mode === "from"
        ? ["diff", "-U0", "--diff-filter=ACMR", `${fromRef}..HEAD`, "--", "src"]
        : ["diff", "-U0", "--diff-filter=ACMR", "HEAD", "--", "src"];

  const diffByFile = collectDiffLines(runGit(diffArgs));

  if (mode === "worktree") {
    const untracked = runGit([
      "ls-files",
      "--others",
      "--exclude-standard",
      "--",
      "src",
    ]);
    for (const relPath of untracked.split(/\r?\n/)) {
      const trimmed = relPath.trim();
      if (!trimmed || !SOURCE_FILE_PATTERN.test(trimmed)) {
        continue;
      }
      const fullPath = path.join(REPO_ROOT, trimmed);
      if (!fs.existsSync(fullPath)) {
        continue;
      }
      const added = fs
        .readFileSync(fullPath, "utf8")
        .split(/\r?\n/)
        .map((text, index) => ({ lineNumber: index + 1, text }));
      diffByFile.set(trimmed, { added, removed: [] });
    }
  }

  return diffByFile;
}

function stripJsCommentsPreservingLines(source) {
  let out = "";
  let quote = null;
  let inLineComment = false;
  let inBlockComment = false;
  let escaped = false;

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1] ?? "";

    if (inLineComment) {
      if (ch === "\n") {
        inLineComment = false;
        out += "\n";
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i += 1;
      } else if (ch === "\n") {
        out += "\n";
      }
      continue;
    }
    if (quote !== null) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "/" && next === "/") {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
    }
    out += ch;
  }

  return out;
}

function readEslintConfigContent(mode) {
  const diskPath = path.join(REPO_ROOT, "eslint.config.js");
  if (mode === "cached") {
    try {
      return runGit(["show", ":eslint.config.js"]);
    } catch {
      return fs.existsSync(diskPath) ? fs.readFileSync(diskPath, "utf8") : "";
    }
  }
  if (mode === "from") {
    try {
      return runGit(["show", "HEAD:eslint.config.js"]);
    } catch {
      return "";
    }
  }
  return fs.existsSync(diskPath) ? fs.readFileSync(diskPath, "utf8") : "";
}

function createPathExistsChecker(mode) {
  if (mode === "cached") {
    const files = new Set(
      runGit(["ls-files", "-z"]).split("\0").filter(Boolean),
    );
    return (relPath) => files.has(relPath);
  }
  if (mode === "from") {
    const files = new Set(
      runGit(["ls-tree", "-r", "--name-only", "-z", "HEAD"])
        .split("\0")
        .filter(Boolean),
    );
    return (relPath) => files.has(relPath);
  }
  return (relPath) => fs.existsSync(path.join(REPO_ROOT, relPath));
}

function checkStaleEslintConfigPaths(mode) {
  const configSource = readEslintConfigContent(mode);
  if (!configSource) {
    return [];
  }
  const cleaned = stripJsCommentsPreservingLines(configSource);
  const existsInTarget = createPathExistsChecker(mode);
  const stale = [];
  const pattern = /(["'])(src\/[^"'\n*?{}[\]]+\.tsx?)\1/g;

  for (const match of cleaned.matchAll(pattern)) {
    const relPath = match[2];
    if (existsInTarget(relPath)) {
      continue;
    }
    const lineNumber = cleaned.slice(0, match.index).split("\n").length;
    stale.push({ lineNumber, relPath });
  }

  return stale;
}

const { mode, fromRef } = parseArgs(process.argv.slice(2));
const diffByFile = collectCandidates(mode, fromRef);
const staleEslintPaths = checkStaleEslintConfigPaths(mode);

const violations = [];
for (const [relPath, { added, removed }] of [...diffByFile.entries()].sort()) {
  for (const { label, regex } of FORBIDDEN_PATTERNS) {
    const addedMatches = added.filter(({ text }) => regex.test(text));
    if (addedMatches.length === 0) {
      continue;
    }
    const removedCount = removed.filter(({ text }) => regex.test(text)).length;
    if (addedMatches.length <= removedCount) {
      continue;
    }
    for (const match of addedMatches.slice(removedCount)) {
      violations.push({
        relPath,
        lineNumber: match.lineNumber,
        label,
        text: match.text.trim(),
      });
    }
  }
}

if (violations.length > 0 || staleEslintPaths.length > 0) {
  if (violations.length > 0) {
    console.error(
      "前端抑制注解与跳过测试检查失败（AGENTS.md §5 禁止新增 eslint-disable / @ts-ignore / @ts-nocheck / 跳过测试）：",
    );
    for (const item of violations) {
      console.error(
        `  - ${item.relPath}:${item.lineNumber} [${item.label}] ${item.text}`,
      );
    }
  }
  if (staleEslintPaths.length > 0) {
    console.error(
      "eslint.config.js 死路径检查失败（以下具体路径已不存在，请同步清理 eslint.config.js）：",
    );
    for (const item of staleEslintPaths) {
      console.error(`  - eslint.config.js:${item.lineNumber} -> ${item.relPath}`);
    }
  }
  process.exit(1);
}

if (diffByFile.size === 0) {
  console.log("前端抑制注解、跳过测试与 eslint.config.js 路径检查通过（无新增 TS/TSX 行）。");
  process.exit(0);
}

console.log(
  `前端抑制注解与跳过测试检查通过（检查 ${diffByFile.size} 个 TS/TSX 文件，0 违规）。`,
);
