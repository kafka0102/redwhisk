#!/usr/bin/env node
// Diff 级静态核对清单：扫描本次 diff 改动/新增生产文件（TS/TSX 与 Rust）中的
//   1) 可选 prop / 参数默认值与新增可选属性（optional-default / optional-prop）、JSX 调用点透传预警（optional-prop-wiring）及可选回调调用（optional-call）
//   2) >= 2 个子条件的复合 && / || 门控链（compound-gate）、React Effect 单条件副作用守卫（effect-guard）、空集合微优化守卫预警（redundant-size-guard）与 React 19 不可测红卸载 setState 守卫预警（untestable-unmount-setstate）
//   3) TS 多级 `??`（>= 3 操作数）与 Rust unwrap_or* / or_else 回退链（fallback-chain）
//   4) 同函数作用域内嵌套重复的冗余子条件（stacked-gate）与跨调用透传的重复可选默认值（duplicate-prop-default）
// 辅助开发者与审查者在交审前逐项核对「删掉即红」正反例隔离测试。
//
// 用法:
//   node scripts/check-diff-gate-checklist.mjs                 检查工作区未提交/未跟踪改动
//   node scripts/check-diff-gate-checklist.mjs --cached        仅检查暂存区改动
//   node scripts/check-diff-gate-checklist.mjs --from <ref>    检查 <ref>..HEAD 改动（支持 --base 别名）
//   node scripts/check-diff-gate-checklist.mjs --files f1 ...  显式指定相对路径列表
//   node scripts/check-diff-gate-checklist.mjs --scope <all|frontend|rust> 限制检查范围（默认 all）
//   node scripts/check-diff-gate-checklist.mjs --fail-on-stacking 发现 stacked-gate 或 duplicate-prop-default 时返回非 0
//   node scripts/check-diff-gate-checklist.mjs --json          以 JSON 格式输出清单（含精确 AST 位置元数据，供自动化变异脚本消费）

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const REPO_ROOT = process.env.DIFF_GATE_CHECKLIST_REPO_ROOT
  ? path.resolve(process.env.DIFF_GATE_CHECKLIST_REPO_ROOT)
  : path.resolve(import.meta.dirname, "..");

const VALID_SCOPES = new Set(["all", "frontend", "rust"]);

function printHelp() {
  console.log(
    [
      "用法:",
      "  node scripts/check-diff-gate-checklist.mjs [--cached | --from <ref> | --base <ref> | --files f1 ...] [--scope <all|frontend|rust>] [--fail-on-stacking] [--json]",
      "",
      "模式:",
      "  默认（无参数）      扫描工作区相对 HEAD 的未提交/未跟踪改动（脏工作区请省略 --from/--base）",
      "  --cached           仅扫描暂存区改动",
      "  --from / --base    仅扫描已提交 <ref>..HEAD；脏工作区误传当前 HEAD 会报错退出 2（应省略 --from/--base）",
      "  --files f1 ...     扫描指定文件的全部目标语法",
      "  --json             输出机器可读 JSON 清单（含 AST 偏移元数据，供 scripts/run-diff-mutations.mjs 消费）",
      "",
      "说明:",
      "  扫描 diff 新增/改动行中的可选默认值/属性（含 JSX 调用点透传 optional-prop-wiring 与跨调用透传重复默认值 duplicate-prop-default）、可选回调调用（optional-call）、复合 &&/|| 门控、React Effect 单条件副作用守卫（effect-guard）、空集合守卫预警、React 19 仅守卫 setState 的不可测红卸载守卫（untestable-unmount-setstate）、TS 多级 ?? 与 Rust 回退链及同作用域叠层重复门控，输出逐行核对清单。",
    ].join("\n"),
  );
}

function parseArgs(argv) {
  let mode = "worktree";
  let fromRef = "";
  let failOnStacking = false;
  let json = false;
  let scope = "all";
  const files = [];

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
    } else if (arg === "--scope") {
      scope = argv[i + 1] ?? "";
      i += 1;
    } else if (arg.startsWith("--scope=")) {
      scope = arg.slice("--scope=".length);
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
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "-h" || arg === "--help") {
      printHelp();
      process.exit(0);
    } else {
      console.error(`未知参数: ${arg}`);
      process.exit(2);
    }
  }

  if (mode === "from" && !fromRef) {
    console.error("错误: --from / --base 需要提供 git ref");
    process.exit(2);
  }
  if (mode === "files" && files.length === 0) {
    console.error("错误: --files 至少需要一个路径");
    process.exit(2);
  }
  if (!VALID_SCOPES.has(scope)) {
    console.error(`错误: --scope 必须为 all / frontend / rust，收到: ${scope}`);
    process.exit(2);
  }

  return { mode, fromRef, failOnStacking, json, scope, files };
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

function isProdRustFile(relPath) {
  if (!relPath.startsWith("src-tauri/src/") || !relPath.endsWith(".rs")) {
    return false;
  }
  if (
    /(?:_tests|_test_fixtures|_test_helpers|_fixtures)\.rs$/.test(relPath) ||
    relPath.endsWith("/tests.rs") ||
    /\/[^/]*_tests\//.test(relPath)
  ) {
    return false;
  }
  return fs.existsSync(path.join(REPO_ROOT, relPath));
}

function isProdHtmlFile(relPath) {
  return (
    relPath === "index.html" && fs.existsSync(path.join(REPO_ROOT, relPath))
  );
}

function classifyTargetKind(relPath, scope) {
  if ((scope === "all" || scope === "frontend") && isProdTsFile(relPath)) {
    return "frontend";
  }
  if ((scope === "all" || scope === "frontend") && isProdHtmlFile(relPath)) {
    return "frontend-html";
  }
  if ((scope === "all" || scope === "rust") && isProdRustFile(relPath)) {
    return "rust";
  }
  return null;
}

