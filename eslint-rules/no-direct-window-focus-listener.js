// 禁止在生产代码中直接调用 Tauri 窗口的 onFocusChanged，
// 避免多组件挂载各自注册原生焦点监听器；请统一复用 src/shared/window/use-window-focus.ts。

const TARGET_METHOD = "onFocusChanged";
const ERROR_MESSAGE =
  "Use useWindowFocus() from src/shared/window/use-window-focus.ts instead of calling onFocusChanged directly.";

function isOnFocusChangedMember(callee) {
  if (!callee || callee.type !== "MemberExpression") {
    return false;
  }
  if (!callee.computed && callee.property?.type === "Identifier") {
    return callee.property.name === TARGET_METHOD;
  }
  if (callee.computed && callee.property?.type === "Literal") {
    return callee.property.value === TARGET_METHOD;
  }
  return false;
}

/** @type {import("eslint").Rule.RuleModule} */
export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow direct onFocusChanged() calls outside use-window-focus.ts.",
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        if (isOnFocusChangedMember(node.callee)) {
          context.report({
            node,
            message: ERROR_MESSAGE,
          });
        }
      },
    };
  },
};
