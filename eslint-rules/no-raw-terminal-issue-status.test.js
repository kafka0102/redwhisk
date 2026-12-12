import { Linter } from "eslint";
import { describe, expect, it } from "vitest";

import rule from "./no-raw-terminal-issue-status.js";

const linter = new Linter({ configType: "flat" });

const config = [
  {
    plugins: {
      local: {
        rules: {
          "no-raw-terminal-issue-status": rule,
        },
      },
    },
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
    },
    rules: {
      "local/no-raw-terminal-issue-status": "error",
    },
  },
];

function messagesFor(code) {
  return linter.verify(code, config);
}

describe("no-raw-terminal-issue-status rule", () => {
  it("allows paired completed/cancelled logical expressions, sibling/else-if branches, ternary chains, and unrelated comparisons", () => {
    expect(
      messagesFor(`
        export function Demo(issueStatus, session, workspace, status) {
          const a = session.issueStatus === "completed" || session.issueStatus === "cancelled";
          const b = session?.issueStatus !== "completed" && session?.issueStatus !== "cancelled";
          const c = issueStatus === "cancelled" || issueStatus === "completed";
          const d = status === "completed";
          const e = session.issueStatus === "running";
          const f =
            workspace.issueStatus === "completed"
              ? "done"
              : workspace.issueStatus === "cancelled"
                ? "cancelled"
                : "active";

          if (session.issueStatus === "completed") {
            return "done";
          }
          if (session.issueStatus === "cancelled") {
            return "cancelled";
          }

          if (issueStatus === "completed") {
            return "done";
          } else if (issueStatus === "cancelled") {
            return "cancelled";
          }

          return [a, b, c, d, e, f];
        }
      `),
    ).toEqual([]);
  });

  it("flags standalone completed checks in direct, member, optional, reversed, computed, and mismatched-target comparisons", () => {
    const messages = messagesFor(`
      export function Broken(issueStatus, session, other, obj) {
        const a = issueStatus === "completed";
        const b = session.issueStatus !== "completed";
        const c = "completed" === session?.issueStatus;
        const d = obj["issueStatus"] == "completed";
        const e = issueStatus === "completed" && issueStatus === "cancelled";
        const f = session.issueStatus === "completed" || other.issueStatus === "cancelled";
        if (session.issueStatus === "completed") {
          return a;
        }
        return [a, b, c, d, e, f];
      }
    `);

    expect(messages).toHaveLength(7);
    for (const msg of messages) {
      expect(msg.message).toContain("isTerminalIssueStatus");
    }
  });
});
