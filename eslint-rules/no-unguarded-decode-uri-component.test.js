import { Linter } from "eslint";
import { describe, expect, it } from "vitest";

import rule from "./no-unguarded-decode-uri-component.js";

const linter = new Linter({ configType: "flat" });

const config = [
  {
    plugins: {
      local: {
        rules: {
          "no-unguarded-decode-uri-component": rule,
        },
      },
    },
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
    },
    rules: {
      "local/no-unguarded-decode-uri-component": "error",
    },
  },
];

function messagesFor(code) {
  return linter.verify(code, config);
}

describe("no-unguarded-decode-uri-component rule", () => {
  it("allows safeDecodeURIComponent and calls directly inside a try block", () => {
    expect(
      messagesFor(`
        export function Demo(raw) {
          const a = safeDecodeURIComponent(raw);
          let b = null;
          let c = null;
          try {
            b = decodeURIComponent(raw);
            c = decodeURI(raw);
          } catch {
            return null;
          }
          return [a, b, c];
        }
      `),
    ).toEqual([]);
  });

  it("flags bare, global, catch, finally, and nested-function calls", () => {
    const messages = messagesFor(`
      export function Demo(raw) {
        const a = decodeURIComponent(raw);
        const b = decodeURI(raw);
        const c = window.decodeURIComponent(raw);
        const d = globalThis["decodeURI"](raw);
        let e = null;
        try {
          const fn = () => decodeURIComponent(raw);
          e = fn();
        } catch {
          e = decodeURIComponent(raw);
        } finally {
          e = decodeURI(raw);
        }
        return [a, b, c, d, e];
      }
    `);
    expect(messages).toHaveLength(7);
    for (const msg of messages) {
      expect(msg.message).toContain("safeDecodeURIComponent");
    }
  });
});
