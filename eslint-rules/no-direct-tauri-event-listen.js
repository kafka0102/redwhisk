// 禁止在生产代码中绕过 src/shared/tauri-event/shared-tauri-event-bus.ts 直接调用 @tauri-apps/api/event 的 listen，
// 避免多实例挂载时重复注册底层 IPC 监听器。

const TAURI_EVENT_PKG = "@tauri-apps/api/event";
const ERROR_MESSAGE =
  "Use subscribeTauriEvent / useTauriEvent (shared-tauri-event-bus) instead of importing listen directly from @tauri-apps/api/event.";

function getMemberPropertyName(node) {
  if (!node || node.type !== "MemberExpression") {
    return null;
  }
  if (!node.computed && node.property?.type === "Identifier") {
    return node.property.name;
  }
  if (node.computed && node.property?.type === "Literal") {
    return node.property.value;
  }
  return null;
}

/** @type {import("eslint").Rule.RuleModule} */
export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow direct listen imports from @tauri-apps/api/event outside the shared event bus.",
    },
    schema: [],
  },
  create(context) {
    const namespaceNames = new Set();

    return {
      ImportDeclaration(node) {
        if (node.source?.value !== TAURI_EVENT_PKG) {
          return;
        }
        for (const specifier of node.specifiers ?? []) {
          if (
            specifier.type === "ImportSpecifier" &&
            specifier.imported?.type === "Identifier" &&
            specifier.imported.name === "listen"
          ) {
            context.report({
              node: specifier,
              message: ERROR_MESSAGE,
            });
          } else if (
            specifier.type === "ImportNamespaceSpecifier" &&
            specifier.local?.name
          ) {
            namespaceNames.add(specifier.local.name);
          }
        }
      },
      MemberExpression(node) {
        if (
          node.object?.type === "Identifier" &&
          namespaceNames.has(node.object.name) &&
          getMemberPropertyName(node) === "listen"
        ) {
          context.report({
            node,
            message: ERROR_MESSAGE,
          });
        }
      },
    };
  },
};
