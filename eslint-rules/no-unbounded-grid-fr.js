// 禁止在 JSX className 的 grid-cols-[...] 中裸写未包裹的 *fr 轨道（如 grid-cols-[1fr_170px]），
// 要求改用 minmax(0,1fr)（如 grid-cols-[minmax(0,1fr)_170px]），避免网格列内嵌套输入框/Combobox 撑破容器。

const UNBOUNDED_FR_RE =
  /(?<![A-Za-z0-9.])(?:\d+(?:\.\d+)?|\.\d+)fr(?![A-Za-z0-9])/;

function extractGridBracketPayloads(classText) {
  const results = [];
  const marker = "grid-cols-[";
  let searchFrom = 0;

  while (searchFrom < classText.length) {
    const idx = classText.indexOf(marker, searchFrom);
    if (idx === -1) {
      break;
    }
    // 确保前面不是其他单词内部字符（允许开头、空白或响应式前缀冒号 `:`）
    if (idx > 0 && !/[\s:]/.test(classText[idx - 1])) {
      searchFrom = idx + marker.length;
      continue;
    }

    const start = idx + marker.length;
    let depth = 1;
    let pos = start;
    while (pos < classText.length && depth > 0) {
      const ch = classText[pos];
      if (ch === "[") {
        depth += 1;
      } else if (ch === "]") {
        depth -= 1;
      }
      pos += 1;
    }

    if (depth === 0) {
      results.push(classText.slice(start, pos - 1));
    }
    searchFrom = pos;
  }

  return results;
}

function stripMinmaxCalls(trackExpr) {
  let out = "";
  let i = 0;
  const lower = trackExpr.toLowerCase();

  while (i < trackExpr.length) {
    if (lower.startsWith("minmax(", i)) {
      let depth = 1;
      let j = i + "minmax(".length;
      while (j < trackExpr.length && depth > 0) {
        if (trackExpr[j] === "(") {
          depth += 1;
        } else if (trackExpr[j] === ")") {
          depth -= 1;
        }
        j += 1;
      }
      out += " ";
      i = j;
      continue;
    }
    out += trackExpr[i];
    i += 1;
  }

  return out;
}

function hasUnboundedGridFr(classText) {
  for (const payload of extractGridBracketPayloads(classText)) {
    const stripped = stripMinmaxCalls(payload);
    if (UNBOUNDED_FR_RE.test(stripped)) {
      return true;
    }
  }
  return false;
}

function collectStaticStrings(expr, out) {
  if (!expr) {
    return;
  }
  if (expr.type === "Literal" && typeof expr.value === "string") {
    out.push({ node: expr, text: expr.value });
    return;
  }
  if (expr.type === "TemplateLiteral") {
    const joined = expr.quasis.map((q) => q.value.raw).join(" ");
    out.push({ node: expr, text: joined });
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

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow bare *fr tracks inside Tailwind grid-cols-[...]; wrap with minmax(0,1fr) to prevent horizontal overflow.",
    },
    schema: [],
  },
  create(context) {
    return {
      JSXAttribute(attr) {
        if (
          attr.name?.type !== "JSXIdentifier" ||
          attr.name.name !== "className" ||
          !attr.value
        ) {
          return;
        }

        const candidates = [];
        if (attr.value.type === "Literal") {
          collectStaticStrings(attr.value, candidates);
        } else if (attr.value.type === "JSXExpressionContainer") {
          collectStaticStrings(attr.value.expression, candidates);
        }

        for (const item of candidates) {
          if (hasUnboundedGridFr(item.text)) {
            context.report({
              node: item.node,
              message:
                "Wrap grid-cols-[...] fr tracks with minmax(0,1fr) instead of bare *fr to prevent horizontal grid overflow.",
            });
          }
        }
      },
    };
  },
};
