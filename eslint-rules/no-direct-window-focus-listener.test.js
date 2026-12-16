import { Linter } from "eslint";
import { describe, expect, it } from "vitest";

import rule from "./no-direct-window-focus-listener.js";

const linter = new Linter({ configType: "flat" });

const config = [
  {
    plugins: {
      local: {
        rules: {
          "no-direct-window-focus-listener": rule,
        },
      },
    },
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
    },
    rules: {
      "local/no-direct-window-focus-listener": "error",
    },
  },
];

function messagesFor(code) {
  return linter.verify(code, config);
}

describe("no-direct-window-focus-listener rule", () => {
  it("allows useWindowFocus and unrelated window methods", () => {
    expect(
      messagesFor(`
        export function Demo(win) {
          const focused = useWindowFocus();
          return [focused, win.isFocused()];
        }
      `),
    ).toEqual([]);
  });

  it("flags direct and computed onFocusChanged calls", () => {
    const messages = messagesFor(`
      export function Demo(win) {
        const a = win.onFocusChanged(() => {});
        const b = getCurrentWindow()["onFocusChanged"](() => {});
        return [a, b];
      }
    `);
    expect(messages).toHaveLength(2);
    for (const msg of messages) {
      expect(msg.message).toContain("useWindowFocus");
    }
  });
});
