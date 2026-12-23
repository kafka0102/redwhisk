// 禁止测试中裸调 getAllByRole/findAllByRole/queryAllByRole("dialog")（未传 { hidden: true }）：
// Base UI 模态 <Dialog> 会给下层弹窗加 aria-hidden="true"，默认查询会漏掉被遮罩的底层弹窗导致假绿。

const ALL_BY_ROLE_METHODS = new Set([
  "getAllByRole",
  "findAllByRole",
  "queryAllByRole",
]);

function unwrapExpression(node) {
  let current = node;
  while (current) {
    if (
      current.type === "TSAsExpression" ||
      current.type === "TSNonNullExpression" ||
      current.type === "TSTypeAssertion" ||
      current.type === "TSSatisfiesExpression"
    ) {
      current = current.expression;
      continue;
    }
    break;
  }
  return current;
}

function getQueryMethodName(callee) {
  const unwrapped = unwrapExpression(callee);
  if (!unwrapped) {
    return null;
  }
  if (
    unwrapped.type === "Identifier" &&
    ALL_BY_ROLE_METHODS.has(unwrapped.name)
  ) {
    return unwrapped.name;
  }
  if (unwrapped.type === "MemberExpression") {
    if (
      !unwrapped.computed &&
      unwrapped.property?.type === "Identifier" &&
      ALL_BY_ROLE_METHODS.has(unwrapped.property.name)
    ) {
      return unwrapped.property.name;
    }
    if (
      unwrapped.computed &&
      unwrapped.property?.type === "Literal" &&
      typeof unwrapped.property.value === "string" &&
      ALL_BY_ROLE_METHODS.has(unwrapped.property.value)
    ) {
      return unwrapped.property.value;
    }
  }
  return null;
}

function isDialogRoleLiteral(node) {
  const unwrapped = unwrapExpression(node);
  if (!unwrapped) {
    return false;
  }
  if (unwrapped.type === "Literal" && unwrapped.value === "dialog") {
    return true;
  }
  return (
    unwrapped.type === "TemplateLiteral" &&
    unwrapped.expressions.length === 0 &&
    unwrapped.quasis.length === 1 &&
    unwrapped.quasis[0].value.cooked === "dialog"
  );
}

function getPropertyKeyName(prop) {
  if (prop.computed) {
    if (prop.key?.type === "Literal" && typeof prop.key.value === "string") {
      return prop.key.value;
    }
    return null;
  }
  if (prop.key?.type === "Identifier") {
    return prop.key.name;
  }
  if (prop.key?.type === "Literal" && typeof prop.key.value === "string") {
    return prop.key.value;
  }
  return null;
}

function hasHiddenTrueOption(optionsArg) {
  if (!optionsArg) {
    return false;
  }
  const unwrapped = unwrapExpression(optionsArg);
  if (!unwrapped) {
    return false;
  }
  if (unwrapped.type === "Identifier" && unwrapped.name === "undefined") {
    return false;
  }
  if (unwrapped.type === "Literal" && unwrapped.value === null) {
    return false;
  }
  if (unwrapped.type !== "ObjectExpression") {
    return true;
  }
  for (const prop of unwrapped.properties) {
    if (prop.type === "SpreadElement") {
      return true;
    }
    if (prop.type === "Property" && getPropertyKeyName(prop) === "hidden") {
      const value = unwrapExpression(prop.value);
      return value?.type === "Literal" && value.value === true;
    }
  }
  return false;
}

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        'Require `{ hidden: true }` when querying all dialog roles so stacked Base UI modal dialogs are not hidden by `aria-hidden="true"`.',
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        const methodName = getQueryMethodName(node.callee);
        if (!methodName || node.arguments.length === 0) {
          return;
        }
        if (!isDialogRoleLiteral(node.arguments[0])) {
          return;
        }
        if (hasHiddenTrueOption(node.arguments[1])) {
          return;
        }
        context.report({
          node,
          message: `Base UI 模态 <Dialog> 会给下层弹窗加 aria-hidden="true"；调用 ${methodName}("dialog", ...) 须传入 { hidden: true } 并配合 document.querySelectorAll('[data-slot="dialog-overlay"]') 断言唯一遮罩。`,
        });
      },
    };
  },
};
