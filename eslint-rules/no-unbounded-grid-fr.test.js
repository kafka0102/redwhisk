import { Linter } from "eslint";
import { describe, expect, it } from "vitest";

import rule from "./no-unbounded-grid-fr.js";

const linter = new Linter({ configType: "flat" });

const config = [
  {
    plugins: {
      local: {
        rules: {
          "no-unbounded-grid-fr": rule,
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
      "local/no-unbounded-grid-fr": "error",
    },
  },
];

function messagesFor(code) {
  return linter.verify(code, config);
}

describe("no-unbounded-grid-fr rule", () => {
  it("allows minmax(0,1fr) and standard grid-cols-* utilities", () => {
    expect(
      messagesFor(`
        export function Demo() {
          return (
            <div className="grid grid-cols-[minmax(0,1fr)_170px] sm:grid-cols-[200px_minmax(0,1fr)]">
              <div className="grid grid-cols-2" />
              <div className={cn("grid", "md:grid-cols-[minmax(0,2fr)_140px]")} />
            </div>
          );
        }
      `),
    ).toEqual([]);
  });

  it("flags bare *fr inside grid-cols-[...] across string, responsive prefix, and cn()", () => {
    const messages = messagesFor(`
      export function Demo({ active }) {
        return (
          <div>
            <div className="grid grid-cols-[1fr_170px]" />
            <div className="grid sm:grid-cols-[200px_1fr]" />
            <div className={cn("grid", active && "grid-cols-[1.5fr_auto]")} />
            <div className={\`grid grid-cols-[1fr_120px]\`} />
          </div>
        );
      }
    `);
    expect(messages).toHaveLength(4);
    for (const msg of messages) {
      expect(msg.message).toContain("minmax(0,1fr)");
    }
  });
});
