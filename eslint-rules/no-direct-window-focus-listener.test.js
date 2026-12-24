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
      expect(msg.message).toContain("useAppWindowFocus");
    }
  });

  it("allows useAppWindowFocus and forbids direct useDocumentFocus imports or re-exports", () => {
    expect(
      messagesFor(`
        import { useAppWindowFocus } from "../../shared/window/use-app-window-focus";
        export const Demo = () => useAppWindowFocus();
      `),
    ).toEqual([]);

    const flagged = messagesFor(`
      import { useDocumentFocus } from "../../shared/window/use-document-focus";
      import * as df from "./use-document-focus.ts";
      export { useDocumentFocus } from "./use-document-focus";
      export * from "./use-document-focus";
      export const Demo = () => [useDocumentFocus(), df];
    `);
    expect(flagged).toHaveLength(4);
    for (const msg of flagged) {
      expect(msg.message).toContain("useAppWindowFocus");
    }
  });
});
