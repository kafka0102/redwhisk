#!/usr/bin/env node
// Diff 级静态门禁：改动或新增的 src/**/*.css 新增行中若引用无回退值的
// var(--color-*|--radius-*|--shadow-*|--font-*)，该自定义属性必须在
// src/shared/styles/tokens.css 或当前 CSS 文件中已声明，防止把原型中的未定义变量带入生产样式。
//
// 用法:
//   node scripts/check-css-tokens.mjs              检查工作区未提交/未跟踪改动
//   node scripts/check-css-tokens.mjs --cached     仅检查暂存区改动（pre-commit 用）
//   node scripts/check-css-tokens.mjs --from <ref> 检查 <ref>..HEAD 改动

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const REPO_ROOT = process.env.CSS_TOKEN_GATE_REPO_ROOT
  ? path.resolve(process.env.CSS_TOKEN_GATE_REPO_ROOT)
  : path.resolve(import.meta.dirname, "..");

const TOKENS_REL_PATH = "src/shared/styles/tokens.css";
const MANAGED_TOKEN_REF =
  /var\(\s*(--(?:color|radius|shadow|font)-[a-zA-Z0-9-]+)\s*(,|\))/g;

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
      console.log("用法: check-css-tokens.mjs [--cached | --from <ref>]");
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

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function extractDeclaredVars(css) {
  const cleaned = stripCssComments(css);
  const declared = new Set();
  for (const match of cleaned.matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)) {
    declared.add(match[1]);
  }
  return declared;
}

function readContent(mode, relPath) {
  if (mode === "cached") {
    try {
      return runGit(["show", `:${relPath}`]);
    } catch {
      return "";
    }
  }
  if (mode === "from") {
    try {
      return runGit(["show", `HEAD:${relPath}`]);
    } catch {
      return "";
    }
  }
  const fullPath = path.join(REPO_ROOT, relPath);
  return fs.existsSync(fullPath) ? fs.readFileSync(fullPath, "utf8") : "";
}

function collectAddedLinesFromDiff(diffText) {
  const addedByFile = new Map();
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
    if (!currentFile || !currentFile.startsWith("src/") || !currentFile.endsWith(".css")) {
      continue;
    }
    if (line.startsWith("+") && !line.startsWith("+++")) {
      const list = addedByFile.get(currentFile) ?? [];
      list.push({ lineNumber: currentLine, text: line.slice(1) });
      addedByFile.set(currentFile, list);
      currentLine += 1;
    } else if (!line.startsWith("-") && !line.startsWith("\\")) {
      currentLine += 1;
    }
  }

  return addedByFile;
}

function collectCandidates(mode, fromRef) {
  const diffArgs =
    mode === "cached"
      ? ["diff", "--cached", "-U0", "--diff-filter=ACMR", "--", "src"]
      : mode === "from"
        ? ["diff", "-U0", "--diff-filter=ACMR", `${fromRef}..HEAD`, "--", "src"]
        : ["diff", "-U0", "--diff-filter=ACMR", "HEAD", "--", "src"];

  const addedByFile = collectAddedLinesFromDiff(runGit(diffArgs));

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
      if (!trimmed || !trimmed.startsWith("src/") || !trimmed.endsWith(".css")) {
        continue;
      }
      const content = readContent(mode, trimmed);
      const lines = content.split(/\r?\n/).map((text, index) => ({
        lineNumber: index + 1,
        text,
      }));
      addedByFile.set(trimmed, lines);
    }
  }

  return addedByFile;
}

const { mode, fromRef } = parseArgs(process.argv.slice(2));
const addedByFile = collectCandidates(mode, fromRef);

if (addedByFile.size === 0) {
  console.log("CSS Token 存在性检查通过（无新增 CSS 行）。");
  process.exit(0);
}

const globalTokens = extractDeclaredVars(readContent(mode, TOKENS_REL_PATH));
const violations = [];

for (const [relPath, addedLines] of [...addedByFile.entries()].sort()) {
  const localTokens = extractDeclaredVars(readContent(mode, relPath));
  for (const { lineNumber, text } of addedLines) {
    const cleanedLine = stripCssComments(text);
    for (const match of cleanedLine.matchAll(MANAGED_TOKEN_REF)) {
      const tokenName = match[1];
      const delimiter = match[2];
      if (delimiter === ",") {
        continue;
      }
      if (!globalTokens.has(tokenName) && !localTokens.has(tokenName)) {
        violations.push({ relPath, lineNumber, tokenName });
      }
    }
  }
}

if (violations.length > 0) {
  console.error(
    `CSS Token 存在性检查失败：以下新增 CSS 引用了未在 ${TOKENS_REL_PATH} 或同文件中声明的变量：`,
  );
  for (const item of violations) {
    console.error(`  - ${item.relPath}:${item.lineNumber} -> var(${item.tokenName})`);
  }
  process.exit(1);
}

console.log(
  `CSS Token 存在性检查通过（检查 ${addedByFile.size} 个 CSS 文件，0 违规）。`,
);
