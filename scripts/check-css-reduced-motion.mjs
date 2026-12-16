#!/usr/bin/env node
// Diff 级静态门禁：
// 1. 改动或新增的 src/**/*.css 若包含 @keyframes 或新增非 none transition，必须同文件声明 prefers-reduced-motion 降级规则；
// 2. 若文件已声明非通配 @media (prefers-reduced-motion: reduce)，新增带非纯色 transition 的单类选择器须同步加入降级选择器列表。
//
// 用法:
//   node scripts/check-css-reduced-motion.mjs              检查工作区未提交/未跟踪改动
//   node scripts/check-css-reduced-motion.mjs --cached     仅检查暂存区改动（pre-commit 用）
//   node scripts/check-css-reduced-motion.mjs --from <ref> 检查 <ref>..HEAD 改动

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const REPO_ROOT = process.env.CSS_GATE_REPO_ROOT
  ? path.resolve(process.env.CSS_GATE_REPO_ROOT)
  : path.resolve(import.meta.dirname, "..");

const COLOR_ONLY_TRANSITION_PROPS = new Set([
  "color",
  "background",
  "background-color",
  "border-color",
  "outline-color",
  "fill",
  "stroke",
  "text-decoration-color",
  "caret-color",
]);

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
        "用法: check-css-reduced-motion.mjs [--cached | --from <ref>]",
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
  });
}

function collectCandidateCssFiles(mode, fromRef) {
  const files = new Set();

  if (mode === "cached") {
    const out = runGit([
      "diff",
      "--cached",
      "--name-only",
      "--diff-filter=ACMR",
    ]);
    for (const line of out.split("\n")) {
      const trimmed = line.trim();
      if (trimmed) files.add(trimmed);
    }
  } else if (mode === "from") {
    const out = runGit([
      "diff",
      "--name-only",
      "--diff-filter=ACMR",
      `${fromRef}..HEAD`,
    ]);
    for (const line of out.split("\n")) {
      const trimmed = line.trim();
      if (trimmed) files.add(trimmed);
    }
  } else {
    const tracked = runGit(["diff", "--name-only", "--diff-filter=ACMR", "HEAD"]);
    for (const line of tracked.split("\n")) {
      const trimmed = line.trim();
      if (trimmed) files.add(trimmed);
    }
    const untracked = runGit([
      "ls-files",
      "--others",
      "--exclude-standard",
    ]);
    for (const line of untracked.split("\n")) {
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
    return runGit(["show", `:${relPath}`]);
  }
  const fullPath = path.join(REPO_ROOT, relPath);
  if (!fs.existsSync(fullPath)) {
    return "";
  }
  return fs.readFileSync(fullPath, "utf8");
}

function collectAddedCssLines(mode, fromRef, relPath, lines) {
  let diffOut = "";
  if (mode === "cached") {
    diffOut = runGit(["diff", "--cached", "-U0", "--", relPath]);
  } else if (mode === "from") {
    diffOut = runGit(["diff", "-U0", `${fromRef}..HEAD`, "--", relPath]);
  } else {
    const trackedOut = runGit(["diff", "-U0", "HEAD", "--", relPath]);
    if (trackedOut.trim()) {
      diffOut = trackedOut;
    } else {
      return new Set(lines.map((_, idx) => idx + 1));
    }
  }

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

function stripCssCommentsPreserveLines(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, (m) =>
    m.replace(/[^\n]/g, " "),
  );
}

function isColorOnlyTransition(value) {
  const parts = value
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) return false;
  return parts.every((part) => {
    const prop = part.split(/\s+/)[0];
    return COLOR_ONLY_TRANSITION_PROPS.has(prop);
  });
}

function findReducedMotionLineNumbersAndBody(lines) {
  const reducedLines = new Set();
  const bodies = [];
  let inReduced = false;
  let braceDepth = 0;
  let currentBody = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!inReduced) {
      if (/@media\b[^{]*prefers-reduced-motion\s*:\s*reduce\b/i.test(line)) {
        inReduced = true;
        braceDepth =
          (line.match(/\{/g)?.length ?? 0) - (line.match(/\}/g)?.length ?? 0);
        reducedLines.add(i + 1);
        currentBody.push(line);
        if (braceDepth <= 0 && line.includes("}")) {
          inReduced = false;
          braceDepth = 0;
          bodies.push(currentBody.join("\n"));
          currentBody = [];
        }
      }
    } else {
      reducedLines.add(i + 1);
      currentBody.push(line);
      braceDepth +=
        (line.match(/\{/g)?.length ?? 0) - (line.match(/\}/g)?.length ?? 0);
      if (braceDepth <= 0) {
        inReduced = false;
        braceDepth = 0;
        bodies.push(currentBody.join("\n"));
        currentBody = [];
      }
    }
  }
  if (currentBody.length > 0) {
    bodies.push(currentBody.join("\n"));
  }
  return { reducedLines, combinedBody: bodies.join("\n") };
}

