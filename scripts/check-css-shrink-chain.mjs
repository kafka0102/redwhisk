#!/usr/bin/env node
// Diff 级静态门禁：
// 改动或新增的 src/**/*.css 规则块若满足以下任一条件，必须声明 min-width: 0（或显式 min-width）：
//   1) 含可伸展项（flex: 1 / auto 或 flex-grow >= 1）且含 text-overflow: ellipsis / overflow(-x): hidden|auto|scroll / display: (inline-)flex|grid；
//   2) 显式声明 display: flex | grid（排除 inline-flex / inline-grid），未声明 flex: 0 0 auto / flex-shrink: 0，且含 flex-direction: column / flex-wrap: wrap / overflow(-x): hidden|auto|scroll / text-overflow: ellipsis。
// 可用 /* allow-no-min-width-zero: <原因> */ 豁免。
//
// 用法:
//   node scripts/check-css-shrink-chain.mjs              检查工作区未提交/未跟踪改动
//   node scripts/check-css-shrink-chain.mjs --cached     仅检查暂存区改动（pre-commit 用）
//   node scripts/check-css-shrink-chain.mjs --from <ref> 检查 <ref>..HEAD 改动

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const REPO_ROOT = process.env.CSS_GATE_REPO_ROOT
  ? path.resolve(process.env.CSS_GATE_REPO_ROOT)
  : path.resolve(import.meta.dirname, "..");

function parseArgs(argv) {
  let mode = "worktree";
  let fromRef = "";

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--cached") {
      mode = "cached";
    } else if (arg === "--from" || arg === "--base") {
      mode = "from";
      fromRef = argv[i + 1] ?? "";
      i += 1;
    } else if (arg.startsWith("--from=") || arg.startsWith("--base=")) {
      mode = "from";
      fromRef = arg.slice(arg.indexOf("=") + 1);
    } else if (arg === "-h" || arg === "--help") {
      console.log("用法: check-css-shrink-chain.mjs [--cached | --from <ref>]");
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

function runGit(args, { allowFailure = false } = {}) {
  try {
    return execFileSync("git", args, {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: allowFailure ? ["ignore", "pipe", "ignore"] : "pipe",
    });
  } catch (error) {
    if (allowFailure) return "";
    throw error;
  }
}

function collectCandidateCssFiles(mode, fromRef) {
  const files = new Set();

  if (mode === "cached") {
    for (const line of runGit([
      "diff",
      "--cached",
      "--name-only",
      "--diff-filter=ACMR",
    ]).split("\n")) {
      const trimmed = line.trim();
      if (trimmed) files.add(trimmed);
    }
  } else if (mode === "from") {
    for (const line of runGit([
      "diff",
      "--name-only",
      "--diff-filter=ACMR",
      `${fromRef}..HEAD`,
    ]).split("\n")) {
      const trimmed = line.trim();
      if (trimmed) files.add(trimmed);
    }
  } else {
    for (const line of runGit([
      "diff",
      "--name-only",
      "--diff-filter=ACMR",
      "HEAD",
    ]).split("\n")) {
      const trimmed = line.trim();
      if (trimmed) files.add(trimmed);
    }
    for (const line of runGit([
      "ls-files",
      "--others",
      "--exclude-standard",
    ]).split("\n")) {
      const trimmed = line.trim();
      if (trimmed) files.add(trimmed);
    }
  }

  return [...files]
    .filter((file) => file.startsWith("src/") && file.endsWith(".css"))
    .sort();
}

function readCssContent(mode, relPath) {
  if (mode === "cached") {
    return runGit(["show", `:${relPath}`], { allowFailure: true });
  }
  const fullPath = path.join(REPO_ROOT, relPath);
  return fs.existsSync(fullPath) ? fs.readFileSync(fullPath, "utf8") : "";
}

function parseAddedLineNumbers(diffOut) {
  const added = new Set();
  let curLine = 0;
  for (const raw of diffOut.split("\n")) {
    if (raw.startsWith("@@")) {
      const m = raw.match(/\+(\d+)/);
      curLine = m ? Number(m[1]) : 0;
    } else if (raw.startsWith("+") && !raw.startsWith("+++")) {
      added.add(curLine);
      curLine += 1;
    } else if (!raw.startsWith("-")) {
      curLine += 1;
    }
  }
  return added;
}

function collectAddedCssLines(mode, fromRef, relPath, lines) {
  if (mode === "cached") {
    return parseAddedLineNumbers(
      runGit(["diff", "--cached", "-U0", "--", relPath], {
        allowFailure: true,
      }),
    );
  }
  if (mode === "from") {
    return parseAddedLineNumbers(
      runGit(["diff", "-U0", `${fromRef}..HEAD`, "--", relPath], {
        allowFailure: true,
      }),
    );
  }
  const isTracked =
    runGit(["ls-files", "--error-unmatch", "--", relPath], {
      allowFailure: true,
    }).trim().length > 0;
  if (!isTracked) {
    return new Set(lines.map((_, idx) => idx + 1));
  }
  return parseAddedLineNumbers(
    runGit(["diff", "-U0", "HEAD", "--", relPath], { allowFailure: true }),
  );
}

function stripCssCommentsPreserveLines(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, (m) =>
    m.replace(/[^\n]/g, " "),
  );
}

const NESTED_GROUP_AT_RULE_RE = /^@(?:media|supports|layer|container|scope|document)\b/i;

