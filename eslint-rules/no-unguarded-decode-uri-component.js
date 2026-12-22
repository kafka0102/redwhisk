// 禁止在 try 块外裸调 decodeURIComponent / decodeURI，
// 畸形百分号编码会抛 URIError 导致渲染或解析崩溃。
// 请复用 src/lib/safe-decode-uri.ts 的 safeDecodeURIComponent 或显式包在 try/catch 内。

const TARGET_FNS = new Set(["decodeURIComponent", "decodeURI"]);
const GLOBAL_OBJECTS = new Set(["window", "globalThis", "self"]);
const FUNCTION_BOUNDARY_TYPES = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
  "StaticBlock",
]);
const ERROR_MESSAGE =
  "Use safeDecodeURIComponent (src/lib/safe-decode-uri) or wrap decodeURIComponent/decodeURI inside a try/catch block.";

function isDecodeUriCall(callee) {
  if (!callee) {
    return false;
  }
  if (callee.type === "Identifier") {
    return TARGET_FNS.has(callee.name);
  }
  if (callee.type === "MemberExpression") {
    const objName =
      callee.object?.type === "Identifier" ? callee.object.name : null;
    if (!objName || !GLOBAL_OBJECTS.has(objName)) {
      return false;
    }
    if (!callee.computed && callee.property?.type === "Identifier") {
      return TARGET_FNS.has(callee.property.name);
    }
    if (callee.computed && callee.property?.type === "Literal") {
      return TARGET_FNS.has(callee.property.value);
    }
  }
  return false;
}

function isInsideTryBlock(node) {
  let child = node;
  let current = node.parent;
  while (current) {
    if (current.type === "TryStatement" && current.block === child) {
      return true;
    }
    if (FUNCTION_BOUNDARY_TYPES.has(current.type)) {
      return false;
    }
    child = current;
    current = current.parent;
  }
  return false;
}

/** @type {import("eslint").Rule.RuleModule} */
export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow unguarded decodeURIComponent/decodeURI calls outside a try block.",
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        if (isDecodeUriCall(node.callee) && !isInsideTryBlock(node)) {
          context.report({
            node,
            message: ERROR_MESSAGE,
          });
        }
      },
    };
  },
};
