// 禁止在生产代码中孤立比较 issueStatus 与 "completed" 而遗漏 "cancelled" 终态。
// 需统一判断终态时请使用 src/shared/issues/issue-stages.ts 的 isTerminalIssueStatus(...)，
// 或在同表达式/相邻分支中显式配对处理 "cancelled"。

const COMPARE_OPERATORS = new Set(["===", "==", "!==", "!="]);
const EQUALITY_OPERATORS = new Set(["===", "=="]);
const ERROR_MESSAGE =
  "Avoid standalone issueStatus === 'completed' / !== 'completed' checks that omit 'cancelled'; use isTerminalIssueStatus(...) from '@/shared/issues/issue-stages' or handle 'cancelled' explicitly alongside 'completed'.";

function unwrapTransparent(node) {
  let curr = node;
  while (
    curr &&
    (curr.type === "ChainExpression" ||
      curr.type === "ParenthesizedExpression" ||
      curr.type === "TSAsExpression" ||
      curr.type === "TSNonNullExpression" ||
      curr.type === "TSTypeAssertion" ||
      curr.type === "TSSatisfiesExpression")
  ) {
    curr = curr.expression;
  }
  return curr;
}

function isIssueStatusTarget(node) {
  const unwrapped = unwrapTransparent(node);
  if (!unwrapped) {
    return false;
  }
  if (unwrapped.type === "Identifier") {
    return unwrapped.name === "issueStatus";
  }
  if (unwrapped.type === "MemberExpression") {
    if (!unwrapped.computed) {
      return (
        unwrapped.property?.type === "Identifier" &&
        unwrapped.property.name === "issueStatus"
      );
    }
    return (
      unwrapped.property?.type === "Literal" &&
      unwrapped.property.value === "issueStatus"
    );
  }
  return false;
}

function extractStringLiteral(node) {
  const unwrapped = unwrapTransparent(node);
  if (
    unwrapped &&
    unwrapped.type === "Literal" &&
    typeof unwrapped.value === "string"
  ) {
    return unwrapped.value;
  }
  return null;
}

function normalizeTargetText(sourceCode, node) {
  return sourceCode.getText(unwrapTransparent(node)).replace(/\s+/g, "");
}

function extractIssueStatusComparison(node, sourceCode) {
  if (
    !node ||
    node.type !== "BinaryExpression" ||
    !COMPARE_OPERATORS.has(node.operator)
  ) {
    return null;
  }

  const isEquality = EQUALITY_OPERATORS.has(node.operator);
  const rightStr = extractStringLiteral(node.right);
  if (rightStr !== null && isIssueStatusTarget(node.left)) {
    return {
      targetText: normalizeTargetText(sourceCode, node.left),
      statusValue: rightStr,
      isEquality,
    };
  }

  const leftStr = extractStringLiteral(node.left);
  if (leftStr !== null && isIssueStatusTarget(node.right)) {
    return {
      targetText: normalizeTargetText(sourceCode, node.right),
      statusValue: leftStr,
      isEquality,
    };
  }

  return null;
}

function containsCancelledComparison(
  node,
  sourceCode,
  targetText,
  expectedEquality,
  allowedLogicalOp,
) {
  const unwrapped = unwrapTransparent(node);
  if (!unwrapped) {
    return false;
  }

  const direct = extractIssueStatusComparison(unwrapped, sourceCode);
  if (
    direct &&
    direct.targetText === targetText &&
    direct.statusValue === "cancelled" &&
    direct.isEquality === expectedEquality
  ) {
    return true;
  }

  if (
    unwrapped.type === "LogicalExpression" &&
    (!allowedLogicalOp || unwrapped.operator === allowedLogicalOp)
  ) {
    return (
      containsCancelledComparison(
        unwrapped.left,
        sourceCode,
        targetText,
        expectedEquality,
        allowedLogicalOp,
      ) ||
      containsCancelledComparison(
        unwrapped.right,
        sourceCode,
        targetText,
        expectedEquality,
        allowedLogicalOp,
      )
    );
  }

  return false;
}

