#!/usr/bin/env node
// Diff 级静态核对清单：扫描本次 diff 改动/新增前端生产文件（src/**/*.{ts,tsx}）中的
//   1) 可选 prop / 参数默认值（optional-default）
//   2) >= 2 个子条件的复合 && / || 门控链（compound-gate）
//   3) 同函数作用域内嵌套重复的冗余子条件（stacked-gate）
// 辅助开发者与审查者在交审前逐项核对「删掉即红」正反例隔离测试。
//
// 用法:
//   node scripts/check-diff-gate-checklist.mjs                 检查工作区未提交/未跟踪改动
//   node scripts/check-diff-gate-checklist.mjs --cached        仅检查暂存区改动
//   node scripts/check-diff-gate-checklist.mjs --from <ref>    检查 <ref>..HEAD 改动
//   node scripts/check-diff-gate-checklist.mjs --files f1 ...  显式指定相对路径列表
//   node scripts/check-diff-gate-checklist.mjs --fail-on-stacking 发现 stacked-gate 时返回非 0

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const REPO_ROOT = process.env.DIFF_GATE_CHECKLIST_REPO_ROOT
  ? path.resolve(process.env.DIFF_GATE_CHECKLIST_REPO_ROOT)
  : path.resolve(import.meta.dirname, "..");

function printHelp() {
  console.log(
    [
      "用法:",
      "  node scripts/check-diff-gate-checklist.mjs [--cached | --from <ref> | --files f1 ...] [--fail-on-stacking]",
      "",
      "说明:",
      "  扫描 diff 新增/改动行中的可选默认值、复合 &&/|| 门控与同作用域叠层重复门控，输出逐行核对清单。",
    ].join("\n"),
  );
}

function parseArgs(argv) {
  let mode = "worktree";
  let fromRef = "";
  let failOnStacking = false;
  const files = [];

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
    } else if (arg === "--files") {
      mode = "files";
      for (let j = i + 1; j < argv.length; j += 1) {
        if (argv[j].startsWith("-")) {
          break;
        }
        files.push(argv[j]);
        i = j;
      }
    } else if (arg === "--fail-on-stacking") {
      failOnStacking = true;
    } else if (arg === "-h" || arg === "--help") {
      printHelp();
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
  if (mode === "files" && files.length === 0) {
    console.error("错误: --files 至少需要一个路径");
    process.exit(2);
  }

  return { mode, fromRef, failOnStacking, files };
}

function runGit(args, { allowFailure = false } = {}) {
  try {
    return execFileSync("git", ["-C", REPO_ROOT, ...args], {
      encoding: "utf8",
      maxBuffer: 20 * 1024 * 1024,
      stdio: allowFailure ? ["ignore", "pipe", "ignore"] : "pipe",
    });
  } catch (error) {
    if (allowFailure) {
      return "";
    }
    throw error;
  }
}

function isProdTsFile(relPath) {
  if (!relPath.startsWith("src/")) return false;
  if (!relPath.endsWith(".ts") && !relPath.endsWith(".tsx")) return false;
  if (relPath.endsWith(".d.ts")) return false;
  if (/\.(?:test|spec)\.(?:ts|tsx)$/.test(relPath)) return false;
  if (
    /-test-(?:fixtures|helpers)\.(?:ts|tsx)$/.test(relPath) ||
    relPath.startsWith("src/test/")
  ) {
    return false;
  }
  return fs.existsSync(path.join(REPO_ROOT, relPath));
}

function parseHunkChangedLines(diffOutput) {
  const lines = new Set();
  for (const rawLine of diffOutput.split(/\r?\n/)) {
    const match = rawLine.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
    if (!match) continue;
    const start = Number(match[1]);
    const count = match[2] === undefined ? 1 : Number(match[2]);
    for (let line = start; line < start + count; line += 1) {
      lines.add(line);
    }
  }
  return lines;
}

