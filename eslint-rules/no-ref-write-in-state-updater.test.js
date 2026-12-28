import { Linter } from "eslint";
import { describe, expect, it } from "vitest";

import rule from "./no-ref-write-in-state-updater.js";

const linter = new Linter({ configType: "flat" });

const config = [
  {
    plugins: {
      local: {
        rules: {
          "no-ref-write-in-state-updater": rule,
        },
      },
    },
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
    },
    rules: {
      "local/no-ref-write-in-state-updater": "error",
    },
  },
];

function messagesFor(code) {
  return linter.verify(code, config);
}

describe("no-ref-write-in-state-updater rule", () => {
  it("allows ref writes outside updaters, direct setState values, ref reads, timers, member calls, and nested callbacks", () => {
    expect(
      messagesFor(`
        export function Demo(ref, next, obj) {
          ref.current = next;
          setCount(next);
          setCount((prev) => prev + ref.current);
          setTimeout(() => {
            ref.current = 1;
          }, 0);
          obj.setFoo((x) => {
            ref.current = x;
            return x;
          });
          setItems((prev) => {
            const onDone = () => {
              ref.current = prev.length;
            };
            return onDone ? prev : [];
          });
        }
      `),
    ).toEqual([]);
  });

  it("flags .current assignments and updates inside arrow and function state updaters", () => {
    const messages = messagesFor(`
      export function Demo(ref) {
        setState((prev) => {
          ref.current = prev;
          return prev;
        });
        setCount(function (prev) {
          ref.current++;
          return prev + 1;
        });
        setValue((prev) => {
          ref["current"] = prev;
          return prev;
        });
      }
    `);
    expect(messages).toHaveLength(3);
    for (const msg of messages) {
      expect(msg.message).toContain("updater");
    }
  });
});
