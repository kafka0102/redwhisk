import { Linter } from "eslint";
import { describe, expect, it } from "vitest";

import rule from "./require-use-sync-external-store-server-snapshot.js";

const linter = new Linter({ configType: "flat" });

const config = [
  {
    plugins: {
      local: {
        rules: {
          "require-use-sync-external-store-server-snapshot": rule,
        },
      },
    },
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
    },
    rules: {
      "local/require-use-sync-external-store-server-snapshot": "error",
    },
  },
];

function messagesFor(code) {
  return linter.verify(code, config);
}

describe("require-use-sync-external-store-server-snapshot rule", () => {
  it("allows 3-arg calls, member calls, spread args, and unrelated calls", () => {
    expect(
      messagesFor(`
        export function Demo(sub, get, getServer, ...args) {
          const a = useSyncExternalStore(sub, get, getServer);
          const b = useSyncExternalStore(sub, get, () => null);
          const c = React.useSyncExternalStore(sub, get, getServer);
          const d = React["useSyncExternalStore"](sub, get, () => []);
          const e = useSyncExternalStore(...args);
          const f = useExternalStore(sub, get);
          const g = React.useState(sub, get);
          return [a, b, c, d, e, f, g];
        }
      `),
    ).toEqual([]);
  });

  it("flags direct, member, and computed calls missing the 3rd argument", () => {
    const messages = messagesFor(`
      export function Demo(sub, get) {
        const a = useSyncExternalStore(sub, get);
        const b = React.useSyncExternalStore(sub, get);
        const c = React["useSyncExternalStore"](sub, get);
        return [a, b, c];
      }
    `);
    expect(messages).toHaveLength(3);
    for (const msg of messages) {
      expect(msg.message).toContain("getServerSnapshot");
    }
  });

  it("flags explicit undefined, void 0, and null as the 3rd argument", () => {
    const messages = messagesFor(`
      export function Demo(sub, get) {
        const a = useSyncExternalStore(sub, get, undefined);
        const b = useSyncExternalStore(sub, get, void 0);
        const c = React.useSyncExternalStore(sub, get, null);
        return [a, b, c];
      }
    `);
    expect(messages).toHaveLength(3);
    for (const msg of messages) {
      expect(msg.message).toContain("Missing getServerSnapshot");
    }
  });
});
