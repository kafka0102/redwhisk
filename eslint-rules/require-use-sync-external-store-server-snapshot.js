// 强制 useSyncExternalStore 传入第 3 参数 getServerSnapshot。
// 避免在 SSR / renderToStaticMarkup（例如桌面壳层浏览器测试）中触发 Missing getServerSnapshot。

const TARGET_HOOK = "useSyncExternalStore";
const ERROR_MESSAGE =
  "Pass a 3rd getServerSnapshot argument to useSyncExternalStore so SSR / renderToStaticMarkup does not throw Missing getServerSnapshot.";

function isTargetCall(node) {
  const { callee } = node;
  if (!callee) {
    return false;
  }
  if (callee.type === "Identifier") {
    return callee.name === TARGET_HOOK;
  }
  if (callee.type === "MemberExpression") {
    if (!callee.computed) {
      return (
        callee.property?.type === "Identifier" &&
        callee.property.name === TARGET_HOOK
      );
    }
    return (
      callee.property?.type === "Literal" &&
      callee.property.value === TARGET_HOOK
    );
  }
  return false;
}

function isMissingOrEmptySnapshot(arg) {
  if (!arg) {
    return true;
  }
  if (arg.type === "Identifier" && arg.name === "undefined") {
    return true;
  }
  if (arg.type === "UnaryExpression" && arg.operator === "void") {
    return true;
  }
  if (arg.type === "Literal" && arg.value === null) {
    return true;
  }
  return false;
}

/** @type {import("eslint").Rule.RuleModule} */
export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require a non-nullish 3rd getServerSnapshot argument when calling useSyncExternalStore.",
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        if (!isTargetCall(node)) {
          return;
        }
        const args = node.arguments ?? [];
        if (args.some((arg) => arg.type === "SpreadElement")) {
          return;
        }
        if (args.length < 3 || isMissingOrEmptySnapshot(args[2])) {
          context.report({
            node,
            message: ERROR_MESSAGE,
          });
        }
      },
    };
  },
};
