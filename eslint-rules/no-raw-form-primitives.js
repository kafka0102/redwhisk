// 禁止在业务 TSX 中手写原生 <select> 或自由文本 <input>（缺 type / type="text" / type="search"）。
// 统一复用 @/components/ui/select 与 @/components/ui/input，确保样式与 autoCapitalize="none" 等默认行为一致。

const BANNED_INPUT_TYPES = new Set(["text", "search"]);

function getStaticTypeAttributeValue(openingElement) {
  let hasTypeAttr = false;

  for (const attr of openingElement.attributes ?? []) {
    if (
      attr.type === "JSXAttribute" &&
      attr.name?.type === "JSXIdentifier" &&
      attr.name.name === "type"
    ) {
      hasTypeAttr = true;
      if (!attr.value) {
        return { hasTypeAttr, value: "" };
      }
      if (
        attr.value.type === "Literal" &&
        typeof attr.value.value === "string"
      ) {
        return { hasTypeAttr, value: attr.value.value.toLowerCase() };
      }
      if (
        attr.value.type === "JSXExpressionContainer" &&
        attr.value.expression?.type === "Literal" &&
        typeof attr.value.expression.value === "string"
      ) {
        return {
          hasTypeAttr,
          value: attr.value.expression.value.toLowerCase(),
        };
      }
      return { hasTypeAttr, value: null };
    }
  }

  return { hasTypeAttr, value: null };
}

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow raw HTML <select> and free-text <input> elements outside UI primitives; use @/components/ui Select and Input instead.",
    },
    schema: [],
  },
  create(context) {
    return {
      JSXOpeningElement(node) {
        if (node.name?.type !== "JSXIdentifier") {
          return;
        }

        const tagName = node.name.name;
        if (tagName === "select") {
          context.report({
            node: node.name,
            message:
              "Use @/components/ui/select <Select> instead of raw HTML <select>.",
          });
          return;
        }

        if (tagName !== "input") {
          return;
        }

        const { hasTypeAttr, value } = getStaticTypeAttributeValue(node);
        if (!hasTypeAttr || (value !== null && BANNED_INPUT_TYPES.has(value))) {
          context.report({
            node: node.name,
            message:
              "Use @/components/ui/input <Input> instead of raw free-text <input> so shared styling and autoCapitalize='none' apply.",
          });
        }
      },
    };
  },
};
