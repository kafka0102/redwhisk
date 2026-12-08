// 禁止 waitFor 回调中使用 `.not.toHaveBeenCalled*()`，以及仅包含 `toHaveBeenCalled*()`
// 后紧跟同步负向 DOM/状态断言导致 Promise 未结算前就空转通过测试。

const NEGATIVE_DOM_MATCHERS = new Set([
  "toBeInTheDocument",
  "toBeVisible",
  "toHaveAttribute",
  "toHaveTextContent",
]);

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

function parseExpectAssertion(expr) {
  const call = unwrapExpression(expr);
  if (!call || call.type !== "CallExpression") {
    return null;
  }
  const callee = call.callee;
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
    target &&
    target.type === "CallExpression" &&
    target.callee?.type === "Identifier" &&
    target.callee.name === "expect"
  ) {
    return { matcher, negated, args: call.arguments ?? [] };
  }
  return null;
}

function isCallMatcher(matcher) {
  return /^toHaveBeen(?:Last|Nth)?Called/.test(matcher);
}

function isNegativeAbsenceAssertion(stmt) {
  if (!stmt || stmt.type !== "ExpressionStatement") {
    return false;
  }
  const info = parseExpectAssertion(stmt.expression);
  if (!info) {
    return false;
  }
  if (info.negated && NEGATIVE_DOM_MATCHERS.has(info.matcher)) {
    return true;
  }
  if (
    !info.negated &&
    (info.matcher === "toBeNull" || info.matcher === "toBeUndefined")
  ) {
    return true;
  }
  if (
    !info.negated &&
    info.matcher === "toHaveLength" &&
    info.args.length === 1 &&
    info.args[0]?.type === "Literal" &&
    info.args[0].value === 0
  ) {
    return true;
  }
  return false;
}

function isPhaseBoundaryStatement(stmt) {
  let found = false;

  function visit(node) {
    if (!node || typeof node !== "object" || found) {
      return;
    }
    if (
      node.type === "ArrowFunctionExpression" ||
      node.type === "FunctionExpression" ||
      node.type === "FunctionDeclaration"
    ) {
      return;
    }
    if (node.type === "AwaitExpression") {
      found = true;
      return;
    }
    if (node.type === "CallExpression") {
      const callee = unwrapExpression(node.callee);
      if (
        callee?.type === "Identifier" &&
        (callee.name === "act" || callee.name === "waitFor")
      ) {
        found = true;
        return;
      }
      if (
        callee?.type === "MemberExpression" &&
        callee.object?.type === "Identifier" &&
        (callee.object.name === "fireEvent" ||
          callee.object.name === "user" ||
          callee.object.name === "userEvent")
      ) {
        found = true;
        return;
      }
    }
    for (const key of Object.keys(node)) {
      if (key === "parent") {
        continue;
      }
      const value = node[key];
      if (Array.isArray(value)) {
        for (const item of value) {
          visit(item);
        }
      } else if (value && typeof value.type === "string") {
        visit(value);
      }
    }
  }

  visit(stmt);
  return found;
}

function extractCallbackExpects(callbackNode) {
  if (
    !callbackNode ||
    (callbackNode.type !== "ArrowFunctionExpression" &&
      callbackNode.type !== "FunctionExpression")
  ) {
    return null;
  }

  if (callbackNode.body.type === "BlockStatement") {
    if (callbackNode.body.body.length === 0) {
      return null;
    }
    const expects = [];
    for (const stmt of callbackNode.body.body) {
      if (stmt.type !== "ExpressionStatement") {
        return null;
      }
      const parsed = parseExpectAssertion(stmt.expression);
      if (!parsed) {
        return null;
      }
      expects.push(parsed);
    }
    return expects;
  }

  const parsed = parseExpectAssertion(callbackNode.body);
  return parsed ? [parsed] : null;
}

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow waitFor(() => expect(...).not.toHaveBeenCalled*()) and mock-call-only waitFor followed synchronously by negative DOM/state assertions.",
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        if (
          node.callee?.type !== "Identifier" ||
          node.callee.name !== "waitFor" ||
          !node.arguments?.length
        ) {
          return;
        }

        const assertions = extractCallbackExpects(node.arguments[0]);
        if (!assertions || assertions.length === 0) {
          return;
        }

        if (
          assertions.some((item) => item.negated && isCallMatcher(item.matcher))
        ) {
          context.report({
            node,
            message:
              "Avoid waitFor with `.not.toHaveBeenCalled*()`: it passes immediately without waiting. Wait for the trigger/state first, then assert `.not.toHaveBeenCalled*()` synchronously.",
          });
          return;
        }

        if (!assertions.every((item) => isCallMatcher(item.matcher))) {
          return;
        }

        const awaitExpr = node.parent;
        const stmt =
          awaitExpr?.type === "AwaitExpression" ? awaitExpr.parent : null;
        const block = stmt?.type === "ExpressionStatement" ? stmt.parent : null;
        if (!block || block.type !== "BlockStatement") {
          return;
        }

        const idx = block.body.indexOf(stmt);
        if (idx < 0) {
          return;
        }

        for (let i = idx + 1; i < block.body.length; i += 1) {
          const nextStmt = block.body[i];
          if (isPhaseBoundaryStatement(nextStmt)) {
            break;
          }
          if (isNegativeAbsenceAssertion(nextStmt)) {
            context.report({
              node,
              message:
                "Avoid mock-call-only waitFor followed by synchronous negative DOM/state assertions: waitFor resolves before mocked async promises settle. Wait on observable UI/store state or flush microtasks inside act().",
            });
            return;
          }
        }
      },
    };
  },
};
