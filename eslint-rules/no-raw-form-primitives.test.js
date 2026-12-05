import { Linter } from "eslint";
import { describe, expect, it } from "vitest";

import rule from "./no-raw-form-primitives.js";

const linter = new Linter({ configType: "flat" });

const config = [
  {
    plugins: {
      local: {
        rules: {
          "no-raw-form-primitives": rule,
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
      "local/no-raw-form-primitives": "error",
    },
  },
];

function messagesFor(code) {
  return linter.verify(code, config);
}

describe("no-raw-form-primitives rule", () => {
  it("allows shared Select and Input components", () => {
    expect(
      messagesFor(`
        export function Demo() {
          return (
            <div>
              <Input type="search" placeholder="Search" />
              <Select value="a" />
            </div>
          );
        }
      `),
    ).toEqual([]);
  });

  it("allows non-text native input controls like checkbox, radio, color, and file", () => {
    expect(
      messagesFor(`
        export function Demo() {
          return (
            <div>
              <input type="checkbox" />
              <input type="radio" />
              <input type="color" />
              <input type="file" />
              <input type="hidden" />
            </div>
          );
        }
      `),
    ).toEqual([]);
  });

  it("flags raw <select>", () => {
    const messages = messagesFor(`
      export function Demo() {
        return <select><option value="a">A</option></select>;
      }
    `);
    expect(messages).toHaveLength(1);
    expect(messages[0].message).toContain("@/components/ui/select");
  });

  it("flags raw <input> with omitted type, type='text', and type='search'", () => {
    const messages = messagesFor(`
      export function Demo() {
        return (
          <div>
            <input placeholder="default text" />
            <input type="text" />
            <input type={"search"} />
          </div>
        );
      }
    `);
    expect(messages).toHaveLength(3);
    for (const msg of messages) {
      expect(msg.message).toContain("@/components/ui/input");
    }
  });
});
