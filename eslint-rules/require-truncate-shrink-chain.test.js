import { Linter } from "eslint";
import { describe, expect, it } from "vitest";

import rule from "./require-truncate-shrink-chain.js";

const linter = new Linter({ configType: "flat" });

const config = [
  {
    plugins: {
      local: {
        rules: {
          "require-truncate-shrink-chain": rule,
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
      "local/require-truncate-shrink-chain": "error",
    },
  },
];

function messagesFor(code) {
  return linter.verify(code, config);
}

describe("require-truncate-shrink-chain rule", () => {
  it("allows proper flex and grid shrink chains", () => {
    expect(
      messagesFor(`
        export function Demo({ items }) {
          return (
            <div className="grid grid-cols-1 min-w-0 gap-2">
              <div className="grid min-w-0 gap-1">
                <span className="min-w-0 flex-1 truncate">bounded text</span>
              </div>
              <div className={cn("grid gap-2", "sm:grid-cols-2")}>
                <span className="grow min-w-0 text-ellipsis">ellipsis text</span>
              </div>
              <div className={cn("grid flex gap-1")}>
                {items.map((item) => (
                  <span key={item} className="truncate">{item}</span>
                ))}
              </div>
              <div className="grid gap-1">
                <span>plain text without truncate</span>
              </div>
            </div>
          );
        }
      `),
    ).toEqual([]);
  });

  it("flags flex-1/flex-auto/grow combined with truncate without min-w-0", () => {
    const messages = messagesFor(`
      export function Demo({ active }) {
        return (
          <div className="flex min-w-0">
            <span className="flex-1 truncate">one</span>
            <span className={cn("grow", active && "text-ellipsis")}>two</span>
            <span className={\`flex-auto truncate\`}>three</span>
          </div>
        );
      }
    `);
    expect(messages).toHaveLength(3);
    for (const msg of messages) {
      expect(msg.message).toContain("min-w-0");
    }
  });

  it("flags unbounded grid containers wrapping truncated descendants", () => {
    const messages = messagesFor(`
      export function Demo({ steps }) {
        return (
          <div className="grid gap-2">
            <ol className="flex flex-col">
              {steps.map((step) => (
                <li key={step.key} className="flex min-w-0">
                  <span className="min-w-0 flex-1 truncate">{step.detail}</span>
                </li>
              ))}
            </ol>
          </div>
        );
      }
    `);
    expect(messages).toHaveLength(1);
    expect(messages[0].message).toContain("grid-cols-1 or min-w-0");
  });
});