function hasCancelledInLogicalChain(node, sourceCode, comp) {
  const requiredLogicalOp = comp.isEquality ? "||" : "&&";
  let parent = node.parent;
  let rootLogical = null;

  while (
    parent &&
    (parent.type === "ParenthesizedExpression" ||
      (parent.type === "LogicalExpression" &&
        parent.operator === requiredLogicalOp))
  ) {
    if (parent.type === "LogicalExpression") {
      rootLogical = parent;
    }
    parent = parent.parent;
  }

  return Boolean(
    rootLogical &&
    containsCancelledComparison(
      rootLogical,
      sourceCode,
      comp.targetText,
      comp.isEquality,
      requiredLogicalOp,
    ),
  );
}

function hasCancelledInIfOrBlockContext(node, sourceCode, comp) {
  let curr = node;
  let parent = node.parent;

  while (
    parent &&
    (parent.type === "ParenthesizedExpression" ||
      (parent.type === "LogicalExpression" && parent.operator === "&&"))
  ) {
    curr = parent;
    parent = curr.parent;
  }

  if (!parent || parent.type !== "IfStatement" || parent.test !== curr) {
    return false;
  }

  let rootIf = parent;
  while (
    rootIf.parent &&
    rootIf.parent.type === "IfStatement" &&
    rootIf.parent.alternate === rootIf
  ) {
    rootIf = rootIf.parent;
  }

  let branchIf = rootIf;
  while (branchIf && branchIf.type === "IfStatement") {
    if (
      containsCancelledComparison(
        branchIf.test,
        sourceCode,
        comp.targetText,
        comp.isEquality,
        null,
      )
    ) {
      return true;
    }
    branchIf = branchIf.alternate;
  }

  const container = rootIf.parent;
  const statements =
    container?.type === "BlockStatement" || container?.type === "Program"
      ? container.body
      : [];

  for (const stmt of statements) {
    if (stmt.type !== "IfStatement") {
      continue;
    }
    if (
      containsCancelledComparison(
        stmt.test,
        sourceCode,
        comp.targetText,
        comp.isEquality,
        null,
      )
    ) {
      return true;
    }
  }

  return false;
}

function hasCancelledInConditionalChain(node, sourceCode, comp) {
  if (!comp.isEquality) {
    return false;
  }

  let curr = node;
  let parent = node.parent;
  while (
    parent &&
    (parent.type === "ParenthesizedExpression" ||
      (parent.type === "LogicalExpression" && parent.operator === "&&"))
  ) {
    curr = parent;
    parent = curr.parent;
  }

  if (
    !parent ||
    parent.type !== "ConditionalExpression" ||
    parent.test !== curr
  ) {
    return false;
  }

  let rootCond = parent;
  while (
    rootCond.parent &&
    rootCond.parent.type === "ConditionalExpression" &&
    rootCond.parent.alternate === rootCond
  ) {
    rootCond = rootCond.parent;
  }

  let branchCond = rootCond;
  while (branchCond && branchCond.type === "ConditionalExpression") {
    if (
      containsCancelledComparison(
        branchCond.test,
        sourceCode,
        comp.targetText,
        comp.isEquality,
        null,
      )
    ) {
      return true;
    }
    branchCond = branchCond.alternate;
  }

  return false;
}

/** @type {import("eslint").Rule.RuleModule} */
export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow standalone issueStatus === 'completed' / !== 'completed' comparisons that omit the 'cancelled' terminal stage.",
    },
    schema: [],
  },
  create(context) {
    const sourceCode = context.sourceCode;

    return {
      BinaryExpression(node) {
        const comp = extractIssueStatusComparison(node, sourceCode);
        if (!comp || comp.statusValue !== "completed") {
          return;
        }
        if (
          hasCancelledInLogicalChain(node, sourceCode, comp) ||
          hasCancelledInIfOrBlockContext(node, sourceCode, comp) ||
          hasCancelledInConditionalChain(node, sourceCode, comp)
        ) {
          return;
        }
        context.report({
          node,
          message: ERROR_MESSAGE,
        });
      },
    };
  },
};
