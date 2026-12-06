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
// `:root` 本身即 `html` 根元素，`:root[...] html` 只会匹配 `html` 后代 `html`（恒不命中）。
const INVALID_ROOT_DESCENDANT_HTML_RE =
  /:root(?:\[[^\]]*\]|:[a-zA-Z0-9_-]+(?:\([^)]*\))?)*\s+html(?=$|[^a-zA-Z0-9_-])/;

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

function isStyleSelectorTarget(relPath) {
  if (!relPath.startsWith("src/")) return false;
  if (relPath.endsWith(".css")) return true;
  if (!relPath.endsWith(".ts") && !relPath.endsWith(".tsx")) return false;
  return !/\.(?:test|spec)\.(?:ts|tsx)$/.test(relPath);
}

function collectAddedLinesFromDiff(diffText) {
  const addedCssByFile = new Map();
  const addedSelectorTargets = new Map();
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
    if (!currentFile || !isStyleSelectorTarget(currentFile)) {
      continue;
    }
    if (line.startsWith("+") && !line.startsWith("+++")) {
      const entry = { lineNumber: currentLine, text: line.slice(1) };
      const selectorList = addedSelectorTargets.get(currentFile) ?? [];
      selectorList.push(entry);
      addedSelectorTargets.set(currentFile, selectorList);
      if (currentFile.endsWith(".css")) {
        const cssList = addedCssByFile.get(currentFile) ?? [];
        cssList.push(entry);
        addedCssByFile.set(currentFile, cssList);
      }
      currentLine += 1;
    } else if (!line.startsWith("-") && !line.startsWith("\\")) {
      currentLine += 1;
    }
  }

  return { addedCssByFile, addedSelectorTargets };
}

function collectCandidates(mode, fromRef) {
  const diffArgs =
    mode === "cached"
      ? ["diff", "--cached", "-U0", "--diff-filter=ACMR", "--", "src"]
      : mode === "from"
        ? ["diff", "-U0", "--diff-filter=ACMR", `${fromRef}..HEAD`, "--", "src"]
        : ["diff", "-U0", "--diff-filter=ACMR", "HEAD", "--", "src"];

  const { addedCssByFile, addedSelectorTargets } = collectAddedLinesFromDiff(
    runGit(diffArgs),
  );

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
      if (!trimmed || !isStyleSelectorTarget(trimmed)) {
        continue;
      }
      const content = readContent(mode, trimmed);
      const lines = content.split(/\r?\n/).map((text, index) => ({
        lineNumber: index + 1,
        text,
      }));
      addedSelectorTargets.set(trimmed, lines);
      if (trimmed.endsWith(".css")) {
        addedCssByFile.set(trimmed, lines);
      }
    }
  }

  return { addedCssByFile, addedSelectorTargets };
}

const { mode, fromRef } = parseArgs(process.argv.slice(2));
const { addedCssByFile, addedSelectorTargets } = collectCandidates(
  mode,
  fromRef,
);

if (addedCssByFile.size === 0 && addedSelectorTargets.size === 0) {
  console.log("CSS Token 存在性检查通过（无新增 CSS 行）。");
  process.exit(0);
}

const globalTokens = extractDeclaredVars(readContent(mode, TOKENS_REL_PATH));
const violations = [];
const invalidSelectors = [];

for (const [relPath, addedLines] of [...addedCssByFile.entries()].sort()) {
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

for (const [relPath, addedLines] of [...addedSelectorTargets.entries()].sort()) {
  for (const { lineNumber, text } of addedLines) {
    const cleanedLine = stripCssComments(text).replace(/^\s*\/\/.*$/, "");
    if (INVALID_ROOT_DESCENDANT_HTML_RE.test(cleanedLine)) {
      invalidSelectors.push({ relPath, lineNumber, text: cleanedLine.trim() });
    }
  }
}

if (violations.length > 0 || invalidSelectors.length > 0) {
  if (violations.length > 0) {
    console.error(
      `CSS Token 存在性检查失败：以下新增 CSS 引用了未在 ${TOKENS_REL_PATH} 或同文件中声明的变量：`,
    );
    for (const item of violations) {
      console.error(`  - ${item.relPath}:${item.lineNumber} -> var(${item.tokenName})`);
    }
  }
  if (invalidSelectors.length > 0) {
    console.error(
      "CSS 选择器检查失败：`:root` 即 `html` 本身，禁止使用恒不命中的 `:root ... html` 后代选择器（请改为 `:root[...]` 或 `:root[...] body`）：",
    );
    for (const item of invalidSelectors) {
      console.error(`  - ${item.relPath}:${item.lineNumber} -> ${item.text}`);
    }
  }
  process.exit(1);
}

console.log(
  `CSS Token 存在性检查通过（检查 ${addedCssByFile.size} 个 CSS 文件、${addedSelectorTargets.size} 个样式目标文件，0 违规）。`,
);
