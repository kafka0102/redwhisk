// 拦截两类静态可判定的长文本截断收缩链缺失：
//   1) 同一 className 中同时包含 truncate/text-ellipsis 与 flex-1/flex-auto/grow，但缺少 min-w-0；
//   2) 未显式声明 grid-cols-* 且缺少 min-w-0 的 grid 容器内含有 truncate/text-ellipsis 后代，导致隐式 auto 列被撑宽。

const FLEX_GROW_TOKENS = new Set(["flex-1", "flex-auto", "grow"]);
const TRUNCATE_TOKENS = new Set(["truncate", "text-ellipsis"]);
const GRID_COLS_RE = /^(?:[a-z0-9-]+:)*grid-cols-/;

function collectStaticStrings(expr, out) {
  if (!expr) {
    return;
  }
  if (expr.type === "Literal" && typeof expr.value === "string") {
    out.push(expr.value);
    return;
  }
  if (expr.type === "TemplateLiteral") {
    out.push(expr.quasis.map((q) => q.value.raw).join(" "));
    return;
  }
  if (expr.type === "BinaryExpression" && expr.operator === "+") {
    collectStaticStrings(expr.left, out);
    collectStaticStrings(expr.right, out);
    return;
  }
  if (expr.type === "ConditionalExpression") {
    collectStaticStrings(expr.consequent, out);
    collectStaticStrings(expr.alternate, out);
    return;
  }
  if (expr.type === "LogicalExpression") {
    collectStaticStrings(expr.left, out);
    collectStaticStrings(expr.right, out);
    return;
  }
  if (expr.type === "CallExpression") {
    for (const arg of expr.arguments ?? []) {
      collectStaticStrings(arg, out);
    }
    return;
  }
  if (expr.type === "ArrayExpression") {
    for (const elem of expr.elements ?? []) {
      collectStaticStrings(elem, out);
    }
  }
}

function getStaticClassTokens(openingElement) {
  if (!openingElement?.attributes) {
    return [];
  }
  for (const attr of openingElement.attributes) {
    if (
      attr.type !== "JSXAttribute" ||
      attr.name?.type !== "JSXIdentifier" ||
      attr.name.name !== "className" ||
      !attr.value
    ) {
      continue;
    }
    const rawParts = [];
    if (attr.value.type === "Literal") {
      collectStaticStrings(attr.value, rawParts);
    } else if (attr.value.type === "JSXExpressionContainer") {
      collectStaticStrings(attr.value.expression, rawParts);
    }
    return rawParts
      .join(" ")
      .split(/\s+/)
      .map((token) => token.trim())
      .filter(Boolean);
  }
  return [];
}

function hasAnyToken(tokens, targetSet) {
  return tokens.some((token) => targetSet.has(token));
}

function hasMinWidthZero(tokens) {
  return tokens.some(
    (token) =>
      token === "min-w-0" ||
      token.endsWith(":min-w-0") ||
      token === "min-w-[0]",
  );
}

function isUnboundedGridContainer(tokens) {
  if (!tokens.includes("grid")) {
    return false;
  }
  if (tokens.includes("flex") || tokens.includes("inline-flex")) {
    return false;
  }
  if (hasMinWidthZero(tokens)) {
    return false;
  }
  return !tokens.some((token) => GRID_COLS_RE.test(token));
}

function hasTruncatingDescendant(node, rootElement) {
  if (!node || typeof node !== "object") {
    return false;
  }
  if (node !== rootElement && node.type === "JSXElement") {
    const tokens = getStaticClassTokens(node.openingElement);
    if (hasAnyToken(tokens, TRUNCATE_TOKENS)) {
      return true;
    }
    // 只有显式截断/滚动容器才切断内层文本的 min-content 宽度向上传播
    if (
      tokens.some(
        (token) =>
          token === "overflow-hidden" ||
          token === "overflow-x-hidden" ||
          token === "overflow-x-auto",
      )
    ) {
      return false;
    }
  }

  for (const key of Object.keys(node)) {
    if (
      key === "parent" ||
      key === "openingElement" ||
      key === "closingElement"
    ) {
      continue;
    }
    const child = node[key];
    if (Array.isArray(child)) {
      for (const item of child) {
        if (hasTruncatingDescendant(item, rootElement)) {
          return true;
        }
      }
    } else if (child && typeof child.type === "string") {
      if (hasTruncatingDescendant(child, rootElement)) {
        return true;
      }
    }
  }
  return false;
}

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require min-w-0 on flex-grow + truncate elements and grid-cols-1 / min-w-0 on grid containers wrapping truncated descendants.",
    },
    schema: [],
  },
  create(context) {
    return {
      JSXOpeningElement(node) {
        const tokens = getStaticClassTokens(node);
        if (tokens.length === 0) {
          return;
        }

        if (
          hasAnyToken(tokens, TRUNCATE_TOKENS) &&
          hasAnyToken(tokens, FLEX_GROW_TOKENS) &&
          !hasMinWidthZero(tokens)
        ) {
          context.report({
            node: node.name,
            message:
              "Add min-w-0 alongside flex-1/flex-auto/grow and truncate so flex children shrink inside bounded containers.",
          });
        }

        if (
          isUnboundedGridContainer(tokens) &&
          node.parent?.type === "JSXElement" &&
          hasTruncatingDescendant(node.parent, node.parent)
        ) {
          context.report({
            node: node.name,
            message:
              "Add grid-cols-1 or min-w-0 on grid containers that wrap truncated descendants to prevent implicit auto track expansion.",
          });
        }
      },
    };
  },
};
