import { Linter } from "eslint";
import { describe, expect, it } from "vitest";

import rule from "./require-dialog-portal.js";

const linter = new Linter({ configType: "flat" });

const config = [
  {
    plugins: {
      local: {
        rules: {
          "require-dialog-portal": rule,
        },
      },
    },
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      parserOptions: {
        ecmaFeatures: {
          jsx: true,
        },
      },
    },
    rules: {
      "local/require-dialog-portal": "error",
    },
  },
];

function messagesFor(code) {
  return linter.verify(code, config);
}

describe("require-dialog-portal rule", () => {
  it("allows custom dialog rendered directly inside createPortal and ReactDOM.createPortal", () => {
    expect(
      messagesFor(`
        export function GoodDirect({ open }) {
          if (!open) return null;
          return createPortal(
            <div className="overlay">
              <div role="dialog" aria-modal="true">Body</div>
            </div>,
            document.body,
          );
        }

        export function GoodMember({ open }) {
          return ReactDOM.createPortal(
            open ? <form role="alertdialog" aria-modal="true" /> : null,
            document.body,
          );
        }
      `),
    ).toEqual([]);
  });

  it("allows custom dialog assigned to a local variable passed to createPortal", () => {
    expect(
      messagesFor(`
        export function GoodVariable({ open }) {
          const dialog = (
            <div className="overlay">
              <form role="dialog" aria-modal={true}>Form</form>
            </div>
          );
          if (!open) return null;
          return createPortal(dialog, document.body);
        }
      `),
    ).toEqual([]);
  });

  it("allows non-dialog elements and aria-modal='false'", () => {
    expect(
      messagesFor(`
        export function SafeElements() {
          return (
            <div>
              <div role="region" />
              <div aria-modal="false" />
              <div aria-modal={false} />
              <Dialog><DialogContent>Base UI</DialogContent></Dialog>
            </div>
          );
        }
      `),
    ).toEqual([]);
  });

  it("flags unportaled role='dialog', role='alertdialog', and truthy aria-modal variants once per element", () => {
    const messages = messagesFor(`
      export function BadDialogs() {
        return (
          <div>
            <div role="dialog" aria-modal="true" />
            <div role={"alertdialog"} />
            <div aria-modal="true" />
            <div aria-modal={true} />
            <div aria-modal />
          </div>
        );
      }
    `);
    expect(messages).toHaveLength(5);
    for (const msg of messages) {
      expect(msg.message).toContain("createPortal");
    }
  });

  it("flags unportaled dialog even when createPortal is called for a different element in the same function", () => {
    const messages = messagesFor(`
      export function SiblingPortalOnly() {
        const dialog = <div role="dialog" aria-modal="true" />;
        const badge = <span>badge</span>;
        return (
          <>
            {dialog}
            {createPortal(badge, document.body)}
          </>
        );
      }
    `);
    expect(messages).toHaveLength(1);
    expect(messages[0].message).toContain("createPortal");
  });
});