function extractStyleRuleBlocks(rawCss) {
  const cleanCss = stripCssCommentsPreserveLines(rawCss);
  const blocks = [];
  let line = 1;
  let tokenStart = 0;
  let tokenStartLine = 1;
  const stack = [];
  let quote = "";

  for (let i = 0; i < cleanCss.length; i += 1) {
    const ch = cleanCss[i];
    if (ch === "\n") {
      line += 1;
    }
    if (quote) {
      if (ch === "\\" && i + 1 < cleanCss.length) {
        if (cleanCss[i + 1] === "\n") line += 1;
        i += 1;
      } else if (ch === quote) {
        quote = "";
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }

    if (ch === ";") {
      const top = stack[stack.length - 1];
      if (!top || top.kind === "group") {
        tokenStart = i + 1;
        tokenStartLine = line;
      }
      continue;
    }

    if (ch === "{") {
      const top = stack[stack.length - 1];
      if (top && (top.kind === "rule" || top.kind === "ignore")) {
        stack.push({ kind: "ignore" });
        continue;
      }
      const header = cleanCss.slice(tokenStart, i).trim();
      if (header.startsWith("@")) {
        if (NESTED_GROUP_AT_RULE_RE.test(header)) {
          stack.push({ kind: "group" });
        } else {
          stack.push({ kind: "ignore" });
        }
      } else {
        stack.push({
          kind: "rule",
          selector: header.replace(/\s+/g, " "),
          rawHeader: rawCss.slice(tokenStart, i),
          startLine: tokenStartLine,
          bodyStartIndex: i + 1,
        });
      }
      tokenStart = i + 1;
      tokenStartLine = line;
      continue;
    }

    if (ch === "}") {
      const popped = stack.pop();
      if (popped && popped.kind === "rule") {
        blocks.push({
          selector: popped.selector,
          rawHeader: popped.rawHeader,
          startLine: popped.startLine,
          endLine: line,
          body: cleanCss.slice(popped.bodyStartIndex, i),
          rawSlice: rawCss.slice(popped.bodyStartIndex, i),
        });
      }
      const nextTop = stack[stack.length - 1];
      if (!nextTop || nextTop.kind === "group") {
        tokenStart = i + 1;
        tokenStartLine = line;
      }
    }
  }

  return blocks;
}

function hasAddedLineInRange(addedLines, startLine, endLine) {
  for (const lineNo of addedLines) {
    if (lineNo >= startLine && lineNo <= endLine) {
      return true;
    }
  }
  return false;
}

function checkBlockViolatesShrinkChain(block, rawLines) {
  const prevLine = rawLines[block.startLine - 2] ?? "";
  if (
    /allow-no-min-width-zero\s*:/.test(prevLine) ||
    /allow-no-min-width-zero\s*:/.test(block.rawHeader) ||
    /allow-no-min-width-zero\s*:/.test(block.rawSlice)
  ) {
    return false;
  }

  const body = block.body;
  const hasMinWidth = /(?:^|[;\s])min-width\s*:/i.test(body);
  if (hasMinWidth) {
    return false;
  }

  const hasFlexGrow =
    /(?:^|[;\s])flex\s*:\s*(?:1(?:\s|$|;)|auto(?:\s|$|;))|(?:^|[;\s])flex-grow\s*:\s*[1-9]/i.test(
      body,
    );
  const hasTruncOrOverflowOrFlex =
    /(?:^|[;\s])text-overflow\s*:\s*ellipsis\b|(?:^|[;\s])overflow(?:-x)?\s*:\s*(?:hidden|auto|scroll)\b|(?:^|[;\s])display\s*:\s*(?:inline-)?(?:flex|grid)\b/i.test(
      body,
    );
  if (hasFlexGrow && hasTruncOrOverflowOrFlex) {
    return true;
  }

  const hasBlockFlexOrGrid = /(?:^|[;\s])display\s*:\s*(?:flex|grid)\b/i.test(
    body,
  );
  const hasFixedFlex =
    /(?:^|[;\s])flex\s*:\s*0\s+0\s+auto\b|(?:^|[;\s])flex-shrink\s*:\s*0\b/i.test(
      body,
    );
  const hasShrinkRiskLayout =
    /(?:^|[;\s])flex-direction\s*:\s*column\b|(?:^|[;\s])flex-wrap\s*:\s*wrap\b|(?:^|[;\s])overflow(?:-x)?\s*:\s*(?:hidden|auto|scroll)\b|(?:^|[;\s])text-overflow\s*:\s*ellipsis\b/i.test(
      body,
    );
  return hasBlockFlexOrGrid && !hasFixedFlex && hasShrinkRiskLayout;
}

function main() {
  const { mode, fromRef } = parseArgs(process.argv.slice(2));
  const files = collectCandidateCssFiles(mode, fromRef);
  if (files.length === 0) {
    process.exit(0);
  }

  const errors = [];
  for (const relPath of files) {
    const rawCss = readCssContent(mode, relPath);
    if (!rawCss.trim()) continue;
    const rawLines = rawCss.split("\n");
    const addedLines = collectAddedCssLines(mode, fromRef, relPath, rawLines);
    if (addedLines.size === 0) continue;

    for (const block of extractStyleRuleBlocks(rawCss)) {
      if (!hasAddedLineInRange(addedLines, block.startLine, block.endLine)) {
        continue;
      }
      if (checkBlockViolatesShrinkChain(block, rawLines)) {
        errors.push(
          `${relPath}:${block.startLine} (${block.selector || "<rule>"}) 存在 flex/grid 收缩链风险但缺少 min-width: 0；请补充 min-width: 0; 或加 /* allow-no-min-width-zero: <原因> */`,
        );
      }
    }
  }

  if (errors.length > 0) {
    console.error("CSS flex 收缩链门禁未通过：");
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  console.log(`CSS flex 收缩链门禁通过（${files.length} 个文件）。`);
}

main();
