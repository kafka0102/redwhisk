// 禁止在 React setState 函数式 updater 回调内写入 *.current，
// 避免批处理/StrictMode 重放导致 ref 与 state 撕裂。

const EXCLUDED_SETTERS = new Set(["setTimeout", "setInterval", "setImmediate"]);
const ERROR_MESSAGE =
  "Do not mutate .current inside a React state updater callback; compute next state outside or sync refs in an effect.";

function isStateSetterCall(node) {
  if (!node || node.type !== "CallExpression") {
    return false;
  }
  const { callee } = node;
  if (!callee || callee.type !== "Identifier") {
    return false;
  }
  return /^set[A-Z]/.test(callee.name) && !EXCLUDED_SETTERS.has(callee.name);
}

function isRefCurrentMember(node) {
  if (!node || node.type !== "MemberExpression") {
    return false;
  }
  if (!node.computed) {
    return (
      node.property?.type === "Identifier" && node.property.name === "current"
    );
  }
  return node.property?.type === "Literal" && node.property.value === "current";
}

/** @type {import("eslint").Rule.RuleModule} */
export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow writing .current inside a React functional state updater callback.",
    },
    schema: [],
  },
  create(context) {
    const updaterScopeStack = [];

    function enterFunction(fnNode) {
      const parent = fnNode.parent;
      const isUpdater =
        isStateSetterCall(parent) &&
        parent.arguments[0] === fnNode &&
        fnNode.params.length >= 1;
      updaterScopeStack.push(isUpdater);
    }

    function exitFunction() {
      updaterScopeStack.pop();
    }

    function isInsideUpdaterScope() {
      return (
        updaterScopeStack.length > 0 &&
        updaterScopeStack[updaterScopeStack.length - 1] === true
      );
    }

    return {
      ArrowFunctionExpression: enterFunction,
      "ArrowFunctionExpression:exit": exitFunction,
      FunctionExpression: enterFunction,
      "FunctionExpression:exit": exitFunction,
      FunctionDeclaration() {
        updaterScopeStack.push(false);
      },
      "FunctionDeclaration:exit": exitFunction,
      AssignmentExpression(node) {
        if (isInsideUpdaterScope() && isRefCurrentMember(node.left)) {
          context.report({
            node,
            message: ERROR_MESSAGE,
          });
        }
      },
      UpdateExpression(node) {
        if (isInsideUpdaterScope() && isRefCurrentMember(node.argument)) {
          context.report({
            node,
            message: ERROR_MESSAGE,
          });
        }
      },
    };
  },
};
