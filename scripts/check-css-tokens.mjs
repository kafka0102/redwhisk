#!/usr/bin/env node
// Diff 级静态门禁：改动或新增的 src/**/*.css 新增行中若引用无回退值的
// var(--color-*|--radius-*|--shadow-*|--font-*)，该自定义属性必须在
// src/shared/styles/tokens.css 或当前 CSS 文件中已声明，防止把原型中的未定义变量带入生产样式。
// 同时拦截恒不命中的 `:root ... html`、缺少收缩链/滚动的 Markdown 容器，
// 以及 src/app/app.css 中未包入 `@layer base` 的裸元素 font/font-size 重置。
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

function stripCssCommentsPreservingLines(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, (block) =>
    block.replace(/[^\n]/g, " "),
  );
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function splitCssSelectors(prelude) {
  const selectors = [];
  let start = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let quote = null;
  let escaped = false;

  for (let i = 0; i < prelude.length; i += 1) {
    const ch = prelude[i];
    if (quote !== null) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "(") {
      parenDepth += 1;
    } else if (ch === ")" && parenDepth > 0) {
      parenDepth -= 1;
    } else if (ch === "[") {
      bracketDepth += 1;
    } else if (ch === "]" && bracketDepth > 0) {
      bracketDepth -= 1;
    } else if (ch === "," && parenDepth === 0 && bracketDepth === 0) {
      const item = prelude.slice(start, i).trim();
      if (item) selectors.push(item);
      start = i + 1;
    }
  }
  const tail = prelude.slice(start).trim();
  if (tail) selectors.push(tail);
  return selectors;
}

function parseCssRules(css) {
  const cleaned = stripCssCommentsPreservingLines(css);
  const rules = [];
  const stack = [];
  let quote = null;
  let escaped = false;
  let lineNumber = 1;
  let segmentStart = 0;
  let segmentStartLine = 1;

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (ch === "\n") {
      lineNumber += 1;
    }
    if (quote !== null) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "{") {
      const prelude = cleaned.slice(segmentStart, i).trim();
      const insideStyleRule = stack.some((item) => item.kind === "style");
      if (prelude.startsWith("@") && !insideStyleRule) {
        stack.push({ kind: "at", prelude });
      } else if (!insideStyleRule) {
        stack.push({
          kind: "style",
          selectors: splitCssSelectors(prelude),
          startLine: segmentStartLine,
          bodyStart: i + 1,
          inLayerBase: stack.some(
            (item) =>
              item.kind === "at" && /^@layer\s+base(?:\s|$)/.test(item.prelude),
          ),
        });
      } else {
        stack.push({ kind: "nested" });
      }
      segmentStart = i + 1;
      segmentStartLine = lineNumber;
      continue;
    }
    if (ch === "}") {
      const frame = stack.pop();
      if (frame?.kind === "style") {
        rules.push({
          selectors: frame.selectors,
          startLine: frame.startLine,
          endLine: lineNumber,
          body: cleaned.slice(frame.bodyStart, i),
          inLayerBase: frame.inLayerBase,
        });
      }
      if (!stack.some((item) => item.kind === "style")) {
        segmentStart = i + 1;
        segmentStartLine = lineNumber;
      }
      continue;
    }
    if (ch === ";" && stack.every((item) => item.kind === "at")) {
      segmentStart = i + 1;
      segmentStartLine = lineNumber;
    }
  }

  return rules;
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
  const touchedCssLinesByFile = new Map();
  let currentFile = null;
  let currentLine = 0;

  const markTouchedCssLine = (file, lineNum) => {
    if (!file.endsWith(".css")) return;
    let set = touchedCssLinesByFile.get(file);
    if (!set) {
      set = new Set();
      touchedCssLinesByFile.set(file, set);
    }
    set.add(Math.max(1, lineNum));
  };

  for (const line of diffText.split(/\r?\n/)) {
    if (line.startsWith("+++ b/")) {
      currentFile = line.slice("+++ b/".length).trim();
      continue;
    }
    if (line.startsWith("+++ /dev/null")) {
      currentFile = null;
      continue;
    }
    const hunkMatch = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
    if (hunkMatch) {
      currentLine = Number(hunkMatch[1]);
      if (currentFile && isStyleSelectorTarget(currentFile) && hunkMatch[2] === "0") {
        markTouchedCssLine(currentFile, currentLine);
      }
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
        markTouchedCssLine(currentFile, currentLine);
      }
      currentLine += 1;
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      markTouchedCssLine(currentFile, currentLine);
    } else if (!line.startsWith("\\")) {
      currentLine += 1;
    }
  }

  return { addedCssByFile, addedSelectorTargets, touchedCssLinesByFile };
}

function collectCandidates(mode, fromRef) {
  const diffArgs =
    mode === "cached"
      ? ["diff", "--cached", "-U0", "--diff-filter=ACMR", "--", "src"]
      : mode === "from"
        ? ["diff", "-U0", "--diff-filter=ACMR", `${fromRef}..HEAD`, "--", "src"]
        : ["diff", "-U0", "--diff-filter=ACMR", "HEAD", "--", "src"];

  const { addedCssByFile, addedSelectorTargets, touchedCssLinesByFile } =
    collectAddedLinesFromDiff(runGit(diffArgs));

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
        touchedCssLinesByFile.set(
          trimmed,
          new Set(lines.map((entry) => entry.lineNumber)),
        );
      }
    }
  }

  return { addedCssByFile, addedSelectorTargets, touchedCssLinesByFile };
}

const MARKDOWN_MAIN_CONTAINER_RE = /^(\.[\w-]*(?:markdown|md-preview))$/;
const MIN_WIDTH_ZERO_RE =
  /(?:^|[;\s])min-width\s*:\s*0(?:px|rem|em|%)?(?=\s*(?:!important)?\s*(?:;|$))/i;