function resolveTargets(opts) {
  const targets = new Map(); // relPath -> Set<number> | null (null = all lines)

  if (opts.mode === "files") {
    for (const raw of opts.files) {
      const rel = raw.replace(/^\.\//, "");
      if (!isProdTsFile(rel)) continue;
      targets.set(rel, null);
    }
    return targets;
  }

  if (opts.mode === "from") {
    const added = new Set(
      runGit(
        ["diff", "--name-only", "--diff-filter=A", `${opts.fromRef}..HEAD`, "--", "src"],
        { allowFailure: true },
      )
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean),
    );
    const changed = runGit(
      ["diff", "--name-only", `${opts.fromRef}..HEAD`, "--", "src"],
      { allowFailure: true },
    )
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);

    for (const rel of changed) {
      if (!isProdTsFile(rel)) continue;
      if (added.has(rel)) {
        targets.set(rel, null);
      } else {
        const diffOut = runGit(
          ["diff", "-U0", `${opts.fromRef}..HEAD`, "--", rel],
          { allowFailure: true },
        );
        const lines = parseHunkChangedLines(diffOut);
        if (lines.size > 0) targets.set(rel, lines);
      }
    }
    return targets;
  }

  const untracked =
    opts.mode === "worktree"
      ? runGit(["ls-files", "--others", "--exclude-standard", "--", "src"], {
          allowFailure: true,
        })
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

  const diffArgs =
    opts.mode === "cached"
      ? ["diff", "--cached", "--name-only", "--", "src"]
      : ["diff", "--name-only", "HEAD", "--", "src"];

  const trackedChanged = runGit(diffArgs, { allowFailure: true })
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  const addedArgs =
    opts.mode === "cached"
      ? ["diff", "--cached", "--name-only", "--diff-filter=A", "--", "src"]
      : ["diff", "--name-only", "--diff-filter=A", "HEAD", "--", "src"];

  const trackedAdded = new Set(
    runGit(addedArgs, { allowFailure: true })
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean),
  );

  for (const rel of untracked) {
    if (isProdTsFile(rel)) targets.set(rel, null);
  }

  for (const rel of trackedChanged) {
    if (!isProdTsFile(rel)) continue;
    if (trackedAdded.has(rel)) {
      targets.set(rel, null);
      continue;
    }
    const perFileArgs =
      opts.mode === "cached"
        ? ["diff", "--cached", "-U0", "--", rel]
        : ["diff", "-U0", "HEAD", "--", rel];
    const diffOut = runGit(perFileArgs, { allowFailure: true });
    const lines = parseHunkChangedLines(diffOut);
    if (lines.size > 0) targets.set(rel, lines);
  }

  return targets;
}

function compactSnippet(text, maxLen = 78) {
  const single = text.replace(/\s+/g, " ").trim();
  return single.length > maxLen ? `${single.slice(0, maxLen - 1)}…` : single;
}

function isLineTouched(changedLines, startLine, endLine) {
  if (changedLines === null) return true;
  for (let l = startLine; l <= endLine; l += 1) {
    if (changedLines.has(l)) return true;
  }
  return false;
}

function isLogicalGateOperator(kind) {
  return (
    kind === ts.SyntaxKind.AmpersandAmpersandToken ||
    kind === ts.SyntaxKind.BarBarToken
  );
}

function collectAtomicAndClauses(expr, sourceFile, out = []) {
  const unwrapped = ts.isParenthesizedExpression(expr) ? expr.expression : expr;
  if (
    ts.isBinaryExpression(unwrapped) &&
    unwrapped.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
  ) {
    collectAtomicAndClauses(unwrapped.left, sourceFile, out);
    collectAtomicAndClauses(unwrapped.right, sourceFile, out);
    return out;
  }
  const normalized = unwrapped.getText(sourceFile).replace(/\s+/g, " ").trim();
  if (normalized.length > 0) {
    out.push(normalized);
  }
  return out;
}

function flattenLogicalChain(expr, operatorKind, out = []) {
  const unwrapped = ts.isParenthesizedExpression(expr) ? expr.expression : expr;
  if (
    ts.isBinaryExpression(unwrapped) &&
    unwrapped.operatorToken.kind === operatorKind
  ) {
    flattenLogicalChain(unwrapped.left, operatorKind, out);
    flattenLogicalChain(unwrapped.right, operatorKind, out);
    return out;
  }
  out.push(unwrapped);
  return out;
}

