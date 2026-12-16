// 禁止在生产 JSX 中直接渲染原始 Issue 阶段/状态文本（如 {child.status} / {issue.status} / {issueStatus}）；
// 须改用 src/shared/issues/issue-stages.ts 的 getIssueStageLabel(..., t) 本地化后渲染。

const ISSUE_TARGET_NAMES = new Set(["issue", "child", "childIssue"]);

function unwrapExpression(node) {
  let curr = node;
  while (
    curr &&
    (curr.type === "ChainExpression" ||
      curr.type === "TSAsExpression" ||
      curr.type === "TSNonNullExpression" ||
      curr.type === "TSTypeAssertion" ||
      curr.type === "TSSatisfiesExpression")
  ) {
    curr = curr.expression;
  }
  return curr;
}

function isRawIssueStatusExpr(node) {
  const expr = unwrapExpression(node);
  if (!expr) return false;

  if (expr.type === "Identifier") {
    return expr.name === "issueStatus";
  }

  if (expr.type === "MemberExpression" && !expr.computed) {
    if (
      expr.property?.type !== "Identifier" ||
      expr.property.name !== "status"
    ) {
      return false;
    }
    const obj = unwrapExpression(expr.object);
    if (obj?.type === "Identifier") {
      return ISSUE_TARGET_NAMES.has(obj.name);
    }
  }

  return false;
}

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow rendering raw issue status enum identifiers directly as JSX text children",
    },
    schema: [],
  },
  create(context) {
    return {
      JSXExpressionContainer(node) {
        const parentType = node.parent?.type;
        if (parentType !== "JSXElement" && parentType !== "JSXFragment") {
          return;
        }
        if (isRawIssueStatusExpr(node.expression)) {
          context.report({
            node,
            message:
              "Avoid rendering raw issue status directly in JSX; format with getIssueStageLabel(..., t) from '@/shared/issues/issue-stages' for localization.",
          });
        }
      },
    };
  },
};
