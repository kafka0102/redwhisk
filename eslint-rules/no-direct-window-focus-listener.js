// 禁止在生产代码中直接调用 Tauri 窗口的 onFocusChanged，或绕过 useAppWindowFocus 直接导入 useDocumentFocus，
// 避免多组件各自注册原生焦点监听器或分裂焦点真源。

const TARGET_METHOD = "onFocusChanged";
const USE_DOCUMENT_FOCUS_SOURCE_RE =
  /(?:^|\/)use-document-focus(?:\.(?:ts|tsx|js|jsx))?$/;
const ERROR_MESSAGE =
  "Use useAppWindowFocus() from src/shared/window/use-app-window-focus.ts (UI/attention/return-scroll) or useWindowFocus() from src/shared/window/use-window-focus.ts (background polling/timers) instead of calling onFocusChanged directly.";
const DOC_FOCUS_ERROR_MESSAGE =
  "Use useAppWindowFocus() from src/shared/window/use-app-window-focus.ts instead of importing useDocumentFocus directly.";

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

function isUseDocumentFocusSource(source) {
  return (
    source &&
    typeof source.value === "string" &&
    USE_DOCUMENT_FOCUS_SOURCE_RE.test(source.value)
  );
}

function hasValueUseDocumentFocusSpecifier(specifiers) {
  return (
    Array.isArray(specifiers) &&
    specifiers.some(
      (spec) =>
        spec.type === "ImportSpecifier" &&
        spec.importKind !== "type" &&
        spec.imported?.type === "Identifier" &&
        spec.imported.name === "useDocumentFocus",
    )
  );
}

/** @type {import("eslint").Rule.RuleModule} */
export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow direct onFocusChanged() calls and direct useDocumentFocus imports outside shared window focus hooks.",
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
      ImportDeclaration(node) {
        if (node.importKind === "type") {
          return;
        }
        if (
          isUseDocumentFocusSource(node.source) ||
          hasValueUseDocumentFocusSpecifier(node.specifiers)
        ) {
          context.report({
            node,
            message: DOC_FOCUS_ERROR_MESSAGE,
          });
        }
      },
      ExportNamedDeclaration(node) {
        if (node.exportKind === "type") {
          return;
        }
        if (isUseDocumentFocusSource(node.source)) {
          context.report({
            node,
            message: DOC_FOCUS_ERROR_MESSAGE,
          });
        }
      },
      ExportAllDeclaration(node) {
        if (node.exportKind === "type") {
          return;
        }
        if (isUseDocumentFocusSource(node.source)) {
          context.report({
            node,
            message: DOC_FOCUS_ERROR_MESSAGE,
          });
        }
      },
    };
  },
};