function findEnclosingSelectorClasses(lines, lineIdx) {
  let depth = 0;
  for (let i = lineIdx; i >= 0; i -= 1) {
    const line = lines[i];
    const closes = line.match(/\}/g)?.length ?? 0;
    const opens = line.match(/\{/g)?.length ?? 0;
    if (i === lineIdx) {
      if (opens > 0) {
        const beforeBrace = line.slice(0, line.indexOf("{"));
        const matches = beforeBrace.match(/\.[A-Za-z_-][A-Za-z0-9_-]*/g) ?? [];
        return { selectorText: beforeBrace.trim(), classes: matches };
      }
      depth = closes;
      continue;
    }
    depth += closes;
    if (opens > 0) {
      depth -= opens;
      if (depth <= 0) {
        const beforeBrace = line.slice(0, line.indexOf("{"));
        const matches = beforeBrace.match(/\.[A-Za-z_-][A-Za-z0-9_-]*/g) ?? [];
        return { selectorText: beforeBrace.trim(), classes: matches };
      }
    }
  }
  return { selectorText: "", classes: [] };
}

const { mode, fromRef } = parseArgs(process.argv.slice(2));
const cssFiles = collectCandidateCssFiles(mode, fromRef);

if (cssFiles.length === 0) {
  console.log("CSS 动效降级检查通过（无改动 CSS 文件）。");
  process.exit(0);
}

const violations = [];
for (const relPath of cssFiles) {
  const raw = readCssContent(mode, relPath);
  const content = stripCssCommentsPreserveLines(raw);
  const lines = content.split("\n");
  const hasReducedMotion = /prefers-reduced-motion/i.test(content);
  const hasKeyframes = /@keyframes\b/i.test(content);

  if (hasKeyframes && !hasReducedMotion) {
    violations.push(`${relPath}（包含 @keyframes 但缺少 prefers-reduced-motion 降级规则）`);
    continue;
  }

  const addedLines = collectAddedCssLines(mode, fromRef, relPath, lines);
  const { reducedLines, combinedBody } = findReducedMotionLineNumbersAndBody(lines);
  const hasWildcardReset = /\*\s*(?:,|::|\{)/m.test(combinedBody);

  for (const ln of [...addedLines].sort((a, b) => a - b)) {
    if (ln < 1 || ln > lines.length || reducedLines.has(ln)) continue;
    const line = lines[ln - 1];
    const m = line.match(/\btransition\s*:\s*([^;!}]+)/i);
    if (!m) continue;
    const value = m[1].trim();
    if (!value || /^none$/i.test(value) || isColorOnlyTransition(value)) continue;

    if (!hasReducedMotion) {
      violations.push(
        `${relPath}:${ln}（新增非 none transition: ${value}，但文件缺少 prefers-reduced-motion 降级规则）`,
      );
      break;
    }

    if (!hasWildcardReset) {
      const { selectorText, classes } = findEnclosingSelectorClasses(lines, ln - 1);
      if (
        classes.length === 1 &&
        !selectorText.includes(",") &&
        !combinedBody.includes(classes[0])
      ) {
        violations.push(
          `${relPath}:${ln}（选择器 ${classes[0]} 新增非纯色 transition: ${value}，但未加入 @media (prefers-reduced-motion: reduce) 降级列表）`,
        );
      }
    }
  }
}

if (violations.length > 0) {
  console.error(
    "CSS 动效降级检查失败：以下样式文件存在未降级的动画/过渡：",
  );
  for (const item of violations) {
    console.error(`  - ${item}`);
  }
  process.exit(1);
}

console.log(
  `CSS 动效降级检查通过（检查 ${cssFiles.length} 个 CSS 文件，0 违规）。`,
);
