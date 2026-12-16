import { Linter } from "eslint";
import { describe, expect, it } from "vitest";

import rule from "./no-raw-issue-status-jsx.js";

const linter = new Linter({ configType: "flat" });

const config = [
  {
    plugins: {
      local: {
        rules: {
          "no-raw-issue-status-jsx": rule,
        },
      },
    },
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      parserOptions: {
        ecmaFeatures: { jsx: true },
      },
    },
    rules: {
      "local/no-raw-issue-status-jsx": "error",
    },
  },
];

function verify(code) {
  return linter.verify(code, config);
}

describe("no-raw-issue-status-jsx", () => {
  it("flags raw issue/child/childIssue.status and issueStatus rendered directly as JSX children", () => {
    for (const expr of [
      "child.status",
      "issue.status",
      "childIssue.status",
      "issueStatus",
    ]) {
      const messages = verify(
        `export function Row({ child, issue, childIssue, issueStatus }) { return <Badge>{${expr}}</Badge>; }`,
      );
      expect(messages, expr).toHaveLength(1);
      expect(messages[0].ruleId).toBe("local/no-raw-issue-status-jsx");
    }
  });

  it("allows localized rendering, JSX attributes, and non-issue status fields", () => {
    const okCases = [
      "export function Row({ child, t }) { return <Badge>{getIssueStageLabel(child.status, t)}</Badge>; }",
      "export function Row({ child }) { return <Badge data-status={child.status} />; }",
      "export function Row({ run, node, pr }) { return <div><span>{run.status}</span><span>{node.status}</span><span>{pr.status}</span></div>; }",
    ];
    for (const code of okCases) {
      expect(verify(code), code).toEqual([]);
    }
  });
});
