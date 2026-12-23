import { Linter } from "eslint";
import { describe, expect, it } from "vitest";

import rule from "./no-bare-all-dialog-role.js";

const linter = new Linter({ configType: "flat" });

const config = [
  {
    plugins: {
      local: {
        rules: {
          "no-bare-all-dialog-role": rule,
        },
      },
    },
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
    },
    rules: {
      "local/no-bare-all-dialog-role": "error",
    },
  },
];

function messagesFor(code) {
  return linter.verify(code, config);
}

describe("no-bare-all-dialog-role rule", () => {
  it("allows queries with hidden: true, spread options, dynamic options, and non-dialog roles", () => {
    expect(
      messagesFor(`
        getAllByRole("dialog", { hidden: true });
        findAllByRole("dialog", { hidden: true, name: /x/ });
        queryAllByRole("dialog", { hidden: true });
        screen.getAllByRole("dialog", { ...opts });
        screen.getAllByRole("dialog", opts);
        screen.getAllByRole("button");
        screen.getByRole("dialog");
      `),
    ).toEqual([]);
  });

  it("flags bare, named-only, hidden: false, and template-literal all-dialog queries", () => {
    const messages = messagesFor(`
      screen.getAllByRole("dialog");
      screen.findAllByRole("dialog");
      screen.queryAllByRole("dialog");
      within(el).getAllByRole("dialog");
      screen.getAllByRole("dialog", { name: "foo" });
      screen.getAllByRole("dialog", { hidden: false });
      getAllByRole(\`dialog\`);
      screen["getAllByRole"]("dialog");
    `);
    expect(messages).toHaveLength(8);
    for (const msg of messages) {
      expect(msg.message).toContain("{ hidden: true }");
      expect(msg.message).toContain('[data-slot="dialog-overlay"]');
    }
  });
});
