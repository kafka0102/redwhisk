#!/usr/bin/env node
// Diff 级静态门禁：改动或新增的 src/**/*.css 若包含 @keyframes，
// 必须同文件声明 prefers-reduced-motion 降级规则（遵守 design-guide.md 可访问性约定）。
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

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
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
  const content = stripCssComments(raw);
  if (/@keyframes\b/i.test(content) && !/prefers-reduced-motion/i.test(content)) {
    violations.push(relPath);
  }
}

if (violations.length > 0) {
  console.error(
    "CSS 动效降级检查失败：以下包含 @keyframes 的样式文件缺少 @media (prefers-reduced-motion: reduce) 降级规则：",
  );
  for (const file of violations) {
    console.error(`  - ${file}`);
  }
  process.exit(1);
}

console.log(
  `CSS 动效降级检查通过（检查 ${cssFiles.length} 个 CSS 文件，0 违规）。`,
);
