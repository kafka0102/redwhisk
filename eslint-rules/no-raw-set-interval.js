// 禁止在未登记门控的白名单外裸调 setInterval，
// 请复用 src/shared/workspace/use-conditional-polling.ts 并配合可见/焦点门控。

const TARGET_FN = "setInterval";
const GLOBAL_OBJECTS = new Set(["window", "globalThis", "self"]);
const ERROR_MESSAGE =
  "Use useConditionalPolling (with visibility + useWindowFocus gating) instead of raw setInterval.";

function isRawSetIntervalCall(callee) {
  if (!callee) {
    return false;
  }
  if (callee.type === "Identifier") {
    return callee.name === TARGET_FN;
  }
  if (callee.type === "MemberExpression") {
    const objName =
      callee.object?.type === "Identifier" ? callee.object.name : null;
    if (!objName || !GLOBAL_OBJECTS.has(objName)) {
      return false;
    }
    if (!callee.computed && callee.property?.type === "Identifier") {
      return callee.property.name === TARGET_FN;
    }
    if (callee.computed && callee.property?.type === "Literal") {
      return callee.property.value === TARGET_FN;
    }
  }
  return false;
}

/** @type {import("eslint").Rule.RuleModule} */
export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow raw setInterval calls outside useConditionalPolling and allowlisted legacy callers.",
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        if (isRawSetIntervalCall(node.callee)) {
          context.report({
            node,
            message: ERROR_MESSAGE,
          });
        }
      },
    };
  },
};