function inspectFile(relPath, changedLines) {
  const fullPath = path.join(REPO_ROOT, relPath);
  const content = fs.readFileSync(fullPath, "utf8");
  const scriptKind = relPath.endsWith(".tsx")
    ? ts.ScriptKind.TSX
    : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(
    relPath,
    content,
    ts.ScriptTarget.Latest,
    true,
    scriptKind,
  );

  const findings = [];
  const seenKeys = new Set();

  function addFinding(kind, line, snippet) {
    const key = `${kind}:${line}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    findings.push({ kind, line, snippet });
  }

  function walk(node, ancestorAndClauses) {
    const startLine =
      sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line +
      1;
    const endLine =
      sourceFile.getLineAndCharacterOfPosition(node.getEnd()).line + 1;

    // 1. 可选 prop / 参数默认值
    if (
      (ts.isBindingElement(node) || ts.isParameter(node)) &&
      node.initializer !== undefined &&
      isLineTouched(changedLines, startLine, startLine)
    ) {
      addFinding("optional-default", startLine, compactSnippet(node.getText(sourceFile)));
    }

    // 2. >= 2 操作数的复合 && / || 门控链（仅在链顶层报一次）
    if (
      ts.isBinaryExpression(node) &&
      isLogicalGateOperator(node.operatorToken.kind)
    ) {
      const opKind = node.operatorToken.kind;
      const parent = ts.isParenthesizedExpression(node.parent)
        ? node.parent.parent
        : node.parent;
      const isSameOpParent =
        parent &&
        ts.isBinaryExpression(parent) &&
        parent.operatorToken.kind === opKind;

      if (!isSameOpParent) {
        const operands = flattenLogicalChain(node, opKind);
        if (operands.length >= 2 && isLineTouched(changedLines, startLine, endLine)) {
          addFinding("compound-gate", startLine, compactSnippet(node.getText(sourceFile)));
        }
      }
    }

    // 3. 同函数作用域嵌套重复的 && 子条件（stacked-gate）
    if (ts.isFunctionLike(node)) {
      // 函数边界隔离，不穿透外部条件的闭包作用域
      ts.forEachChild(node, (child) => walk(child, new Set()));
      return;
    }

    if (ts.isIfStatement(node)) {
      const currentClauses = collectAtomicAndClauses(node.expression, sourceFile);
      const repeated = currentClauses.filter((c) => ancestorAndClauses.has(c));
      if (repeated.length > 0 && isLineTouched(changedLines, startLine, startLine)) {
        addFinding(
          "stacked-gate",
          startLine,
          `重复外层条件 "${compactSnippet(repeated[0], 48)}"`,
        );
      }
      const nextAncestors = new Set(ancestorAndClauses);
      for (const c of currentClauses) {
        nextAncestors.add(c);
      }
      walk(node.thenStatement, nextAncestors);
      if (node.elseStatement) {
        walk(node.elseStatement, ancestorAndClauses);
      }
      return;
    }

    ts.forEachChild(node, (child) => walk(child, ancestorAndClauses));
  }

  walk(sourceFile, new Set());
  findings.sort((a, b) => a.line - b.line);
  return findings;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const targets = resolveTargets(opts);
  if (targets.size === 0) {
    process.exit(0);
  }

  let totalFindings = 0;
  let stackedCount = 0;
  const grouped = [];

  for (const [relPath, changedLines] of [...targets.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    const findings = inspectFile(relPath, changedLines);
    if (findings.length === 0) continue;
    totalFindings += findings.length;
    stackedCount += findings.filter((f) => f.kind === "stacked-gate").length;
    grouped.push({ relPath, findings });
  }

  if (totalFindings === 0) {
    process.exit(0);
  }

  console.log(
    `diff 静态核对清单（共 ${totalFindings} 项；交审前请确认每项均有「删掉即红」省略/正反例隔离测试）:`,
  );
  for (const { relPath, findings } of grouped) {
    for (const item of findings) {
      console.log(`  - ${relPath}:${item.line} -> [${item.kind}] ${item.snippet}`);
    }
  }

  if (stackedCount > 0) {
    const prefix = opts.failOnStacking ? "错误" : "警告";
    const msg = `${prefix}：检测到 ${stackedCount} 处同作用域嵌套叠层重复门控（stacked-gate），请收口为单一真源或确认独立作用域必要性。`;
    if (opts.failOnStacking) {
      console.error(msg);
      process.exit(1);
    }
    console.warn(msg);
  }
}

main();
