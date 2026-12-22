// 禁止测试文件在负向 DOM 断言中使用既不在 zh.json 中、也未在本测试文件夹具中出现的中文文案，
// 防止因错别字、跨命名空间混淆或截断导致 `expect(queryByText(...)).not.toBeInTheDocument()` 永远假绿。
import fs from "node:fs";
import path from "node:path";

const CJK_RE = /[\u4e00-\u9fff]/;
const QUERY_TEXT_METHODS = new Set([
  "queryByText",
  "queryAllByText",
  "queryByLabelText",
  "queryAllByLabelText",
  "queryByPlaceholderText",
  "queryAllByPlaceholderText",
  "queryByTitle",
  "queryAllByTitle",
]);
const QUERY_ROLE_METHODS = new Set(["queryByRole", "queryAllByRole"]);
const NEGATIVE_NOT_MATCHERS = new Set(["toBeInTheDocument", "toBeVisible"]);

let cachedLocaleData = null;

function collectLocaleStrings(node, out) {
  if (typeof node === "string") {
    out.push(node);
    return;
  }
  if (node && typeof node === "object") {
    for (const value of Object.values(node)) {
      collectLocaleStrings(value, out);
    }
  }
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildLocaleMatcher(values) {
  const exactValues = new Set();
  const templateRegexes = [];

  for (const value of values) {
    exactValues.add(value);
    if (value.includes("{{")) {
      // 跳过纯占位符模板（如 "{{name}}"），避免退化成 ^.+$ 放行任意未知文案。
      const staticPart = value.replace(/\{\{[^}]+\}\}/g, "");
      if (!CJK_RE.test(staticPart)) {
        continue;
      }
      const pattern = `^${escapeRegex(value).replace(/\\\{\\\{[^}]+\\\}\\\}/g, ".+")}$`;
      templateRegexes.push(new RegExp(pattern));
    }
  }

  return { exactValues, templateRegexes };
}

function getDefaultLocaleMatcher() {
  if (cachedLocaleData) {
    return cachedLocaleData;
  }
  const zhPath = path.resolve(
    import.meta.dirname,
    "../src/shared/i18n/locales/zh.json",
  );
  const raw = JSON.parse(fs.readFileSync(zhPath, "utf8"));
  const values = [];
  collectLocaleStrings(raw, values);
  cachedLocaleData = buildLocaleMatcher(values);
  return cachedLocaleData;
}

function unwrapExpression(node) {
  let current = node;
  while (current) {
    if (
      current.type === "ChainExpression" ||
      current.type === "TSAsExpression" ||
      current.type === "TSNonNullExpression" ||
      current.type === "TSTypeAssertion" ||
      current.type === "TSSatisfiesExpression"
    ) {
      current = current.expression;
      continue;
    }
    break;
  }
  return current;
}

function getStaticString(node) {
  const unwrapped = unwrapExpression(node);
  if (!unwrapped) {
    return null;
  }
  if (unwrapped.type === "Literal" && typeof unwrapped.value === "string") {
    return { value: unwrapped.value, node: unwrapped };
  }
  if (
    unwrapped.type === "TemplateLiteral" &&
    unwrapped.expressions.length === 0 &&
    unwrapped.quasis.length === 1
  ) {
    return {
      value: unwrapped.quasis[0].value.cooked ?? unwrapped.quasis[0].value.raw,
      node: unwrapped,
    };
  }
  return null;
}

function getPropertyKeyName(prop) {
  if (!prop || prop.type !== "Property" || prop.computed) {
    return null;
  }
  if (prop.key.type === "Identifier") {
    return prop.key.name;
  }
  if (prop.key.type === "Literal" && typeof prop.key.value === "string") {
    return prop.key.value;
  }
  return null;
}

function isNegativeAssertionCall(node) {
  const callee = node.callee;
  if (
    !callee ||
    callee.type !== "MemberExpression" ||
    callee.computed ||
    callee.property?.type !== "Identifier"
  ) {
    return null;
  }
  const matcher = callee.property.name;
  let target = unwrapExpression(callee.object);
  let negated = false;
  if (
    target &&
    target.type === "MemberExpression" &&
    !target.computed &&
    target.property?.type === "Identifier" &&
    target.property.name === "not"
  ) {
    negated = true;
    target = unwrapExpression(target.object);
  }
  if (
    !target ||
    target.type !== "CallExpression" ||
    target.callee?.type !== "Identifier" ||
    target.callee.name !== "expect" ||
    target.arguments.length !== 1
  ) {
    return null;
  }

  const isNegMatch =
    (negated && NEGATIVE_NOT_MATCHERS.has(matcher)) ||
    (!negated && (matcher === "toBeNull" || matcher === "toBeUndefined")) ||
    (!negated &&
      matcher === "toHaveLength" &&
      node.arguments.length === 1 &&
      node.arguments[0]?.type === "Literal" &&
      node.arguments[0].value === 0);

  return isNegMatch ? unwrapExpression(target.arguments[0]) : null;
}

