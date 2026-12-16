import { Linter } from "eslint";
import { describe, expect, it } from "vitest";

import rule from "./no-raw-set-interval.js";

const linter = new Linter({ configType: "flat" });

const config = [
  {
    plugins: {
      local: {
        rules: {
          "no-raw-set-interval": rule,
        },
      },
    },
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
    },
    rules: {
      "local/no-raw-set-interval": "error",
    },
  },
];

function messagesFor(code) {
  return linter.verify(code, config);
}

describe("no-raw-set-interval rule", () => {
  it("allows useConditionalPolling and setTimeout", () => {
    expect(
      messagesFor(`
        export function Demo(cb) {
          useConditionalPolling({ isActive: true, intervalMs: 1000, onPoll: cb });
          return window.setTimeout(cb, 100);
        }
      `),
    ).toEqual([]);
  });

  it("flags bare, window, globalThis, and computed setInterval calls", () => {
    const messages = messagesFor(`
      export function Demo(cb) {
        const a = setInterval(cb, 1000);
        const b = window.setInterval(cb, 1000);
        const c = globalThis["setInterval"](cb, 1000);
        return [a, b, c];
      }
    `);
    expect(messages).toHaveLength(3);
    for (const msg of messages) {
      expect(msg.message).toContain("useConditionalPolling");
    }
  });
});