const PRE_OVERFLOW_X_RE =
  /(?:^|[;\s])(?:overflow-x\s*:\s*(?:auto|scroll)|overflow\s*:\s*auto)(?=\s*(?:!important)?\s*(?:;|$))/i;

function checkMarkdownPreContainers(mode, touchedCssLinesByFile) {
  const markdownViolations = [];
  for (const [relPath, touchedLines] of [...touchedCssLinesByFile.entries()].sort()) {
    const content = readContent(mode, relPath);
    if (!content) continue;
    const rules = parseCssRules(content);
    const touchedContainers = new Set();

    for (const rule of rules) {
      let ruleTouched = false;
      for (const lineNum of touchedLines) {
        if (lineNum >= rule.startLine && lineNum <= rule.endLine) {
          ruleTouched = true;
          break;
        }
      }
      if (!ruleTouched) continue;
      for (const sel of rule.selectors) {
        const match = sel.match(MARKDOWN_MAIN_CONTAINER_RE);
        if (match) {
          touchedContainers.add(match[1]);
        }
      }
    }

    for (const containerClass of [...touchedContainers].sort()) {
      const hasMinWidthZero = rules.some(
        (rule) =>
          rule.selectors.includes(containerClass) &&
          MIN_WIDTH_ZERO_RE.test(rule.body),
      );
      const preSelectorRe = new RegExp(
        `(?:^|\\s|>)${escapeRegExp(containerClass)}(?:\\s+|\\s*>\\s*)pre$`,
      );
      const hasPreOverflow = rules.some(
        (rule) =>
          rule.selectors.some((sel) =>
            preSelectorRe.test(sel.replace(/\s+/g, " ")),
          ) && PRE_OVERFLOW_X_RE.test(rule.body),
      );

      if (!hasMinWidthZero || !hasPreOverflow) {
        markdownViolations.push({
          relPath,
          containerClass,
          missingMinWidth: !hasMinWidthZero,
          missingPreOverflow: !hasPreOverflow,
        });
      }
    }
  }
  return markdownViolations;
}

const { mode, fromRef } = parseArgs(process.argv.slice(2));
const { addedCssByFile, addedSelectorTargets, touchedCssLinesByFile } =
  collectCandidates(mode, fromRef);

if (
  addedCssByFile.size === 0 &&
  addedSelectorTargets.size === 0 &&
  touchedCssLinesByFile.size === 0
) {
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

const APP_CSS_REL_PATH = "src/app/app.css";
const BARE_ELEMENT_SELECTOR_RE =
  /^(?:button|input|textarea|select|a|p|span|div|h[1-6]|ul|ol|li|td|th|label|form|code|pre|strong|em)$/i;
const FONT_RESET_DECL_RE = /(?:^|[;\s])font(?:-size)?\s*:/i;

function checkAppCssUnlayeredFontResets(mode, touchedCssLinesByFile) {
  const touchedLines = touchedCssLinesByFile.get(APP_CSS_REL_PATH);
  if (!touchedLines || touchedLines.size === 0) return [];
  const content = readContent(mode, APP_CSS_REL_PATH);
  if (!content) return [];
  const violations = [];
  for (const rule of parseCssRules(content)) {
    if (rule.inLayerBase) continue;
    let ruleTouched = false;
    for (const lineNum of touchedLines) {
      if (lineNum >= rule.startLine && lineNum <= rule.endLine) {
        ruleTouched = true;
        break;
      }
    }
    if (!ruleTouched) continue;
    if (!FONT_RESET_DECL_RE.test(rule.body)) continue;
    const bareSelectors = rule.selectors.filter((sel) =>
      BARE_ELEMENT_SELECTOR_RE.test(sel.trim()),
    );
    if (bareSelectors.length > 0) {
      violations.push({
        relPath: APP_CSS_REL_PATH,
        lineNumber: rule.startLine,
        selectors: bareSelectors,
      });
    }
  }
  return violations;
}

const markdownViolations = checkMarkdownPreContainers(
  mode,
  touchedCssLinesByFile,
);
const appCssFontViolations = checkAppCssUnlayeredFontResets(
  mode,
  touchedCssLinesByFile,
);

if (
  violations.length > 0 ||
  invalidSelectors.length > 0 ||
  markdownViolations.length > 0 ||
  appCssFontViolations.length > 0
) {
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
  if (markdownViolations.length > 0) {
    console.error(
      "Markdown 容器防撑破检查失败：触及/新增的主容器类须在同文件声明 `min-width: 0` 且配对 `<容器类> pre` 横向滚动（`overflow-x: auto/scroll` 或 `overflow: auto`）：",
    );
    for (const item of markdownViolations) {
      const missing = [
        item.missingMinWidth ? "min-width: 0" : "",
        item.missingPreOverflow
          ? `${item.containerClass} pre { overflow-x: auto }`
          : "",
      ]
        .filter(Boolean)
        .join("、");
      console.error(`  - ${item.relPath} (${item.containerClass}) 缺少: ${missing}`);
    }
  }
  if (appCssFontViolations.length > 0) {
    console.error(
      "CSS 级联分层检查失败：`src/app/app.css` 中裸元素 `font` / `font-size` 重置须包入 `@layer base { ... }`，避免压过 Tailwind v4 `@layer utilities`：",
    );
    for (const item of appCssFontViolations) {
      console.error(
        `  - ${item.relPath}:${item.lineNumber} -> ${item.selectors.join(", ")}`,
      );
    }
  }
  process.exit(1);
}

console.log(
  `CSS Token 存在性检查通过（检查 ${addedCssByFile.size} 个 CSS 文件、${addedSelectorTargets.size} 个样式目标文件，0 违规）。`,
);