const TEST_TITLE_FN_NAMES = new Set(["describe", "it", "test"]);

function isTestTitleArgument(node) {
  const parent = node.parent;
  if (!parent || parent.type !== "CallExpression") {
    return false;
  }
  if (parent.arguments[0] !== node) {
    return false;
  }
  let callee = parent.callee;
  if (callee?.type === "CallExpression") {
    // 兼容 it.each(...)("title", ...) 与 describe.each(...)("title", ...)
    callee = callee.callee;
  }
  if (callee?.type === "Identifier") {
    return TEST_TITLE_FN_NAMES.has(callee.name);
  }
  if (
    callee?.type === "MemberExpression" &&
    callee.object?.type === "Identifier" &&
    TEST_TITLE_FN_NAMES.has(callee.object.name)
  ) {
    return true;
  }
  return false;
}

function countCjkChars(text) {
  return text.match(/[\u4e00-\u9fff]/g)?.length ?? 0;
}

function matchesLocalFixture(value, localStrings) {
  if (localStrings.has(value)) {
    return true;
  }
  for (const localStr of localStrings) {
    if (countCjkChars(localStr) >= 2 && value.includes(localStr)) {
      return true;
    }
  }
  return false;
}

function extractQueryStringTarget(queryExpr) {
  if (!queryExpr || queryExpr.type !== "CallExpression") {
    return null;
  }
  const callee = queryExpr.callee;
  if (
    !callee ||
    callee.type !== "MemberExpression" ||
    callee.computed ||
    callee.property?.type !== "Identifier"
  ) {
    return null;
  }
  const method = callee.property.name;
  if (QUERY_TEXT_METHODS.has(method) && queryExpr.arguments.length >= 1) {
    return getStaticString(queryExpr.arguments[0]);
  }
  if (QUERY_ROLE_METHODS.has(method) && queryExpr.arguments.length >= 2) {
    const options = unwrapExpression(queryExpr.arguments[1]);
    if (options && options.type === "ObjectExpression") {
      for (const prop of options.properties) {
        if (getPropertyKeyName(prop) === "name") {
          return getStaticString(prop.value);
        }
      }
    }
  }
  return null;
}

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow negative DOM assertions with Chinese string literals that do not exist in zh.json or local test fixtures.",
    },
    schema: [
      {
        type: "object",
        properties: {
          localeValues: {
            type: "array",
            items: { type: "string" },
          },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const optionValues = context.options?.[0]?.localeValues;
    const matcher = Array.isArray(optionValues)
      ? buildLocaleMatcher(optionValues)
      : getDefaultLocaleMatcher();

    const candidates = [];
    const targetNodes = new Set();
    const localStrings = new Set();

    return {
      CallExpression(node) {
        const queryExpr = isNegativeAssertionCall(node);
        if (!queryExpr) {
          return;
        }
        const extracted = extractQueryStringTarget(queryExpr);
        if (!extracted || !CJK_RE.test(extracted.value)) {
          return;
        }
        candidates.push(extracted);
        targetNodes.add(extracted.node);
      },
      Literal(node) {
        if (
          typeof node.value === "string" &&
          !targetNodes.has(node) &&
          !isTestTitleArgument(node)
        ) {
          localStrings.add(node.value);
        }
      },
      TemplateLiteral(node) {
        if (
          node.expressions.length === 0 &&
          node.quasis.length === 1 &&
          !targetNodes.has(node) &&
          !isTestTitleArgument(node)
        ) {
          const val = node.quasis[0].value.cooked ?? node.quasis[0].value.raw;
          if (typeof val === "string") {
            localStrings.add(val);
          }
        }
      },
      JSXText(node) {
        const trimmed = node.value.trim();
        if (trimmed) {
          localStrings.add(trimmed);
        }
      },
      "Program:exit"() {
        for (const item of candidates) {
          const { value, node } = item;
          if (matcher.exactValues.has(value)) {
            continue;
          }
          if (matcher.templateRegexes.some((rx) => rx.test(value))) {
            continue;
          }
          if (matchesLocalFixture(value, localStrings)) {
            continue;
          }
          context.report({
            node,
            message: `负向 DOM 断言中的中文文案「${value}」既不在 zh.json 中也未在本测试文件夹具中定义，易因错别字或截断变成永远假绿的断言；请核对目标组件实际使用的 zh.json 键或改为正则匹配。`,
          });
        }
      },
    };
  },
};
