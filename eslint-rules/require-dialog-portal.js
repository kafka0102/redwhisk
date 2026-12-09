// 禁止自定义 role="dialog"/role="alertdialog"/aria-modal="true" 弹窗直接渲染在触发器祖先 DOM 内。
// 须通过 createPortal(..., document.body) 挂出（或使用 @/components/ui Dialog/AlertDialog），避免被 .activity-keep-alive-host[hidden] 隐藏或被 Markdown 正文样式污染。

const DIALOG_ROLES = new Set(["dialog", "alertdialog"]);
const ERROR_MESSAGE =
  "Custom dialog elements (role='dialog' / aria-modal='true') must mount via createPortal(..., document.body) or use @/components/ui Dialog/AlertDialog so keep-alive [hidden] and Markdown ancestors do not hide or restyle them.";

function getStaticAttrValue(attr) {
  if (!attr.value) {
    return true;
  }
  if (attr.value.type === "Literal") {
    return attr.value.value;
  }
  if (
    attr.value.type === "JSXExpressionContainer" &&
    attr.value.expression?.type === "Literal"
  ) {
    return attr.value.expression.value;
  }
  return undefined;
}

function hasDialogTriggerAttribute(openingElement) {
  for (const attr of openingElement.attributes ?? []) {
    if (attr.type !== "JSXAttribute" || attr.name?.type !== "JSXIdentifier") {
      continue;
    }
    const attrName = attr.name.name;
    const value = getStaticAttrValue(attr);
    if (
      attrName === "role" &&
      typeof value === "string" &&
      DIALOG_ROLES.has(value)
    ) {
      return true;
    }
    if (attrName === "aria-modal" && (value === true || value === "true")) {
      return true;
    }
  }
  return false;
}

function isCreatePortalCall(node) {
  if (
    !node ||
    node.type !== "CallExpression" ||
    (node.arguments?.length ?? 0) < 2
  ) {
    return false;
  }
  const { callee } = node;
  if (callee?.type === "Identifier" && callee.name === "createPortal") {
    return true;
  }
  if (callee?.type === "MemberExpression") {
    if (
      !callee.computed &&
      callee.property?.type === "Identifier" &&
      callee.property.name === "createPortal"
    ) {
      return true;
    }
    if (
      callee.computed &&
      callee.property?.type === "Literal" &&
      callee.property.value === "createPortal"
    ) {
      return true;
    }
  }
  return false;
}

function isFunctionBoundary(node) {
  return (
    node.type === "FunctionDeclaration" ||
    node.type === "FunctionExpression" ||
    node.type === "ArrowFunctionExpression"
  );
}

const TRANSPARENT_EXPR_ANCESTORS = new Set([
  "JSXElement",
  "JSXFragment",
  "JSXExpressionContainer",
  "ParenthesizedExpression",
  "LogicalExpression",
  "TSAsExpression",
  "TSTypeAssertion",
  "TSSatisfiesExpression",
]);

function isTransparentValueStep(parent, child) {
  if (TRANSPARENT_EXPR_ANCESTORS.has(parent.type)) {
    return true;
  }
  if (
    parent.type === "ConditionalExpression" &&
    (parent.consequent === child || parent.alternate === child)
  ) {
    return true;
  }
  return false;
}

function findEnclosingScope(startNode) {
  let curr = startNode.parent;
  while (curr) {
    if (isFunctionBoundary(curr) || curr.type === "Program") {
      return curr;
    }
    curr = curr.parent;
  }
  return null;
}

function containsIdentifier(node, targetName) {
  if (!node || typeof node !== "object") {
    return false;
  }
  if (node.type === "Identifier") {
    return node.name === targetName;
  }
  if (isFunctionBoundary(node)) {
    return false;
  }
  if (node.type === "MemberExpression") {
    return containsIdentifier(node.object, targetName);
  }
  for (const key of Object.keys(node)) {
    if (key === "parent") {
      continue;
    }
    const child = node[key];
    if (Array.isArray(child)) {
      for (const item of child) {
        if (containsIdentifier(item, targetName)) {
          return true;
        }
      }
    } else if (child && typeof child.type === "string") {
      if (containsIdentifier(child, targetName)) {
        return true;
      }
    }
  }
  return false;
}

function scopePortalsIdentifier(scopeNode, targetName) {
  let found = false;

  function visit(node) {
    if (found || !node || typeof node !== "object") {
      return;
    }
    if (node !== scopeNode && isFunctionBoundary(node)) {
      return;
    }
    if (
      isCreatePortalCall(node) &&
      containsIdentifier(node.arguments[0], targetName)
    ) {
      found = true;
      return;
    }
    for (const key of Object.keys(node)) {
      if (key === "parent") {
        continue;
      }
      const child = node[key];
      if (Array.isArray(child)) {
        for (const item of child) {
          visit(item);
        }
      } else if (child && typeof child.type === "string") {
        visit(child);
      }
    }
  }

  visit(scopeNode);
  return found;
}

function isMountedViaPortal(openingElement) {
  let child = openingElement.parent;
  let parent = child?.parent;

  while (parent) {
    if (isFunctionBoundary(parent)) {
      return false;
    }
    if (isCreatePortalCall(parent) && parent.arguments[0] === child) {
      return true;
    }
    if (
      parent.type === "VariableDeclarator" &&
      parent.init === child &&
      parent.id?.type === "Identifier"
    ) {
      const scopeNode = findEnclosingScope(parent);
      return Boolean(
        scopeNode && scopePortalsIdentifier(scopeNode, parent.id.name),
      );
    }
    if (!isTransparentValueStep(parent, child)) {
      return false;
    }
    child = parent;
    parent = parent.parent;
  }

  return false;
}

/** @type {import("eslint").Rule.RuleModule} */
export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require custom dialog elements (role='dialog' / 'alertdialog' or aria-modal='true') to mount via createPortal.",
    },
    schema: [],
  },
  create(context) {
    return {
      JSXOpeningElement(node) {
        if (!hasDialogTriggerAttribute(node)) {
          return;
        }
        if (isMountedViaPortal(node)) {
          return;
        }
        context.report({
          node: node.name,
          message: ERROR_MESSAGE,
        });
      },
    };
  },
};