function scopeRoots(scope) {
  if (scope === "frontend") return ["src", "index.html"];
  if (scope === "rust") return ["src-tauri/src"];
  return ["src", "index.html", "src-tauri/src"];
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
  const targets = new Map(); // relPath -> { kind, changedLines: Set<number> | null }
  const roots = scopeRoots(opts.scope);

  if (opts.mode === "files") {
    for (const raw of opts.files) {
      const rel = raw.replace(/^\.\//, "");
      const kind = classifyTargetKind(rel, opts.scope);
      if (!kind) continue;
      targets.set(rel, { kind, changedLines: null });
    }
    return targets;
  }

  if (opts.mode === "from") {
    const resolvedFrom = runGit(
      ["rev-parse", "--verify", `${opts.fromRef}^{commit}`],
      {
        allowFailure: true,
      },
    ).trim();
    const resolvedHead = runGit(["rev-parse", "--verify", "HEAD"], {
      allowFailure: true,
    }).trim();
    if (resolvedFrom && resolvedHead && resolvedFrom === resolvedHead) {
      const dirtyTracked = runGit(
        ["diff", "--name-only", "HEAD", "--", ...roots],
        {
          allowFailure: true,
        },
      ).trim();
      const dirtyUntracked = runGit(
        ["ls-files", "--others", "--exclude-standard", "--", ...roots],
        { allowFailure: true },
      ).trim();
      if (dirtyTracked || dirtyUntracked) {
        console.error(
          `错误：--from/--base ${opts.fromRef} 解析到当前 HEAD，但工作区存在未提交/未跟踪改动（--from 仅扫描已提交的 <ref>..HEAD）。请省略 --from/--base 检查工作区，或改用 --cached。`,
        );
        process.exit(2);
      }
    }

    const added = new Set(
      runGit(
        [
          "diff",
          "--name-only",
          "--diff-filter=A",
          `${opts.fromRef}..HEAD`,
          "--",
          ...roots,
        ],
        { allowFailure: true },
      )
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean),
    );
    const changed = runGit(
      ["diff", "--name-only", `${opts.fromRef}..HEAD`, "--", ...roots],
      { allowFailure: true },
    )
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);

    for (const rel of changed) {
      const kind = classifyTargetKind(rel, opts.scope);
      if (!kind) continue;
      if (added.has(rel)) {
        targets.set(rel, { kind, changedLines: null });
      } else {
        const diffOut = runGit(
          ["diff", "-U0", `${opts.fromRef}..HEAD`, "--", rel],
          { allowFailure: true },
        );
        const lines = parseHunkChangedLines(diffOut);
        if (lines.size > 0) targets.set(rel, { kind, changedLines: lines });
      }
    }
    return targets;
  }

  const untracked =
    opts.mode === "worktree"
      ? runGit(["ls-files", "--others", "--exclude-standard", "--", ...roots], {
          allowFailure: true,
        })
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

  const diffArgs =
    opts.mode === "cached"
      ? ["diff", "--cached", "--name-only", "--", ...roots]
      : ["diff", "--name-only", "HEAD", "--", ...roots];

  const trackedChanged = runGit(diffArgs, { allowFailure: true })
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  const addedArgs =
    opts.mode === "cached"
      ? ["diff", "--cached", "--name-only", "--diff-filter=A", "--", ...roots]
      : ["diff", "--name-only", "--diff-filter=A", "HEAD", "--", ...roots];

  const trackedAdded = new Set(
    runGit(addedArgs, { allowFailure: true })
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean),
  );

  for (const rel of untracked) {
    const kind = classifyTargetKind(rel, opts.scope);
    if (kind) targets.set(rel, { kind, changedLines: null });
  }

  for (const rel of trackedChanged) {
    const kind = classifyTargetKind(rel, opts.scope);
    if (!kind) continue;
    if (trackedAdded.has(rel)) {
      targets.set(rel, { kind, changedLines: null });
      continue;
    }
    const perFileArgs =
      opts.mode === "cached"
        ? ["diff", "--cached", "-U0", "--", rel]
        : ["diff", "-U0", "HEAD", "--", rel];
    const diffOut = runGit(perFileArgs, { allowFailure: true });
    const lines = parseHunkChangedLines(diffOut);
    if (lines.size > 0) targets.set(rel, { kind, changedLines: lines });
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

function collectAtomicOrClauses(expr, sourceFile, out = []) {
  const unwrapped = ts.isParenthesizedExpression(expr) ? expr.expression : expr;
  if (
    ts.isBinaryExpression(unwrapped) &&
    unwrapped.operatorToken.kind === ts.SyntaxKind.BarBarToken
  ) {
    collectAtomicOrClauses(unwrapped.left, sourceFile, out);
    collectAtomicOrClauses(unwrapped.right, sourceFile, out);
    return out;
  }
  out.push(unwrapped);
  return out;
}

function collectAtomicConditionNodes(expr, out = []) {
  const unwrapped = ts.isParenthesizedExpression(expr) ? expr.expression : expr;
  if (
    ts.isBinaryExpression(unwrapped) &&
    isLogicalGateOperator(unwrapped.operatorToken.kind)
  ) {
    collectAtomicConditionNodes(unwrapped.left, out);
    collectAtomicConditionNodes(unwrapped.right, out);
    return out;
  }
  out.push(unwrapped);
  return out;
}

const ASSIGNMENT_OPERATOR_KINDS = new Set([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.PlusEqualsToken,
  ts.SyntaxKind.MinusEqualsToken,
  ts.SyntaxKind.AsteriskEqualsToken,
  ts.SyntaxKind.AsteriskAsteriskEqualsToken,
  ts.SyntaxKind.SlashEqualsToken,
  ts.SyntaxKind.PercentEqualsToken,
  ts.SyntaxKind.LessThanLessThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.AmpersandEqualsToken,
  ts.SyntaxKind.BarEqualsToken,
  ts.SyntaxKind.CaretEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
]);

function containsSideEffectOrCall(node) {
  let found = false;
  function visit(cur) {
    if (found) return;
    if (
      ts.isCallExpression(cur) ||
      ts.isNewExpression(cur) ||
      ts.isAwaitExpression(cur) ||
      ts.isYieldExpression(cur) ||
      (ts.isPrefixUnaryExpression(cur) &&
        (cur.operator === ts.SyntaxKind.PlusPlusToken ||
          cur.operator === ts.SyntaxKind.MinusMinusToken)) ||
      ts.isPostfixUnaryExpression(cur) ||
      (ts.isBinaryExpression(cur) &&
        ASSIGNMENT_OPERATOR_KINDS.has(cur.operatorToken.kind))
    ) {
      found = true;
      return;
    }
    ts.forEachChild(cur, visit);
  }
  visit(node);
  return found;
}

function collectExprIdentifierInfo(node) {
  const identifiers = new Set();
  let hasMemberAccess = false;
  function visit(cur) {
    if (
      ts.isPropertyAccessExpression(cur) ||
      ts.isElementAccessExpression(cur)
    ) {
      hasMemberAccess = true;
    }
    if (ts.isIdentifier(cur)) {
      identifiers.add(cur.text);
    }
    ts.forEachChild(cur, visit);
  }
  visit(node);
  return { identifiers, hasMemberAccess };
}

function collectAssignedTargetNames(node, out = new Set()) {
  if (ts.isIdentifier(node)) {
    out.add(node.text);
  } else if (
    ts.isPropertyAccessExpression(node) ||
    ts.isElementAccessExpression(node)
  ) {
    collectAssignedTargetNames(node.expression, out);
    if (ts.isPropertyAccessExpression(node)) {
      out.add(node.name.text);
    }
  } else if (
    ts.isObjectBindingPattern(node) ||
    ts.isArrayBindingPattern(node) ||
    ts.isObjectLiteralExpression(node) ||
    ts.isArrayLiteralExpression(node) ||
    ts.isBindingElement(node) ||
    ts.isPropertyAssignment(node) ||
    ts.isShorthandPropertyAssignment(node) ||
    ts.isSpreadAssignment(node) ||
    ts.isSpreadElement(node) ||
    ts.isParenthesizedExpression(node)
  ) {
    ts.forEachChild(node, (child) => collectAssignedTargetNames(child, out));
  }
  return out;
}

function inspectStatementEffects(stmt) {
  const assigned = new Set();
  let hasInvocation = false;
  function visit(cur) {
    if (
      ts.isCallExpression(cur) ||
      ts.isNewExpression(cur) ||
      ts.isAwaitExpression(cur) ||
      ts.isYieldExpression(cur)
    ) {
      hasInvocation = true;
    }
    if (
      ts.isBinaryExpression(cur) &&
      ASSIGNMENT_OPERATOR_KINDS.has(cur.operatorToken.kind)
    ) {
      collectAssignedTargetNames(cur.left, assigned);
    } else if (
      (ts.isPrefixUnaryExpression(cur) &&
        (cur.operator === ts.SyntaxKind.PlusPlusToken ||
          cur.operator === ts.SyntaxKind.MinusMinusToken)) ||
      ts.isPostfixUnaryExpression(cur)
    ) {
      collectAssignedTargetNames(cur.operand, assigned);
    } else if (ts.isVariableDeclaration(cur) && cur.initializer) {
      collectAssignedTargetNames(cur.name, assigned);
    }
    ts.forEachChild(cur, visit);
  }
  visit(stmt);
  return { assigned, hasInvocation };
}

function statementAlwaysExits(stmt) {
  if (
    ts.isReturnStatement(stmt) ||
    ts.isThrowStatement(stmt) ||
    ts.isBreakStatement(stmt) ||
    ts.isContinueStatement(stmt)
  ) {
    return true;
  }
  if (ts.isBlock(stmt)) {
    return stmt.statements.some((inner) => statementAlwaysExits(inner));
  }
  if (ts.isIfStatement(stmt) && stmt.elseStatement) {
    return (
      statementAlwaysExits(stmt.thenStatement) &&
      statementAlwaysExits(stmt.elseStatement)
    );
  }
  return false;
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

const MONITORED_INTERFACE_SUFFIX_RE =
  /(?:Props|Options|Args|Input|Config|Context)$/;
const IGNORED_JSX_PROP_NAMES = new Set([
  "className",
  "style",
  "children",
  "key",
  "id",
  "ref",
  "title",
  "disabled",
  "hidden",
  "tabIndex",
  "role",
  "type",
  "value",
  "name",
]);
const MOUNTED_REF_CLAUSE_RE = /^(?:[A-Za-z_$][\w$]*)?[Mm]ountedRef\.current$/;
const UNMOUNT_REF_CLAUSE_RE =
  /^!\s*(?:[A-Za-z_$][\w$]*)?[Mm]ountedRef\.current$/;
const IGNORED_OPTIONAL_CALL_METHODS = new Set([
  "scrollIntoView",
  "showModal",
  "requestFullscreen",
  "focus",
  "blur",
]);
const EFFECT_HOOK_NAMES = new Set(["useEffect", "useLayoutEffect"]);
const REACT_SET_STATE_ID_RE = /^set[A-Z]/;
const SIZE_OR_LENGTH_GUARD_RE =
  /^([A-Za-z_$][A-Za-z0-9_$.]*)\.(?:size|length)\s*(?:>|!==?)\s*0$/;
const COLLECTION_ITERATION_RE = /\.(?:filter|map|forEach)\s*\(/;

function readPropertyNameText(nameNode) {
  if (!nameNode) return null;
  if (ts.isIdentifier(nameNode) || ts.isStringLiteral(nameNode)) {
    return nameNode.text;
  }
  return null;
}

function isReactComponentPropsBinding(bindingNode) {
  if (!ts.isBindingElement(bindingNode)) return false;
  const pattern = bindingNode.parent;
  if (!pattern || !ts.isObjectBindingPattern(pattern)) return false;
  const param = pattern.parent;
  if (!param || !ts.isParameter(param)) return false;
  if (
    param.type &&
    ts.isTypeReferenceNode(param.type) &&
    ts.isIdentifier(param.type.typeName) &&
    /Props$/.test(param.type.typeName.text)
  ) {
    return true;
  }
  const fn = param.parent;
  if (
    fn &&
    ts.isFunctionDeclaration(fn) &&
    fn.name &&
    /^[A-Z]/.test(fn.name.text)
  ) {
    return true;
  }
  if (
    fn &&
    (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) &&
    fn.parent &&
    ts.isVariableDeclaration(fn.parent) &&
    ts.isIdentifier(fn.parent.name) &&
    /^[A-Z]/.test(fn.parent.name.text)
  ) {
    return true;
  }
  return false;
}

function getDeclaredBindingPropName(bindingNode) {
  if (bindingNode.propertyName) {
    return readPropertyNameText(bindingNode.propertyName);
  }
  return readPropertyNameText(bindingNode.name);
}

function isPureReactSetStateTail(statements) {
  if (statements.length === 0) return false;
  let setStateCount = 0;
  let hasUnsafeEffect = false;

  function visit(cur) {
    if (hasUnsafeEffect) return;
    if (
      ts.isThrowStatement(cur) ||
      ts.isNewExpression(cur) ||
      ts.isAwaitExpression(cur) ||
      ts.isYieldExpression(cur)
    ) {
      hasUnsafeEffect = true;
      return;
    }
    if (
      (ts.isPrefixUnaryExpression(cur) &&
        (cur.operator === ts.SyntaxKind.PlusPlusToken ||
          cur.operator === ts.SyntaxKind.MinusMinusToken)) ||
      ts.isPostfixUnaryExpression(cur) ||
      (ts.isBinaryExpression(cur) &&
        ASSIGNMENT_OPERATOR_KINDS.has(cur.operatorToken.kind))
    ) {
      hasUnsafeEffect = true;
      return;
    }
    if (ts.isCallExpression(cur)) {
      if (
        ts.isIdentifier(cur.expression) &&
        REACT_SET_STATE_ID_RE.test(cur.expression.text)
      ) {
        setStateCount += 1;
      } else {
        hasUnsafeEffect = true;
        return;
      }
    }
    ts.forEachChild(cur, visit);
  }

  for (const stmt of statements) {
    visit(stmt);
    if (hasUnsafeEffect) return false;
  }
  return setStateCount > 0;
}

function isMonitoredOptionalProperty(node) {
  if (!ts.isPropertySignature(node) || node.questionToken === undefined) {
    return false;
  }
  const parent = node.parent;
  if (!parent) return false;
  if (ts.isInterfaceDeclaration(parent)) {
    return MONITORED_INTERFACE_SUFFIX_RE.test(parent.name.text);
  }
  if (ts.isTypeLiteralNode(parent)) {
    if (
      ts.isTypeAliasDeclaration(parent.parent) &&
      MONITORED_INTERFACE_SUFFIX_RE.test(parent.parent.name.text)
    ) {
      return true;
    }
    if (ts.isParameter(parent.parent)) {
      return true;
    }
  }
  return false;
}

function isMonitoredOptionalParameter(node) {
  if (
    !ts.isParameter(node) ||
    node.questionToken === undefined ||
    node.initializer !== undefined
  ) {
    return false;
  }
  return (
    ts.isFunctionDeclaration(node.parent) ||
    ts.isArrowFunction(node.parent) ||
    ts.isFunctionExpression(node.parent) ||
    ts.isMethodDeclaration(node.parent) ||
    ts.isConstructorDeclaration(node.parent)
  );
}

function detectRedundantSizeGuard(node, sourceFile) {
  if (!ts.isConditionalExpression(node)) return null;
  const clauses = flattenLogicalChain(
    node.condition,
    ts.SyntaxKind.AmpersandAmpersandToken,
  );
  if (clauses.length < 2) return null;
  const clauseTexts = clauses.map((c) =>
    c.getText(sourceFile).replace(/\s+/g, " ").trim(),
  );
  const truthySet = new Set(clauseTexts);
  const matched = clauseTexts.some((text) => {
    const m = text.match(SIZE_OR_LENGTH_GUARD_RE);
    return m ? truthySet.has(m[1]) : false;
  });
  if (!matched) return null;
  if (!COLLECTION_ITERATION_RE.test(node.whenTrue.getText(sourceFile))) {
    return null;
  }
  return compactSnippet(node.condition.getText(sourceFile), 64);
}

function inspectTsSource(
  relPath,
  content,
  scriptKind,
  changedLines,
  lineOffset = 0,
  declaredOptionalPropNames = null,
  charOffset = 0,
) {
  const sourceFile = ts.createSourceFile(
    relPath,
    content,
    ts.ScriptTarget.Latest,
    true,
    scriptKind,
  );

  const findings = [];
  const seenKeys = new Set();

  function addFinding(
    kind,
    line,
    snippet,
    subClauses = null,
    extraKey = "",
    meta = null,
  ) {
    const key = extraKey ? `${kind}:${line}:${extraKey}` : `${kind}:${line}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    findings.push({ kind, line, snippet, subClauses, meta });
  }

  function collectClosureAssignedIds(fnNode) {
    const closureAssigned = new Set();
    function scan(cur, insideNestedFn) {
      if (ts.isFunctionLike(cur) && cur !== fnNode) {
        const effects = inspectStatementEffects(cur);
        for (const id of effects.assigned) {
          closureAssigned.add(id);
        }
        return;
      }
      ts.forEachChild(cur, (child) => scan(child, insideNestedFn));
    }
    ts.forEachChild(fnNode, (child) => scan(child, false));
    return closureAssigned;
  }

  function invalidateClausesForStatement(earlyExited, stmt, closureAssigned) {
    if (earlyExited.size === 0) return;
    const { assigned, hasInvocation } = inspectStatementEffects(stmt);
    for (const [key, entry] of earlyExited.entries()) {
      let invalidated = false;
      for (const id of entry.identifiers) {
        if (assigned.has(id) || (hasInvocation && closureAssigned.has(id))) {
          invalidated = true;
          break;
        }
      }
      if (!invalidated && hasInvocation && entry.hasMemberAccess) {
        invalidated = true;
      }
      if (invalidated) {
        earlyExited.delete(key);
      }
    }
  }

  function checkEarlyExitRepeats(expr, earlyExited) {
    if (earlyExited.size === 0) return;
    for (const clauseNode of collectAtomicConditionNodes(expr)) {
      if (containsSideEffectOrCall(clauseNode)) continue;
      const key = compactSnippet(clauseNode.getText(sourceFile), 200);
      if (!earlyExited.has(key)) continue;
      const clauseLine =
        sourceFile.getLineAndCharacterOfPosition(
          clauseNode.getStart(sourceFile),
        ).line +
        1 +
        lineOffset;
      if (isLineTouched(changedLines, clauseLine, clauseLine)) {
        addFinding(
          "stacked-gate",
          clauseLine,
          `早退已排除 "${compactSnippet(key, 48)}"，后续重复判断属于不可达/冗余条件`,
        );
      }
    }
  }

  function recordEarlyExitClauses(ifNode, earlyExited) {
    if (ifNode.elseStatement || !statementAlwaysExits(ifNode.thenStatement)) {
      return;
    }
    for (const clauseNode of collectAtomicOrClauses(
      ifNode.expression,
      sourceFile,
    )) {
      if (containsSideEffectOrCall(clauseNode)) continue;
      const key = compactSnippet(clauseNode.getText(sourceFile), 200);
      if (!key) continue;
      const { identifiers, hasMemberAccess } =
        collectExprIdentifierInfo(clauseNode);
      earlyExited.set(key, { identifiers, hasMemberAccess });
    }
  }

  function stripParens(expr) {
  let cur = expr;
  while (ts.isParenthesizedExpression(cur)) {
    cur = cur.expression;
  }
  return cur;
}

function isEffectHookCall(node) {
  if (!ts.isCallExpression(node)) return false;
  const callee = node.expression;
  if (ts.isIdentifier(callee)) {
    return EFFECT_HOOK_NAMES.has(callee.text);
  }
  if (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    callee.expression.text === "React"
  ) {
    return EFFECT_HOOK_NAMES.has(callee.name.text);
  }
  return false;
}

function isNullishOrTypeNarrowingExpr(expr) {
  let found = false;
  function visit(cur) {
    if (found) return;
    const unwrapped = stripParens(cur);
    if (ts.isTypeOfExpression(unwrapped)) {
      found = true;
      return;
    }
    if (ts.isBinaryExpression(unwrapped)) {
      const op = unwrapped.operatorToken.kind;
      if (op === ts.SyntaxKind.InstanceOfKeyword) {
        found = true;
        return;
      }
      if (
        op === ts.SyntaxKind.EqualsEqualsEqualsToken ||
        op === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
        op === ts.SyntaxKind.EqualsEqualsToken ||
        op === ts.SyntaxKind.ExclamationEqualsToken
      ) {
        const left = stripParens(unwrapped.left);
        const right = stripParens(unwrapped.right);
        const isNullish = (n) =>
          n.kind === ts.SyntaxKind.NullKeyword ||
          (ts.isIdentifier(n) && n.text === "undefined");
        if (isNullish(left) || isNullish(right)) {
          found = true;
          return;
        }
      }
    }
    if (
      ts.isCallExpression(unwrapped) &&
      ts.isPropertyAccessExpression(unwrapped.expression) &&
      ts.isIdentifier(unwrapped.expression.expression) &&
      unwrapped.expression.expression.text === "Array" &&
      unwrapped.expression.name.text === "isArray"
    ) {
      found = true;
      return;
    }
    ts.forEachChild(unwrapped, visit);
  }
  visit(expr);
  return found;
}

function isDereferencedInStatements(targetExpr, statements, sourceFile) {
  const unwrappedTarget = stripParens(targetExpr);
  if (
    !ts.isIdentifier(unwrappedTarget) &&
    !ts.isPropertyAccessExpression(unwrappedTarget) &&
    !ts.isElementAccessExpression(unwrappedTarget)
  ) {
    return false;
  }
  const normalizedTarget = unwrappedTarget
    .getText(sourceFile)
    .replace(/\s+/g, "");
  if (!normalizedTarget) return false;
  let found = false;
  function matchesTarget(node) {
    return (
      stripParens(node).getText(sourceFile).replace(/\s+/g, "") ===
      normalizedTarget
    );
  }
  function visit(cur) {
    if (found) return;
    if (
      (ts.isPropertyAccessExpression(cur) ||
        ts.isElementAccessExpression(cur)) &&
      matchesTarget(cur.expression)
    ) {
      found = true;
      return;
    }
    if (ts.isCallExpression(cur) && matchesTarget(cur.expression)) {
      found = true;
      return;
    }
    ts.forEachChild(cur, visit);
  }
  for (const stmt of statements) {
    visit(stmt);
    if (found) return true;
  }
  return false;
}

function checkUntestableUnmountSetState(ifNode, remainingStatements) {
    if (ifNode.elseStatement) {
      return;
    }
    const stmtStartLine =
      sourceFile.getLineAndCharacterOfPosition(ifNode.getStart(sourceFile))
        .line +
      1 +
      lineOffset;
    const exprEndLine =
      sourceFile.getLineAndCharacterOfPosition(ifNode.expression.getEnd())
        .line +
      1 +
      lineOffset;
    if (!isLineTouched(changedLines, stmtStartLine, exprEndLine)) {
      return;
    }
    const isEarlyExit = statementAlwaysExits(ifNode.thenStatement);
    if (isEarlyExit) {
      const matchedClause = collectAtomicOrClauses(
        ifNode.expression,
        sourceFile,
      ).find((clauseNode) =>
        UNMOUNT_REF_CLAUSE_RE.test(
          clauseNode.getText(sourceFile).replace(/\s+/g, " ").trim(),
        ),
      );
      if (!matchedClause || !isPureReactSetStateTail(remainingStatements)) {
        return;
      }
      const clauseText = compactSnippet(matchedClause.getText(sourceFile), 64);
      addFinding(
        "untestable-unmount-setstate",
        stmtStartLine,
        `早退守卫 "${clauseText}" 后续仅调用 React setState（React 19 卸载后 setState 为 no-op，该条件不可测红；请改用 epochRef/requestSeq/scope 守卫或移除）`,
      );
      return;
    }
    const matchedWrapped = collectAtomicAndClauses(
      ifNode.expression,
      sourceFile,
    ).find((clauseText) => MOUNTED_REF_CLAUSE_RE.test(clauseText));
    if (!matchedWrapped) {
      return;
    }
    const bodyStatements = ts.isBlock(ifNode.thenStatement)
      ? ifNode.thenStatement.statements
      : [ifNode.thenStatement];
    if (!isPureReactSetStateTail(bodyStatements)) {
      return;
    }
    const clauseText = compactSnippet(matchedWrapped, 64);
    addFinding(
      "untestable-unmount-setstate",
      stmtStartLine,
      `包裹守卫 "${clauseText}" 块内仅调用 React setState（React 19 卸载后 setState 为 no-op，该条件不可测红；请改用 epochRef/requestSeq/scope 守卫或移除）`,
    );
  }

  function checkEffectGuard(ifNode, remainingStatements, ancestorAndClauses) {
    if (ifNode.elseStatement || !statementAlwaysExits(ifNode.thenStatement)) {
      // 允许无 else 的包裹型守卫继续向下判定；有 else 则直接跳过
      if (ifNode.elseStatement) return;
    }
    const stmtStartLine =
      sourceFile.getLineAndCharacterOfPosition(ifNode.getStart(sourceFile))
        .line +
      1 +
      lineOffset;
    const exprEndLine =
      sourceFile.getLineAndCharacterOfPosition(ifNode.expression.getEnd())
        .line +
      1 +
      lineOffset;
    if (!isLineTouched(changedLines, stmtStartLine, exprEndLine)) {
      return;
    }
    if (seenKeys.has(`stacked-gate:${stmtStartLine}`)) {
      return;
    }
    const unwrapped = stripParens(ifNode.expression);
    if (
      ts.isBinaryExpression(unwrapped) &&
      isLogicalGateOperator(unwrapped.operatorToken.kind)
    ) {
      return;
    }
    const exprText = unwrapped.getText(sourceFile).replace(/\s+/g, " ").trim();
    if (!exprText || UNMOUNT_REF_CLAUSE_RE.test(exprText)) {
      return;
    }
    if (ancestorAndClauses.has(exprText)) {
      return;
    }
    if (isNullishOrTypeNarrowingExpr(unwrapped)) {
      return;
    }
    const isEarlyExit = statementAlwaysExits(ifNode.thenStatement);
    const tailStatements = isEarlyExit
      ? remainingStatements
      : ts.isBlock(ifNode.thenStatement)
        ? ifNode.thenStatement.statements
        : [ifNode.thenStatement];
    if (isPureReactSetStateTail(tailStatements)) {
      return;
    }
    if (
      isEarlyExit &&
      ts.isPrefixUnaryExpression(unwrapped) &&
      unwrapped.operator === ts.SyntaxKind.ExclamationToken &&
      isDereferencedInStatements(
        unwrapped.operand,
        remainingStatements,
        sourceFile,
      )
    ) {
      return;
    }
    if (
      !isEarlyExit &&
      isDereferencedInStatements(unwrapped, tailStatements, sourceFile)
    ) {
      return;
    }
    const replacement = isEarlyExit ? "(false)" : "(true)";
    const snippet = compactSnippet(ifNode.expression.getText(sourceFile), 64);
    addFinding(
      "effect-guard",
      stmtStartLine,
      `${snippet} -> ${replacement}`,
      null,
      String(ifNode.expression.getStart(sourceFile) + charOffset),
      {
        start: ifNode.expression.getStart(sourceFile) + charOffset,
        end: ifNode.expression.getEnd() + charOffset,
        isEarlyExit,
        replacement,
      },
    );
  }

  function walkStatements(
    statements,
    ancestorAndClauses,
    inheritedEarlyExited,
    closureAssigned,
    insideEffect,
  ) {
    const localEarlyExited = new Map(inheritedEarlyExited);
    for (let idx = 0; idx < statements.length; idx += 1) {
      const stmt = statements[idx];
      if (ts.isIfStatement(stmt)) {
        checkEarlyExitRepeats(stmt.expression, localEarlyExited);
        checkUntestableUnmountSetState(stmt, statements.slice(idx + 1));
        if (insideEffect) {
          checkEffectGuard(stmt, statements.slice(idx + 1), ancestorAndClauses);
        }
      }
      if (
        insideEffect &&
        ts.isReturnStatement(stmt) &&
        stmt.expression &&
        (ts.isArrowFunction(stmt.expression) ||
          ts.isFunctionExpression(stmt.expression))
      ) {
        const cleanupFn = stmt.expression;
        const cleanupClosureAssigned = collectClosureAssignedIds(cleanupFn);
        if (cleanupFn.body) {
          walk(
            cleanupFn.body,
            new Set(),
            new Map(),
            cleanupClosureAssigned,
            true,
          );
        }
      } else {
        walk(
          stmt,
          ancestorAndClauses,
          localEarlyExited,
          closureAssigned,
          insideEffect,
        );
      }
      invalidateClausesForStatement(localEarlyExited, stmt, closureAssigned);
      if (ts.isIfStatement(stmt)) {
        recordEarlyExitClauses(stmt, localEarlyExited);
      }
    }
  }

  function walk(
    node,
    ancestorAndClauses,
    earlyExited = new Map(),
    closureAssigned = new Set(),
    insideEffect = false,
  ) {
    const startLine =
      sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line +
      1 +
      lineOffset;
    const endLine =
      sourceFile.getLineAndCharacterOfPosition(node.getEnd()).line +
      1 +
      lineOffset;

    if (
      ts.isCallExpression(node) &&
      node.questionDotToken !== undefined &&
      isLineTouched(changedLines, startLine, startLine)
    ) {
      const isIgnoredMethod =
        ts.isPropertyAccessExpression(node.expression) &&
        IGNORED_OPTIONAL_CALL_METHODS.has(node.expression.name.text);
      if (!isIgnoredMethod) {
        const callText = compactSnippet(node.getText(sourceFile), 64);
        const qdStart = node.questionDotToken.getStart(sourceFile) + charOffset;
        const qdEnd = node.questionDotToken.getEnd() + charOffset;
        addFinding(
          "optional-call",
          startLine,
          callText,
          null,
          String(qdStart),
          {
            questionDotStart: qdStart,
            questionDotEnd: qdEnd,
            callText,
          },
        );
      }
    }

    // 1. 可选 prop / 参数默认值
    if (
      (ts.isBindingElement(node) || ts.isParameter(node)) &&
      node.initializer !== undefined &&
      isLineTouched(changedLines, startLine, startLine)
    ) {
      addFinding(
        "optional-default",
        startLine,
        compactSnippet(node.getText(sourceFile)),
        null,
        "",
        {
          start: node.getStart(sourceFile) + charOffset,
          end: node.getEnd() + charOffset,
          initializerStart: node.initializer.getStart(sourceFile) + charOffset,
          initializerEnd: node.initializer.getEnd() + charOffset,
          defaultText: node.initializer.getText(sourceFile).trim(),
        },
      );
      if (declaredOptionalPropNames && isReactComponentPropsBinding(node)) {
        const propName = getDeclaredBindingPropName(node);
        if (propName && !IGNORED_JSX_PROP_NAMES.has(propName)) {
          declaredOptionalPropNames.add(propName);
        }
      }
    }

    // 1b. 新增无默认值的可选参数或 Props/Options/Args/Input/Config/Context 可选属性
    if (
      (isMonitoredOptionalParameter(node) ||
        isMonitoredOptionalProperty(node)) &&
      isLineTouched(changedLines, startLine, startLine)
    ) {
      addFinding(
        "optional-prop",
        startLine,
        compactSnippet(node.getText(sourceFile)),
      );
      if (declaredOptionalPropNames && isMonitoredOptionalProperty(node)) {
        const propName = readPropertyNameText(node.name);
        if (propName && !IGNORED_JSX_PROP_NAMES.has(propName)) {
          declaredOptionalPropNames.add(propName);
        }
      }
    }

    // 1c. 空集合微优化守卫预警（非阻断，不计入 stackedCount）
    const redundantSizeGuard = detectRedundantSizeGuard(node, sourceFile);
    if (
      redundantSizeGuard !== null &&
      isLineTouched(changedLines, startLine, endLine)
    ) {
      addFinding(
        "redundant-size-guard",
        startLine,
        `可疑空集合微优化守卫 "${redundantSizeGuard}"（若下游不依赖原引用相等，建议简化为单一判空以避免不可测红子条件）`,
      );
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
        if (
          operands.length >= 2 &&
          isLineTouched(changedLines, startLine, endLine)
        ) {
          const subClauses = operands.map((op) =>
            compactSnippet(op.getText(sourceFile), 64),
          );
          addFinding(
            "compound-gate",
            startLine,
            compactSnippet(node.getText(sourceFile)),
            subClauses,
            String(node.getStart(sourceFile) + charOffset),
            {
              operator:
                opKind === ts.SyntaxKind.AmpersandAmpersandToken ? "&&" : "||",
              start: node.getStart(sourceFile) + charOffset,
              end: node.getEnd() + charOffset,
              clauses: operands.map((op, idx) => ({
                index: idx + 1,
                text: subClauses[idx],
                start: op.getStart(sourceFile) + charOffset,
                end: op.getEnd() + charOffset,
              })),
            },
          );
          if (opKind === ts.SyntaxKind.BarBarToken) {
            const opTexts = operands.map((op) =>
              op.getText(sourceFile).replace(/\s+/g, " ").trim(),
            );
            for (let idx = 0; idx < operands.length; idx += 1) {
              const text = opTexts[idx];
              const emptyMatch =
                text.match(
                  /^([A-Za-z_$][A-Za-z0-9_$.]*)\.length\s*===?\s*0$/,
                ) ?? text.match(/^!([A-Za-z_$][A-Za-z0-9_$.]*)\.length$/);
              if (!emptyMatch) continue;
              const recv = emptyMatch[1];
              const hasEvery = opTexts.some(
                (other, otherIdx) =>
                  otherIdx !== idx && other.startsWith(`${recv}.every(`),
              );
              if (hasEvery) {
                const opLine =
                  sourceFile.getLineAndCharacterOfPosition(
                    operands[idx].getStart(sourceFile),
                  ).line +
                  1 +
                  lineOffset;
                addFinding(
                  "stacked-gate",
                  opLine,
                  `空真冗余条件 "${text}" 已被 "${recv}.every(...)" 包含`,
                );
              }
            }
          }
        }
      }
    }

    // 2b. >= 2 级（>= 3 操作数）的 TS `??` 多级回退链（仅在链顶层报一次）
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
    ) {
      const parent = ts.isParenthesizedExpression(node.parent)
        ? node.parent.parent
        : node.parent;
      const isSameOpParent =
        parent &&
        ts.isBinaryExpression(parent) &&
        parent.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken;

      if (!isSameOpParent) {
        const operands = flattenLogicalChain(
          node,
          ts.SyntaxKind.QuestionQuestionToken,
        );
        if (
          operands.length >= 3 &&
          isLineTouched(changedLines, startLine, endLine)
        ) {
          const subClauses = operands.map((op) =>
            compactSnippet(op.getText(sourceFile), 64),
          );
          addFinding(
            "fallback-chain",
            startLine,
            compactSnippet(node.getText(sourceFile)),
            subClauses,
            String(node.getStart(sourceFile) + charOffset),
            {
              operator: "??",
              start: node.getStart(sourceFile) + charOffset,
              end: node.getEnd() + charOffset,
              clauses: operands.map((op, idx) => ({
                index: idx + 1,
                text: subClauses[idx],
                start: op.getStart(sourceFile) + charOffset,
                end: op.getEnd() + charOffset,
              })),
            },
          );
        }
      }
    }

    if (
      isEffectHookCall(node) &&
      node.arguments.length > 0 &&
      (ts.isArrowFunction(node.arguments[0]) ||
        ts.isFunctionExpression(node.arguments[0]))
    ) {
      walk(
        node.expression,
        ancestorAndClauses,
        earlyExited,
        closureAssigned,
        insideEffect,
      );
      const effectCb = node.arguments[0];
      const cbClosureAssigned = collectClosureAssignedIds(effectCb);
      if (effectCb.body) {
        walk(effectCb.body, new Set(), new Map(), cbClosureAssigned, true);
      }
      for (let i = 1; i < node.arguments.length; i += 1) {
        walk(
          node.arguments[i],
          ancestorAndClauses,
          earlyExited,
          closureAssigned,
          insideEffect,
        );
      }
      return;
    }

    // 3. 同函数作用域嵌套重复的 && 子条件与早退顺序重复条件（stacked-gate）
    if (ts.isFunctionLike(node)) {
      // 函数边界隔离，不穿透外部条件的闭包作用域
      const fnClosureAssigned = collectClosureAssignedIds(node);
      ts.forEachChild(node, (child) =>
        walk(child, new Set(), new Map(), fnClosureAssigned, false),
      );
      return;
    }

    if (
      ts.isForStatement(node) ||
      ts.isForInStatement(node) ||
      ts.isForOfStatement(node) ||
      ts.isWhileStatement(node) ||
      ts.isDoStatement(node)
    ) {
      // 循环跨迭代会改变变量状态，循环体内不沿用外部早退假设
      ts.forEachChild(node, (child) =>
        walk(child, ancestorAndClauses, new Map(), closureAssigned, insideEffect),
      );
      return;
    }

    if (ts.isTryStatement(node)) {
      walk(
        node.tryBlock,
        ancestorAndClauses,
        earlyExited,
        closureAssigned,
        insideEffect,
      );
      if (node.catchClause) {
        walk(
          node.catchClause,
          ancestorAndClauses,
          new Map(),
          closureAssigned,
          insideEffect,
        );
      }
      if (node.finallyBlock) {
        walk(
          node.finallyBlock,
          ancestorAndClauses,
          new Map(),
          closureAssigned,
          insideEffect,
        );
      }
      return;
    }

    if (
      ts.isBlock(node) ||
      ts.isSourceFile(node) ||
      ts.isCaseClause(node) ||
      ts.isDefaultClause(node)
    ) {
      walkStatements(
        node.statements,
        ancestorAndClauses,
        earlyExited,
        closureAssigned,
        insideEffect,
      );
      return;
    }

    if (ts.isIfStatement(node)) {
      walk(
        node.expression,
        ancestorAndClauses,
        earlyExited,
        closureAssigned,
        insideEffect,
      );
      const currentClauses = collectAtomicAndClauses(
        node.expression,
        sourceFile,
      );
      const repeated = currentClauses.filter((c) => ancestorAndClauses.has(c));
      if (
        repeated.length > 0 &&
        isLineTouched(changedLines, startLine, startLine)
      ) {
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
      walk(
        node.thenStatement,
        nextAncestors,
        earlyExited,
        closureAssigned,
        insideEffect,
      );
      if (node.elseStatement) {
        walk(
          node.elseStatement,
          ancestorAndClauses,
          earlyExited,
          closureAssigned,
          insideEffect,
        );
      }
      return;
    }

    ts.forEachChild(node, (child) =>
      walk(
        child,
        ancestorAndClauses,
        earlyExited,
        closureAssigned,
        insideEffect,
      ),
    );
  }

  walk(sourceFile, new Set(), new Map(), new Set());
  findings.sort((a, b) => a.line - b.line);
  return findings;
}

function inspectJsxOptionalPropWiring(
  relPath,
  changedLines,
  declaredOptionalPropNames,
) {
  if (!relPath.endsWith(".tsx") || declaredOptionalPropNames.size === 0) {
    return [];
  }
  const fullPath = path.join(REPO_ROOT, relPath);
  const content = fs.readFileSync(fullPath, "utf8");
  const sourceFile = ts.createSourceFile(
    relPath,
    content,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const findings = [];
  const seenKeys = new Set();

  function getComponentLeafTagName(tagNameNode) {
    const rawText = tagNameNode.getText(sourceFile);
    const parts = rawText.split(".");
    const leaf = parts[parts.length - 1] ?? "";
    return /^[A-Z]/.test(leaf) ? rawText : null;
  }

  function visit(node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tagText = getComponentLeafTagName(node.tagName);
      if (tagText) {
        for (const attr of node.attributes.properties) {
          if (!ts.isJsxAttribute(attr)) continue;
          const propName = attr.name.getText(sourceFile);
          if (!declaredOptionalPropNames.has(propName)) continue;
          const attrLine =
            sourceFile.getLineAndCharacterOfPosition(attr.getStart(sourceFile))
              .line + 1;
          if (!isLineTouched(changedLines, attrLine, attrLine)) continue;
          const dedupKey = `${attrLine}:${tagText}:${propName}`;
          if (seenKeys.has(dedupKey)) continue;
          seenKeys.add(dedupKey);
          findings.push({
            kind: "optional-prop-wiring",
            line: attrLine,
            snippet: `<${tagText} ${propName}={...}>（新增可选 prop 调用点透传，须真实渲染调用方锁定删掉即红）`,
            subClauses: null,
            meta: {
              tagName: tagText,
              propName,
              start: attr.getStart(sourceFile),
              end: attr.getEnd(),
            },
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  findings.sort((a, b) => a.line - b.line);
  return findings;
}

function collectNamedFunctionDefaults(relPath, sourceFile, changedLines) {
  const fns = [];

  function extractObjectBindingDefaults(fnNode) {
    const defaults = [];
    for (const param of fnNode.parameters) {
      if (!ts.isObjectBindingPattern(param.name)) continue;
      for (const el of param.name.elements) {
        if (el.initializer === undefined || !ts.isIdentifier(el.name)) continue;
        const localName = el.name.text;
        let propName = localName;
        if (el.propertyName) {
          if (
            ts.isIdentifier(el.propertyName) ||
            ts.isStringLiteral(el.propertyName)
          ) {
            propName = el.propertyName.text;
          } else {
            continue;
          }
        }
        const line =
          sourceFile.getLineAndCharacterOfPosition(el.getStart(sourceFile))
            .line + 1;
        defaults.push({
          relPath,
          line,
          propName,
          localName,
          defaultText: compactSnippet(el.initializer.getText(sourceFile), 48),
          touched: isLineTouched(changedLines, line, line),
        });
      }
    }
    return defaults;
  }

  function recordFn(fnName, fnNode) {
    if (!fnName || !fnNode.body) return;
    const defaults = extractObjectBindingDefaults(fnNode);
    fns.push({ relPath, fnName, fnNode, sourceFile, changedLines, defaults });
  }

  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name && node.body) {
      recordFn(node.name.text, node);
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      (ts.isArrowFunction(node.initializer) ||
        ts.isFunctionExpression(node.initializer))
    ) {
      recordFn(node.name.text, node.initializer);
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return fns;
}

function isLocalVarReassigned(fnBody, targetName) {
  let reassigned = false;
  function hasShadowBinding(node) {
    if (ts.isParameter(node) || ts.isVariableDeclaration(node)) {
      if (ts.isIdentifier(node.name) && node.name.text === targetName) {
        return true;
      }
      if (ts.isObjectBindingPattern(node.name)) {
        return node.name.elements.some(
          (el) => ts.isIdentifier(el.name) && el.name.text === targetName,
        );
      }
    }
    return false;
  }

  function visit(node) {
    if (reassigned) return;
    if (ts.isFunctionLike(node)) {
      if (node.parameters.some((p) => hasShadowBinding(p))) {
        return;
      }
    }
    if (
      ts.isBinaryExpression(node) &&
      ASSIGNMENT_OPERATOR_KINDS.has(node.operatorToken.kind) &&
      ts.isIdentifier(node.left) &&
      node.left.text === targetName
    ) {
      reassigned = true;
      return;
    }
    if (
      (ts.isPrefixUnaryExpression(node) &&
        (node.operator === ts.SyntaxKind.PlusPlusToken ||
          node.operator === ts.SyntaxKind.MinusMinusToken) &&
        ts.isIdentifier(node.operand) &&
        node.operand.text === targetName) ||
      (ts.isPostfixUnaryExpression(node) &&
        ts.isIdentifier(node.operand) &&
        node.operand.text === targetName)
    ) {
      reassigned = true;
      return;
    }
    ts.forEachChild(node, visit);
  }

  visit(fnBody);
  return reassigned;
}

function inspectDuplicatePropDefaults(frontendEntries) {
  const defaultsByFnName = new Map();
  for (const entry of frontendEntries) {
    if (entry.defaults.length === 0) continue;
    const list = defaultsByFnName.get(entry.fnName) ?? [];
    list.push(...entry.defaults);
    defaultsByFnName.set(entry.fnName, list);
  }
  if (defaultsByFnName.size === 0) {
    return new Map();
  }

  const findingsByPath = new Map();
  const seenKeys = new Set();

  function addDupFinding(caller, outerDefault, calleeName, calleeDefault, passLine) {
    if (
      calleeDefault.relPath === outerDefault.relPath &&
      calleeDefault.line === outerDefault.line
    ) {
      return;
    }
    if (
      !outerDefault.touched &&
      !calleeDefault.touched &&
      !isLineTouched(caller.changedLines, passLine, passLine)
    ) {
      return;
    }
    const dedupeKey = `${caller.relPath}:${outerDefault.line}:${calleeName}:${calleeDefault.propName}:${calleeDefault.relPath}:${calleeDefault.line}`;
    if (seenKeys.has(dedupeKey)) return;
    seenKeys.add(dedupeKey);
    const list = findingsByPath.get(caller.relPath) ?? [];
    list.push({
      kind: "duplicate-prop-default",
      line: outerDefault.line,
      snippet: `透传参数 "${outerDefault.propName}" 在 ${caller.fnName}（= ${outerDefault.defaultText}）与被调方 ${calleeName}（${calleeDefault.relPath}:${calleeDefault.line}，= ${calleeDefault.defaultText}）重复声明默认值，请收口为单一默认值真源`,
      subClauses: null,
      meta: null,
    });
    findingsByPath.set(caller.relPath, list);
  }

  for (const caller of frontendEntries) {
    if (caller.defaults.length === 0 || !caller.fnNode.body) continue;
    const cleanOuterByLocal = new Map();
    for (const def of caller.defaults) {
      if (!isLocalVarReassigned(caller.fnNode.body, def.localName)) {
        cleanOuterByLocal.set(def.localName, def);
      }
    }
    if (cleanOuterByLocal.size === 0) continue;

    const sf = caller.sourceFile;
    function visit(node) {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const calleeName = node.expression.text;
        const calleeDefaults = defaultsByFnName.get(calleeName);
        if (calleeDefaults) {
          for (const arg of node.arguments) {
            if (!ts.isObjectLiteralExpression(arg)) continue;
            for (const prop of arg.properties) {
              let propName = null;
              let passedVar = null;
              if (ts.isShorthandPropertyAssignment(prop)) {
                propName = prop.name.text;
                passedVar = prop.name.text;
              } else if (
                ts.isPropertyAssignment(prop) &&
                ts.isIdentifier(prop.initializer) &&
                (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))
              ) {
                propName = prop.name.text;
                passedVar = prop.initializer.text;
              }
              if (!propName || !passedVar) continue;
              const outerDefault = cleanOuterByLocal.get(passedVar);
              if (!outerDefault || outerDefault.propName !== propName) continue;
              const passLine =
                sf.getLineAndCharacterOfPosition(prop.getStart(sf)).line + 1;
              for (const calleeDefault of calleeDefaults) {
                if (calleeDefault.propName === propName) {
                  addDupFinding(
                    caller,
                    outerDefault,
                    calleeName,
                    calleeDefault,
                    passLine,
                  );
                }
              }
            }
          }
        }
      } else if (
        ts.isJsxOpeningElement(node) ||
        ts.isJsxSelfClosingElement(node)
      ) {
        const calleeName = node.tagName.getText(sf);
        const calleeDefaults = defaultsByFnName.get(calleeName);
        if (calleeDefaults) {
          for (const attr of node.attributes.properties) {
            if (!ts.isJsxAttribute(attr)) continue;
            const propName = attr.name.getText(sf);
            if (
              !attr.initializer ||
              !ts.isJsxExpression(attr.initializer) ||
              !attr.initializer.expression ||
              !ts.isIdentifier(attr.initializer.expression)
            ) {
              continue;
            }
            const passedVar = attr.initializer.expression.text;
            const outerDefault = cleanOuterByLocal.get(passedVar);
            if (!outerDefault || outerDefault.propName !== propName) continue;
            const passLine =
              sf.getLineAndCharacterOfPosition(attr.getStart(sf)).line + 1;
            for (const calleeDefault of calleeDefaults) {
              if (calleeDefault.propName === propName) {
                addDupFinding(
                  caller,
                  outerDefault,
                  calleeName,
                  calleeDefault,
                  passLine,
                );
              }
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    }

    visit(caller.fnNode.body);
  }

  return findingsByPath;
}

function inspectFile(relPath, changedLines, declaredOptionalPropNames = null) {
  const fullPath = path.join(REPO_ROOT, relPath);
  const content = fs.readFileSync(fullPath, "utf8");
  const scriptKind = relPath.endsWith(".tsx")
    ? ts.ScriptKind.TSX
    : ts.ScriptKind.TS;
  return inspectTsSource(
    relPath,
    content,
    scriptKind,
    changedLines,
    0,
    declaredOptionalPropNames,
  );
}

const HTML_SCRIPT_RE = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
const HTML_SCRIPT_SRC_RE = /\bsrc\s*=/i;

function inspectHtmlFile(relPath, changedLines) {
  const fullPath = path.join(REPO_ROOT, relPath);
  const content = fs.readFileSync(fullPath, "utf8");
  const findings = [];

  for (const match of content.matchAll(HTML_SCRIPT_RE)) {
    const attrs = match[1] ?? "";
    const body = match[2] ?? "";
    if (HTML_SCRIPT_SRC_RE.test(attrs) || body.trim() === "") {
      continue;
    }
    const openTag = `<script${attrs}>`;
    const bodyStartOffset = (match.index ?? 0) + openTag.length;
    const lineOffset = content.slice(0, bodyStartOffset).split("\n").length - 1;
    findings.push(
      ...inspectTsSource(
        relPath,
        body,
        ts.ScriptKind.JS,
        changedLines,
        lineOffset,
        null,
        bodyStartOffset,
      ),
    );
  }

  findings.sort((a, b) => a.line - b.line);
  return findings;
}

function maskRustNonCode(source, commentRanges = null) {
  const out = [];
  const len = source.length;
  let i = 0;

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    // 行注释
    if (ch === "/" && next === "/") {
      const start = i;
      out.push("  ");
      i += 2;
      while (i < len && source[i] !== "\n") {
        out.push(" ");
        i += 1;
      }
      if (commentRanges) commentRanges.push([start, i]);
      continue;
    }

    // 可嵌套块注释
    if (ch === "/" && next === "*") {
      const start = i;
      let depth = 1;
      out.push("  ");
      i += 2;
      while (i < len && depth > 0) {
        if (source[i] === "/" && source[i + 1] === "*") {
          depth += 1;
          out.push("  ");
          i += 2;
        } else if (source[i] === "*" && source[i + 1] === "/") {
          depth -= 1;
          out.push("  ");
          i += 2;
        } else {
          out.push(source[i] === "\n" ? "\n" : " ");
          i += 1;
        }
      }
      if (commentRanges) commentRanges.push([start, i]);
      continue;
    }

    // 原始字符串 r#"..."# / br#"..."# / cr#"..."#
    const prev = i > 0 ? source[i - 1] : "";
    const isRawStart =
      (ch === "r" || ((ch === "b" || ch === "c") && next === "r")) &&
      !/[A-Za-z0-9_]/.test(prev);
    if (isRawStart) {
      let j = ch === "r" ? i + 1 : i + 2;
      let hashes = 0;
      while (j < len && source[j] === "#") {
        hashes += 1;
        j += 1;
      }
      if (j < len && source[j] === '"') {
        const startChar = ch;
        let closed = false;
        out.push(startChar);
        i += 1;
        while (i <= j) {
          out.push(" ");
          i += 1;
        }
        while (i < len) {
          if (source[i] === '"') {
            let matchHashes = 0;
            while (
              matchHashes < hashes &&
              source[i + 1 + matchHashes] === "#"
            ) {
              matchHashes += 1;
            }
            if (matchHashes === hashes) {
              for (let k = 0; k < hashes; k += 1) out.push(" ");
              out.push('"');
              i += 1 + hashes;
              closed = true;
              break;
            }
          }
          out.push(source[i] === "\n" ? "\n" : " ");
          i += 1;
        }
        if (!closed) {
          // 保持原有长度（已按字符 push）
        }
        continue;
      }
    }

    // 普通/字节字符串
    if (
      ch === '"' ||
      ((ch === "b" || ch === "c") && next === '"' && !/[A-Za-z0-9_]/.test(prev))
    ) {
      if (ch !== '"') {
        out.push(ch, '"');
        i += 2;
      } else {
        out.push('"');
        i += 1;
      }
      while (i < len) {
        if (source[i] === "\\" && i + 1 < len) {
          out.push(" ", source[i + 1] === "\n" ? "\n" : " ");
          i += 2;
          continue;
        }
        const cur = source[i];
        out.push(cur === "\n" ? "\n" : cur === '"' ? '"' : " ");
        i += 1;
        if (cur === '"') break;
      }
      continue;
    }

    // 字符字面量（跳过生命周期 'a / 'static）
    if (ch === "'") {
      if (next === "\\") {
        let j = i + 2;
        while (
          j < len &&
          j <= i + 10 &&
          source[j] !== "'" &&
          source[j] !== "\n"
        ) {
          j += 1;
        }
        if (j < len && source[j] === "'") {
          out.push("'");
          for (let k = i + 1; k < j; k += 1) out.push(" ");
          out.push("'");
          i = j + 1;
          continue;
        }
      } else if (
        next !== undefined &&
        next !== "'" &&
        next !== "\n" &&
        source[i + 2] === "'"
      ) {
        out.push("' '");
        i += 3;
        continue;
      }
    }

    out.push(ch);
    i += 1;
  }

  return out.join("");
}

function buildLineOffsets(text) {
  const offsets = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\n") offsets.push(i + 1);
  }
  return offsets;
}

function lineAtOffset(offsets, offset) {
  let lo = 0;
  let hi = offsets.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (offsets[mid] <= offset) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return hi + 1;
}

function findRustCfgTestLines(masked) {
  const maskedLines = masked.split("\n");
  const testLines = new Set();
  const cfgTestRe = /^\s*#\s*\[\s*cfg\s*\(.*\btest\b.*\)\s*\]/;

  for (let i = 0; i < maskedLines.length; i += 1) {
    if (!cfgTestRe.test(maskedLines[i])) continue;
    testLines.add(i + 1);
    let depth = 0;
    let enteredBlock = false;
    for (let j = i + 1; j < maskedLines.length; j += 1) {
      const lineText = maskedLines[j];
      testLines.add(j + 1);
      for (const ch of lineText) {
        if (ch === "{") {
          depth += 1;
          enteredBlock = true;
        } else if (ch === "}" && enteredBlock) {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      if (!enteredBlock && lineText.includes(";") && !/^\s*#/.test(lineText)) {
        break;
      }
      if (enteredBlock && depth === 0) {
        i = j;
        break;
      }
    }
  }
  return testLines;
}

const RUST_PREFIX_KEYWORDS = new Set([
  "return",
  "yield",
  "break",
  "else",
  "in",
  "match",
  "move",
  "async",
]);

function isRustBinaryLogicalOp(masked, opPos) {
  let p = opPos - 1;
  while (p >= 0 && /\s/.test(masked[p])) p -= 1;
  if (p < 0) return false;
  const ch = masked[p];
  if (!/[A-Za-z0-9_)\]?"']/.test(ch)) return false;
  if (/[A-Za-z0-9_]/.test(ch)) {
    let start = p;
    while (start > 0 && /[A-Za-z0-9_]/.test(masked[start - 1])) start -= 1;
    if (RUST_PREFIX_KEYWORDS.has(masked.slice(start, p + 1))) return false;
  }
  return true;
}

function splitTopLevelRustAndClauses(expr) {
  const clauses = [];
  let parens = 0;
  let brackets = 0;
  let braces = 0;
  let start = 0;
  for (let i = 0; i < expr.length - 1; i += 1) {
    const ch = expr[i];
    if (ch === "(") parens += 1;
    else if (ch === ")" && parens > 0) parens -= 1;
    else if (ch === "[") brackets += 1;
    else if (ch === "]" && brackets > 0) brackets -= 1;
    else if (ch === "{") braces += 1;
    else if (ch === "}" && braces > 0) braces -= 1;
    else if (
      parens === 0 &&
      brackets === 0 &&
      braces === 0 &&
      ch === "&" &&
      expr[i + 1] === "&" &&
      isRustBinaryLogicalOp(expr, i)
    ) {
      const piece = expr.slice(start, i).replace(/\s+/g, " ").trim();
      if (piece) clauses.push(piece);
      start = i + 2;
      i += 1;
    }
  }
  const tail = expr.slice(start).replace(/\s+/g, " ").trim();
  if (tail) clauses.push(tail);
  return clauses;
}

const RUST_EXPR_BOUNDARY_KEYWORDS = new Set([
  "if",
  "while",
  "return",
  "yield",
  "break",
  "match",
  "else",
  "in",
]);

function findMatchingOpenBrace(masked, closeIdx) {
  let brace = 1;
  for (let i = closeIdx - 1; i >= 0; i -= 1) {
    const ch = masked[i];
    if (ch === "}") brace += 1;
    else if (ch === "{") {
      brace -= 1;
      if (brace === 0) return i;
    }
  }
  return -1;
}

function isStatementOnlyBlockBeforeExpr(masked, openIdx, closeIdx) {
  const innerTrimmed = masked.slice(openIdx + 1, closeIdx).trimEnd();
  if (innerTrimmed.endsWith(";")) return true;

  let paren = 0;
  let bracket = 0;
  let brace = 0;
  let stmtStart = 0;
  for (let i = openIdx - 1; i >= 0; i -= 1) {
    const ch = masked[i];
    if (ch === ")") paren += 1;
    else if (ch === "]") bracket += 1;
    else if (ch === "}") brace += 1;
    else if (ch === "(") {
      if (paren > 0) paren -= 1;
      else {
        stmtStart = i + 1;
        break;
      }
    } else if (ch === "[") {
      if (bracket > 0) bracket -= 1;
      else {
        stmtStart = i + 1;
        break;
      }
    } else if (ch === "{") {
      if (brace > 0) brace -= 1;
      else {
        stmtStart = i + 1;
        break;
      }
    } else if (paren === 0 && bracket === 0 && brace === 0) {
      if (ch === ";" || (ch === ">" && masked[i - 1] === "=")) {
        stmtStart = i + 1;
        break;
      }
    }
  }

  let header = masked.slice(stmtStart, openIdx).trimStart();
  const closureHead = header.match(/^\|(?!\|)[^|]*\|\s*/);
  if (closureHead) {
    header = header.slice(closureHead[0].length).trimStart();
  }
  return /^(?:if|while|for)\b/.test(header);
}

function findRustLogicalExprStart(masked, opPos) {
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  let exprStart = 0;
  let terminatedByBlockHeader = false;

  for (let i = opPos - 1; i >= 0; i -= 1) {
    const ch = masked[i];
    if (ch === ")") {
      paren += 1;
      continue;
    }
    if (ch === "]") {
      bracket += 1;
      continue;
    }
    if (ch === "}") {
      if (paren === 0 && bracket === 0 && brace === 0) {
        const openIdx = findMatchingOpenBrace(masked, i);
        if (
          openIdx !== -1 &&
          isStatementOnlyBlockBeforeExpr(masked, openIdx, i)
        ) {
          exprStart = i + 1;
          break;
        }
      }
      brace += 1;
      continue;
    }
    if (ch === "(") {
      if (paren > 0) {
        paren -= 1;
        continue;
      }
      exprStart = i + 1;
      break;
    }
    if (ch === "[") {
      if (bracket > 0) {
        bracket -= 1;
        continue;
      }
      exprStart = i + 1;
      break;
    }
    if (ch === "{") {
      if (brace > 0) {
        brace -= 1;
        continue;
      }
      exprStart = i + 1;
      break;
    }

    if (paren !== 0 || bracket !== 0 || brace !== 0) continue;

    if (ch === ";" || ch === ",") {
      exprStart = i + 1;
      break;
    }
    if (ch === ">" && masked[i - 1] === "=") {
      exprStart = i + 1;
      break;
    }
    if (ch === "=") {
      const prev = masked[i - 1] ?? "";
      const next = masked[i + 1] ?? "";
      if (
        prev !== "=" &&
        prev !== "!" &&
        prev !== "<" &&
        prev !== ">" &&
        next !== "=" &&
        next !== ">"
      ) {
        exprStart = i + 1;
        break;
      }
    }
    if (ch === ":" && masked[i - 1] !== ":" && masked[i + 1] !== ":") {
      exprStart = i + 1;
      break;
    }
    if (/[A-Za-z_]/.test(ch) && !/[A-Za-z0-9_]/.test(masked[i + 1] ?? "")) {
      let wordStart = i;
      while (wordStart > 0 && /[A-Za-z0-9_]/.test(masked[wordStart - 1])) {
        wordStart -= 1;
      }
      const word = masked.slice(wordStart, i + 1);
      const beforeWord = masked[wordStart - 1] ?? " ";
      if (
        RUST_EXPR_BOUNDARY_KEYWORDS.has(word) &&
        !/[A-Za-z0-9_.:]/.test(beforeWord)
      ) {
        exprStart = i + 1;
        terminatedByBlockHeader = word === "if" || word === "while";
        break;
      }
      i = wordStart;
    }
  }

  return { exprStart, terminatedByBlockHeader };
}

function findRustLogicalExprEnd(masked, opPos, terminatedByBlockHeader) {
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  let exprEnd = masked.length;

  for (let i = opPos + 2; i < masked.length; i += 1) {
    const ch = masked[i];
    if (ch === "(") {
      paren += 1;
      continue;
    }
    if (ch === "[") {
      bracket += 1;
      continue;
    }
    if (ch === "{") {
      if (
        paren === 0 &&
        bracket === 0 &&
        brace === 0 &&
        terminatedByBlockHeader
      ) {
        exprEnd = i;
        break;
      }
      brace += 1;
      continue;
    }
    if (ch === ")") {
      if (paren > 0) {
        paren -= 1;
        continue;
      }
      exprEnd = i;
      break;
    }
    if (ch === "]") {
      if (bracket > 0) {
        bracket -= 1;
        continue;
      }
      exprEnd = i;
      break;
    }
    if (ch === "}") {
      if (brace > 0) {
        brace -= 1;
        continue;
      }
      exprEnd = i;
      break;
    }

    if (paren !== 0 || bracket !== 0 || brace !== 0) continue;

    if (ch === ";" || ch === ",") {
      exprEnd = i;
      break;
    }
    if (ch === "=" && masked[i + 1] === ">") {
      exprEnd = i;
      break;
    }
  }

  return exprEnd;
}

function splitTopLevelRustSegments(masked, operatorPair) {
  const segments = [];
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  let start = 0;
  for (let i = 0; i < masked.length - 1; i += 1) {
    const ch = masked[i];
    if (ch === "(") paren += 1;
    else if (ch === ")" && paren > 0) paren -= 1;
    else if (ch === "[") bracket += 1;
    else if (ch === "]" && bracket > 0) bracket -= 1;
    else if (ch === "{") brace += 1;
    else if (ch === "}" && brace > 0) brace -= 1;
    else if (
      paren === 0 &&
      bracket === 0 &&
      brace === 0 &&
      ch === operatorPair[0] &&
      masked[i + 1] === operatorPair[1] &&
      isRustBinaryLogicalOp(masked, i)
    ) {
      segments.push({ start, end: i });
      start = i + 2;
      i += 1;
    }
  }
  segments.push({ start, end: masked.length });
  return segments;
}

function trimSliceRange(text, start, end) {
  let s = start;
  let e = end;
  while (s < e && /\s/.test(text[s])) s += 1;
  while (e > s && /\s/.test(text[e - 1])) e -= 1;
  return { start: s, end: e };
}

function inspectRustVacuousOrRedundancy(
  rawExpr,
  maskedExpr,
  exprOffset,
  lineOffsets,
  changedLines,
  addFinding,
) {
  const orSegments = splitTopLevelRustSegments(maskedExpr, "||").map((seg) =>
    trimSliceRange(maskedExpr, seg.start, seg.end),
  );
  if (orSegments.length >= 2) {
    const texts = orSegments.map((seg) =>
      rawExpr.slice(seg.start, seg.end).replace(/\s+/g, " ").trim(),
    );
    for (let idx = 0; idx < orSegments.length; idx += 1) {
      const m = texts[idx].match(/^([A-Za-z_][A-Za-z0-9_.]*)\.is_empty\(\)$/);
      if (!m) continue;
      const recv = m[1];
      const hasVacuousAll = texts.some((other, otherIdx) => {
        if (otherIdx === idx) return false;
        const allMatch = other.match(
          /^([A-Za-z_][A-Za-z0-9_.]*)(?:\.(?:chars|iter|bytes|into_iter|lines|split_whitespace)\(\))?\.all\(/,
        );
        return allMatch !== null && allMatch[1] === recv;
      });
      if (hasVacuousAll) {
        const line = lineAtOffset(
          lineOffsets,
          exprOffset + orSegments[idx].start,
        );
        if (isLineTouched(changedLines, line, line)) {
          addFinding(
            "stacked-gate",
            line,
            `空真冗余条件 "${recv}.is_empty()" 已被 "${recv}...all(...)" 包含`,
          );
        }
        continue;
      }
      const normalizeRustPathArg = (raw) =>
        raw
          .trim()
          .replace(/^&+/, "")
          .trim()
          .replace(/\.as_str\(\)$/, "");
      const pathGuard = texts.find((other, otherIdx) => {
        if (otherIdx === idx) return false;
        const pathMatch = other.match(
          /^!\s*(?:std::path::)?Path::new\(\s*(.+?)\s*\)\.(is_dir|exists|is_file)\(\)$/,
        );
        return pathMatch !== null && normalizeRustPathArg(pathMatch[1]) === recv;
      });
      if (pathGuard) {
        const line = lineAtOffset(
          lineOffsets,
          exprOffset + orSegments[idx].start,
        );
        if (isLineTouched(changedLines, line, line)) {
          addFinding(
            "stacked-gate",
            line,
            `等价冗余条件 "${recv}.is_empty()" 已被 "${pathGuard}" 包含（空路径恒返回 false）`,
          );
        }
      }
    }
  }

  for (const orSeg of orSegments) {
    const subMasked = maskedExpr.slice(orSeg.start, orSeg.end);
    const subRaw = rawExpr.slice(orSeg.start, orSeg.end);
    const andSegments = splitTopLevelRustSegments(subMasked, "&&").map((seg) =>
      trimSliceRange(subMasked, seg.start, seg.end),
    );
    for (const andSeg of andSegments) {
      const len = andSeg.end - andSeg.start;
      if (
        len >= 2 &&
        subMasked[andSeg.start] === "(" &&
        subMasked[andSeg.end - 1] === ")"
      ) {
        const innerMasked = subMasked.slice(andSeg.start + 1, andSeg.end - 1);
        const innerRaw = subRaw.slice(andSeg.start + 1, andSeg.end - 1);
        inspectRustVacuousOrRedundancy(
          innerRaw,
          innerMasked,
          exprOffset + orSeg.start + andSeg.start + 1,
          lineOffsets,
          changedLines,
          addFinding,
        );
      }
    }
  }
}

function splitRustLogicalSubClauses(rawExpr, maskedExpr) {
  const clauses = [];
  let parens = 0;
  let brackets = 0;
  let braces = 0;
  let segStart = 0;
  for (let i = 0; i < maskedExpr.length - 1; i += 1) {
    const ch = maskedExpr[i];
    if (ch === "(") parens += 1;
    else if (ch === ")" && parens > 0) parens -= 1;
    else if (ch === "[") brackets += 1;
    else if (ch === "]" && brackets > 0) brackets -= 1;
    else if (ch === "{") braces += 1;
    else if (ch === "}" && braces > 0) braces -= 1;
    else if (
      parens === 0 &&
      brackets === 0 &&
      braces === 0 &&
      ((ch === "&" && maskedExpr[i + 1] === "&") ||
        (ch === "|" && maskedExpr[i + 1] === "|")) &&
      isRustBinaryLogicalOp(maskedExpr, i)
    ) {
      const piece = compactSnippet(rawExpr.slice(segStart, i), 64);
      if (piece) clauses.push(piece);
      segStart = i + 2;
      i += 1;
    }
  }
  const tail = compactSnippet(rawExpr.slice(segStart), 64);
  if (tail) clauses.push(tail);
  return clauses.length >= 2 ? clauses : null;
}

function maskRustLockPoisoningRecovery(masked) {
  const lockCallRe =
    /\.(?:lock|read|write)\s*\(\s*\)\s*(\.unwrap_or_else\s*\()/gs;
  const poisoningInnerRe =
    /^\s*(?:\|[^|]+\|\s*\{?\s*[A-Za-z_][A-Za-z0-9_]*\.into_inner\s*\(\s*\)\s*;?\s*\}?\s*,?|(?:[A-Za-z_][A-Za-z0-9_]*::)*PoisonError::into_inner\s*,?)\s*$/s;
  const chars = masked.split("");
  for (const match of masked.matchAll(lockCallRe)) {
    const wholeOffset = match.index ?? 0;
    const prefixLen = match[0].length - match[1].length;
    const unwrapStart = wholeOffset + prefixLen;
    const openParenIdx = wholeOffset + match[0].length - 1;
    let depth = 1;
    let cursor = openParenIdx + 1;
    while (cursor < masked.length && depth > 0) {
      if (masked[cursor] === "(") depth += 1;
      else if (masked[cursor] === ")") depth -= 1;
      cursor += 1;
    }
    if (depth !== 0) continue;
    const closeParenIdx = cursor - 1;
    const inner = masked.slice(openParenIdx + 1, closeParenIdx);
    if (!poisoningInnerRe.test(inner)) continue;
    for (let idx = unwrapStart; idx <= closeParenIdx; idx += 1) {
      if (chars[idx] !== "\n") chars[idx] = " ";
    }
  }
  return chars.join("");
}

function findRustBalancedParenEnd(text, openParenIdx) {
  if (text[openParenIdx] !== "(") return -1;
  let depth = 1;
  let cursor = openParenIdx + 1;
  while (cursor < text.length && depth > 0) {
    if (text[cursor] === "(") depth += 1;
    else if (text[cursor] === ")") depth -= 1;
    cursor += 1;
  }
  return depth === 0 ? cursor - 1 : -1;
}

function maskRustSpanPreservingNewlines(chars, start, end) {
  for (let idx = start; idx <= end; idx += 1) {
    if (chars[idx] !== "\n") chars[idx] = " ";
  }
}

function maskRustUnreachableStdFallbacks(masked) {
  const chars = masked.split("");

  // 1. duration_since([std::time::]UNIX_EPOCH)[.ok()|.map(...)]*.unwrap_or[_default|_else](...)
  const durationRe =
    /duration_since\s*\(\s*(?:std::time::)?UNIX_EPOCH\s*\)/gs;
  for (const match of masked.matchAll(durationRe)) {
    let cursor = (match.index ?? 0) + match[0].length;
    while (cursor < masked.length) {
      const rest = masked.slice(cursor);
      const chainMatch = rest.match(/^\s*\.\s*(?:ok|map)\s*\(/s);
      if (!chainMatch) break;
      const openIdx = cursor + chainMatch[0].length - 1;
      const closeIdx = findRustBalancedParenEnd(masked, openIdx);
      if (closeIdx === -1) {
        cursor = -1;
        break;
      }
      cursor = closeIdx + 1;
    }
    if (cursor < 0) continue;
    const unwrapMatch = masked
      .slice(cursor)
      .match(/^\s*(\.unwrap_or(?:_default|_else)?\s*\()/s);
    if (!unwrapMatch) continue;
    const unwrapStart = cursor + unwrapMatch[0].length - unwrapMatch[1].length;
    const openIdx = cursor + unwrapMatch[0].length - 1;
    const closeIdx = findRustBalancedParenEnd(masked, openIdx);
    if (closeIdx === -1) continue;
    maskRustSpanPreservingNewlines(chars, unwrapStart, closeIdx);
  }

  // 2. <int>::try_from(...).unwrap_or(...)
  const intTryFromRe =
    /\b(?:i8|i16|i32|i64|i128|isize|u8|u16|u32|u64|u128|usize)::try_from\s*\(/gs;
  for (const match of masked.matchAll(intTryFromRe)) {
    const openIdx = (match.index ?? 0) + match[0].length - 1;
    const tryCloseIdx = findRustBalancedParenEnd(masked, openIdx);
    if (tryCloseIdx === -1) continue;
    const afterTry = tryCloseIdx + 1;
    const unwrapMatch = masked.slice(afterTry).match(/^\s*(\.unwrap_or\s*\()/s);
    if (!unwrapMatch) continue;
    const unwrapStart =
      afterTry + unwrapMatch[0].length - unwrapMatch[1].length;
    const unwrapOpenIdx = afterTry + unwrapMatch[0].length - 1;
    const unwrapCloseIdx = findRustBalancedParenEnd(masked, unwrapOpenIdx);
    if (unwrapCloseIdx === -1) continue;
    maskRustSpanPreservingNewlines(chars, unwrapStart, unwrapCloseIdx);
  }

  return chars.join("");
}

function isInsideRustMacroCall(masked, pos) {
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  const floor = Math.max(0, pos - 4096);
  for (let i = pos - 1; i >= floor; i -= 1) {
    const ch = masked[i];
    if (ch === ")") paren += 1;
    else if (ch === "]") bracket += 1;
    else if (ch === "}") brace += 1;
    else if (ch === "(" || ch === "[" || ch === "{") {
      if (ch === "(" && paren > 0) {
        paren -= 1;
        continue;
      }
      if (ch === "[" && bracket > 0) {
        bracket -= 1;
        continue;
      }
      if (ch === "{" && brace > 0) {
        brace -= 1;
        continue;
      }
      let j = i - 1;
      while (j >= 0 && /\s/.test(masked[j])) j -= 1;
      if (j >= 1 && masked[j] === "!" && /[A-Za-z0-9_]/.test(masked[j - 1])) {
        return true;
      }
    }
  }
  return false;
}

function hasBalancedRustDelimiters(maskedExpr) {
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  for (let i = 0; i < maskedExpr.length; i += 1) {
    const ch = maskedExpr[i];
    if (ch === "(") paren += 1;
    else if (ch === ")") {
      paren -= 1;
      if (paren < 0) return false;
    } else if (ch === "[") bracket += 1;
    else if (ch === "]") {
      bracket -= 1;
      if (bracket < 0) return false;
    } else if (ch === "{") brace += 1;
    else if (ch === "}") {
      brace -= 1;
      if (brace < 0) return false;
    }
  }
  return paren === 0 && bracket === 0 && brace === 0;
}

function isInRustLetChainHeader(masked, exprStart) {
  let i = exprStart - 1;
  while (i >= 0 && /\s/.test(masked[i])) i -= 1;
  if (i < 0 || masked[i] !== "=") return false;
  let j = i - 1;
  while (j >= 0 && masked[j] !== ";" && masked[j] !== "{" && masked[j] !== "}") {
    j -= 1;
  }
  const stmtPrefix = masked.slice(j + 1, i);
  return /^\s*(?:if|while)\s+let\b/.test(stmtPrefix);
}

function buildRustCompoundGateMutations(
  relPath,
  startLine,
  rawSource,
  masked,
  commentRanges,
  exprStart,
  exprEnd,
) {
  if (isInsideRustMacroCall(masked, exprStart)) return null;
  if (isInRustLetChainHeader(masked, exprStart)) return null;
  const maskedExpr = masked.slice(exprStart, exprEnd);
  const orSegs = splitTopLevelRustSegments(maskedExpr, "||");
  const andSegs = splitTopLevelRustSegments(maskedExpr, "&&");
  let operator = null;
  let rawSegs = null;
  if (orSegs.length >= 2) {
    operator = "||";
    rawSegs = orSegs;
  } else if (andSegs.length >= 2) {
    operator = "&&";
    rawSegs = andSegs;
  } else {
    return null;
  }
  const replacement = operator === "&&" ? "true" : "false";
  const mutations = [];
  for (let idx = 0; idx < rawSegs.length; idx += 1) {
    const trimmed = trimSliceRange(
      maskedExpr,
      rawSegs[idx].start,
      rawSegs[idx].end,
    );
    const absStart = exprStart + trimmed.start;
    const absEnd = exprStart + trimmed.end;
    if (absStart >= absEnd) return null;
    if (/\s/.test(masked[absStart]) || /\s/.test(masked[absEnd - 1])) {
      return null;
    }
    if (commentRanges.some(([cs, ce]) => cs < absEnd && ce > absStart)) {
      return null;
    }
    const clauseMasked = masked.slice(absStart, absEnd);
    const clauseRaw = rawSource.slice(absStart, absEnd);
    if (!hasBalancedRustDelimiters(clauseMasked)) return null;
    if (/\blet\s+/.test(clauseMasked)) return null;
    if (/^\|(?!\|)/.test(clauseMasked)) return null;
    if (/^\s*(?:&&|\|\|)|(?:&&|\|\|)\s*$/.test(clauseMasked)) return null;
    const clauseText = compactSnippet(clauseRaw, 64);
    const label = `compound-gate [${idx + 1}/${rawSegs.length}] (${operator}) "${clauseText}" -> ${replacement}`;
    mutations.push({
      id: `${relPath}:${startLine}:compound-gate:${label}`,
      label,
      start: absStart,
      end: absEnd,
      replacement,
    });
  }
  return mutations.length >= 2 ? mutations : null;
}

function buildRustFallbackMutations(
  relPath,
  line,
  rawSource,
  fallbackMasked,
  lineOffsets,
) {
  const lineStart = lineOffsets[line - 1];
  const lineEnd =
    line < lineOffsets.length ? lineOffsets[line] : fallbackMasked.length;
  const searchEnd = Math.min(fallbackMasked.length, lineEnd + 128);
  const slice = fallbackMasked.slice(lineStart, searchEnd);
  const boolUnwrapRe = /\.unwrap_or\s*\(\s*(false|true)\s*\)/g;
  const matches = [];
  for (const m of slice.matchAll(boolUnwrapRe)) {
    const relIdx = m.index ?? 0;
    if (relIdx >= lineEnd - lineStart) break;
    const argText = m[1];
    const absMatchStart = lineStart + relIdx;
    const argStart = absMatchStart + m[0].lastIndexOf(argText);
    const argEnd = argStart + argText.length;
    if (rawSource.slice(argStart, argEnd) !== argText) continue;
    matches.push({ argText, argStart, argEnd });
  }
  if (matches.length === 0) return null;
  return matches.map((entry, idx) => {
    const replacement = entry.argText === "false" ? "true" : "false";
    const prefix =
      matches.length > 1 ? `[${idx + 1}/${matches.length}] ` : "";
    const label = `fallback-chain ${prefix}".unwrap_or(${entry.argText})" -> ".unwrap_or(${replacement})"`;
    return {
      id: `${relPath}:${line}:fallback-chain:${label}`,
      label,
      start: entry.argStart,
      end: entry.argEnd,
      replacement,
    };
  });
}

function inspectRustFile(relPath, changedLines) {
  const fullPath = path.join(REPO_ROOT, relPath);
  const rawSource = fs.readFileSync(fullPath, "utf8");
  const commentRanges = [];
  const masked = maskRustNonCode(rawSource, commentRanges);
  const rawLines = rawSource.split("\n");
  const maskedLines = masked.split("\n");
  const lineOffsets = buildLineOffsets(masked);
  const cfgTestLines = findRustCfgTestLines(masked);

  const findings = [];
  const seenKeys = new Set();
  function addFinding(kind, line, snippet, subClauses = null, mutations = null) {
    if (cfgTestLines.has(line)) return;
    const key = `${kind}:${line}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    const finding = { kind, line, snippet, subClauses, meta: null };
    if (Array.isArray(mutations) && mutations.length > 0) {
      finding.mutations = mutations;
    }
    findings.push(finding);
  }

  // 1. 回退链与表达式级二元 && / || 门控扫描
  const fallbackRe =
    /\.(?:unwrap_or|unwrap_or_else|or_else|unwrap_or_default)\s*\(/;
  const fallbackMasked = maskRustUnreachableStdFallbacks(
    maskRustLockPoisoningRecovery(masked),
  );
  const fallbackMaskedLines = fallbackMasked.split("\n");
  for (let ln = 1; ln <= maskedLines.length; ln += 1) {
    if (cfgTestLines.has(ln) || !isLineTouched(changedLines, ln, ln)) continue;
    if (fallbackRe.test(fallbackMaskedLines[ln - 1])) {
      const mutations = buildRustFallbackMutations(
        relPath,
        ln,
        rawSource,
        fallbackMasked,
        lineOffsets,
      );
      addFinding(
        "fallback-chain",
        ln,
        compactSnippet(rawLines[ln - 1]),
        null,
        mutations,
      );
    }
  }

  // 跨多行 Rust 二元 && / || 复合门控与空真冗余检查
  const opPositions = [];
  for (let idx = 0; idx < masked.length - 1; idx += 1) {
    const ch = masked[idx];
    if (
      (ch === "&" && masked[idx + 1] === "&") ||
      (ch === "|" && masked[idx + 1] === "|")
    ) {
      if (isRustBinaryLogicalOp(masked, idx)) {
        opPositions.push(idx);
      }
      idx += 1;
    }
  }
  const visitedOpOffsets = new Set();
  for (const opPos of opPositions) {
    if (visitedOpOffsets.has(opPos)) continue;
    const { exprStart: rawStart, terminatedByBlockHeader } =
      findRustLogicalExprStart(masked, opPos);
    const rawEnd = findRustLogicalExprEnd(
      masked,
      opPos,
      terminatedByBlockHeader,
    );
    let { start: exprStart, end: exprEnd } = trimSliceRange(
      masked,
      rawStart,
      rawEnd,
    );
    const closureHead = masked
      .slice(exprStart, exprEnd)
      .match(/^\|(?!\|)[^|]*\|\s*/);
    if (closureHead) {
      exprStart += closureHead[0].length;
      ({ start: exprStart, end: exprEnd } = trimSliceRange(
        masked,
        exprStart,
        exprEnd,
      ));
    }
    if (exprStart >= exprEnd) continue;
    for (const pos of opPositions) {
      if (pos >= exprStart && pos < exprEnd) {
        visitedOpOffsets.add(pos);
      }
    }
    const startLine = lineAtOffset(lineOffsets, exprStart);
    const endLine = lineAtOffset(lineOffsets, exprEnd - 1);
    if (
      cfgTestLines.has(startLine) ||
      !isLineTouched(changedLines, startLine, endLine)
    ) {
      continue;
    }
    const rawExpr = rawSource.slice(exprStart, exprEnd);
    const maskedExpr = masked.slice(exprStart, exprEnd);
    const subClauses = splitRustLogicalSubClauses(rawExpr, maskedExpr);
    if (subClauses) {
      const mutations = buildRustCompoundGateMutations(
        relPath,
        startLine,
        rawSource,
        masked,
        commentRanges,
        exprStart,
        exprEnd,
      );
      addFinding(
        "compound-gate",
        startLine,
        compactSnippet(rawExpr),
        subClauses,
        mutations,
      );
    }
    inspectRustVacuousOrRedundancy(
      rawExpr,
      maskedExpr,
      exprStart,
      lineOffsets,
      changedLines,
      addFinding,
    );
  }

  // 2. 同函数作用域内的嵌套重复 if 子条件（stacked-gate）
  let depth = 0;
  const scopeStack = [{ depth: 0, ifAncestors: [] }];
  const ifRe = /\b(?:else\s+)?if\b(?!\s+let\b)/g;

  for (let idx = 0; idx < masked.length; idx += 1) {
    const ch = masked[idx];
    if (ch === "{") {
      depth += 1;
      continue;
    }
    if (ch === "}") {
      depth = Math.max(0, depth - 1);
      while (
        scopeStack.length > 1 &&
        scopeStack[scopeStack.length - 1].depth > depth
      ) {
        scopeStack.pop();
      }
      const cur = scopeStack[scopeStack.length - 1];
      while (
        cur.ifAncestors.length > 0 &&
        cur.ifAncestors[cur.ifAncestors.length - 1].endDepth > depth
      ) {
        cur.ifAncestors.pop();
      }
      continue;
    }

    if (masked.startsWith("fn", idx)) {
      const prev = idx > 0 ? masked[idx - 1] : " ";
      const next = masked[idx + 2] ?? " ";
      if (!/[A-Za-z0-9_]/.test(prev) && !/[A-Za-z0-9_]/.test(next)) {
        const braceIdx = masked.indexOf("{", idx + 2);
        const semiIdx = masked.indexOf(";", idx + 2);
        if (braceIdx !== -1 && (semiIdx === -1 || braceIdx < semiIdx)) {
          scopeStack.push({ depth: depth + 1, ifAncestors: [] });
        }
      }
    }

    if (ch === "i" && masked.startsWith("if", idx)) {
      ifRe.lastIndex = idx;
      const m = ifRe.exec(masked);
      if (m && m.index === idx) {
        const prev = idx > 0 ? masked[idx - 1] : " ";
        if (!/[A-Za-z0-9_]/.test(prev)) {
          const condStart = idx + m[0].length;
          let paren = 0;
          let bracket = 0;
          let condEnd = -1;
          for (let j = condStart; j < masked.length; j += 1) {
            const c = masked[j];
            if (c === "(") paren += 1;
            else if (c === ")" && paren > 0) paren -= 1;
            else if (c === "[") bracket += 1;
            else if (c === "]" && bracket > 0) bracket -= 1;
            else if (c === "{" && paren === 0 && bracket === 0) {
              condEnd = j;
              break;
            } else if (c === ";" && paren === 0 && bracket === 0) {
              break;
            }
          }
          if (condEnd !== -1) {
            const condText = masked.slice(condStart, condEnd);
            const clauses = splitTopLevelRustAndClauses(condText);
            const startLine = lineAtOffset(lineOffsets, idx);
            const curScope = scopeStack[scopeStack.length - 1];
            const ancestorSet = new Set();
            for (const item of curScope.ifAncestors) {
              for (const clause of item.clauses) ancestorSet.add(clause);
            }
            const repeated = clauses.filter((clause) =>
              ancestorSet.has(clause),
            );
            if (
              repeated.length > 0 &&
              isLineTouched(changedLines, startLine, startLine)
            ) {
              addFinding(
                "stacked-gate",
                startLine,
                `重复外层条件 "${compactSnippet(repeated[0], 48)}"`,
              );
            }
            curScope.ifAncestors.push({
              endDepth: depth + 1,
              clauses,
            });
          }
        }
      }
    }
  }

  findings.sort((a, b) => a.line - b.line);
  return findings;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const targets = resolveTargets(opts);
  if (targets.size === 0) {
    if (opts.json) {
      console.log(
        JSON.stringify(
          {
            totalFindings: 0,
            stackedCount: 0,
            duplicateDefaultCount: 0,
            files: [],
          },
          null,
          2,
        ),
      );
    }
    process.exit(0);
  }

  let totalFindings = 0;
  let stackedCount = 0;
  let duplicateDefaultCount = 0;
  const grouped = [];
  const groupedByPath = new Map();
  const diffOptionalPropNames = new Set();
  const frontendFnEntries = [];

  for (const [relPath, target] of [...targets.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    if (target.kind === "frontend") {
      const fullPath = path.join(REPO_ROOT, relPath);
      const content = fs.readFileSync(fullPath, "utf8");
      const scriptKind = relPath.endsWith(".tsx")
        ? ts.ScriptKind.TSX
        : ts.ScriptKind.TS;
      const sf = ts.createSourceFile(
        relPath,
        content,
        ts.ScriptTarget.Latest,
        true,
        scriptKind,
      );
      frontendFnEntries.push(
        ...collectNamedFunctionDefaults(relPath, sf, target.changedLines),
      );
    }
    const findings =
      target.kind === "rust"
        ? inspectRustFile(relPath, target.changedLines)
        : target.kind === "frontend-html"
          ? inspectHtmlFile(relPath, target.changedLines)
          : inspectFile(relPath, target.changedLines, diffOptionalPropNames);
    if (findings.length === 0) continue;
    totalFindings += findings.length;
    stackedCount += findings.filter((f) => f.kind === "stacked-gate").length;
    const entry = { relPath, findings };
    grouped.push(entry);
    groupedByPath.set(relPath, entry);
  }

  if (frontendFnEntries.length > 0) {
    const dupFindingsByPath = inspectDuplicatePropDefaults(frontendFnEntries);
    for (const [relPath, dupFindings] of dupFindingsByPath.entries()) {
      if (dupFindings.length === 0) continue;
      totalFindings += dupFindings.length;
      duplicateDefaultCount += dupFindings.length;
      const existing = groupedByPath.get(relPath);
      if (existing) {
        existing.findings.push(...dupFindings);
        existing.findings.sort((a, b) => a.line - b.line);
      } else {
        const entry = { relPath, findings: dupFindings };
        grouped.push(entry);
        groupedByPath.set(relPath, entry);
      }
    }
    grouped.sort((a, b) => a.relPath.localeCompare(b.relPath));
  }

  if (diffOptionalPropNames.size > 0) {
    for (const [relPath, target] of [...targets.entries()].sort((a, b) =>
      a[0].localeCompare(b[0]),
    )) {
      if (target.kind !== "frontend" || !relPath.endsWith(".tsx")) continue;
      const wiringFindings = inspectJsxOptionalPropWiring(
        relPath,
        target.changedLines,
        diffOptionalPropNames,
      );
      if (wiringFindings.length === 0) continue;
      totalFindings += wiringFindings.length;
      const existing = groupedByPath.get(relPath);
      if (existing) {
        existing.findings.push(...wiringFindings);
        existing.findings.sort((a, b) => a.line - b.line);
      } else {
        const entry = { relPath, findings: wiringFindings };
        grouped.push(entry);
        groupedByPath.set(relPath, entry);
      }
    }
    grouped.sort((a, b) => a.relPath.localeCompare(b.relPath));
  }

  if (totalFindings === 0) {
    if (opts.json) {
      console.log(
        JSON.stringify(
          {
            totalFindings: 0,
            stackedCount: 0,
            duplicateDefaultCount: 0,
            files: [],
          },
          null,
          2,
        ),
      );
    }
    process.exit(0);
  }

  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          totalFindings,
          stackedCount,
          duplicateDefaultCount,
          files: grouped,
        },
        null,
        2,
      ),
    );
    if (stackedCount > 0 || duplicateDefaultCount > 0) {
      const prefix = opts.failOnStacking ? "错误" : "警告";
      const msgs = [];
      if (stackedCount > 0) {
        msgs.push(
          `${prefix}：检测到 ${stackedCount} 处同作用域嵌套叠层重复门控（stacked-gate），请收口为单一真源或确认独立作用域必要性。`,
        );
      }
      if (duplicateDefaultCount > 0) {
        msgs.push(
          `${prefix}：检测到 ${duplicateDefaultCount} 处跨调用透传重复可选默认值（duplicate-prop-default），请收口为单一默认值真源。`,
        );
      }
      if (opts.failOnStacking) {
        for (const msg of msgs) console.error(msg);
        process.exit(1);
      }
      for (const msg of msgs) console.warn(msg);
    }
    process.exit(0);
  }

  console.log(
    `diff 静态核对清单（共 ${totalFindings} 项；交审前请确认每项均有「删掉即红」省略/正反例隔离测试）:`,
  );
  for (const { relPath, findings } of grouped) {
    for (const item of findings) {
      console.log(
        `  - ${relPath}:${item.line} -> [${item.kind}] ${item.snippet}`,
      );
      if (item.subClauses && item.subClauses.length >= 2) {
        item.subClauses.forEach((clause, idx) => {
          console.log(`      [${idx + 1}/${item.subClauses.length}] ${clause}`);
        });
      }
    }
  }

  if (stackedCount > 0 || duplicateDefaultCount > 0) {
    const prefix = opts.failOnStacking ? "错误" : "警告";
    const msgs = [];
    if (stackedCount > 0) {
      msgs.push(
        `${prefix}：检测到 ${stackedCount} 处同作用域嵌套叠层重复门控（stacked-gate），请收口为单一真源或确认独立作用域必要性。`,
      );
    }
    if (duplicateDefaultCount > 0) {
      msgs.push(
        `${prefix}：检测到 ${duplicateDefaultCount} 处跨调用透传重复可选默认值（duplicate-prop-default），请收口为单一默认值真源。`,
      );
    }
    if (opts.failOnStacking) {
      for (const msg of msgs) console.error(msg);
      process.exit(1);
    }
    for (const msg of msgs) console.warn(msg);
  }
  console.log(
    `提示：以上共 ${totalFindings} 项待锁门控，交审前请逐条映射到隔离测试表（删掉即红）。`,
  );
}

main();
