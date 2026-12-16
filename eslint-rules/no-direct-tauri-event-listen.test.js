import { Linter } from "eslint";
import { describe, expect, it } from "vitest";

import rule from "./no-direct-tauri-event-listen.js";

const linter = new Linter({ configType: "flat" });

const config = [
  {
    plugins: {
      local: {
        rules: {
          "no-direct-tauri-event-listen": rule,
        },
      },
    },
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
    },
    rules: {
      "local/no-direct-tauri-event-listen": "error",
    },
  },
];

function messagesFor(code) {
  return linter.verify(code, config);
}

describe("no-direct-tauri-event-listen rule", () => {
  it("allows emit, unrelated imports, and shared bus wrappers", () => {
    expect(
      messagesFor(`
        import { emit } from "@tauri-apps/api/event";
        import * as tauriEvent from "@tauri-apps/api/event";
        import { subscribeSharedTauriEvent } from "../shared/tauri-event/shared-tauri-event-bus";
        export function send(e) {
          void tauriEvent.emit("ping", {});
          void emit("pong", {});
          return [e, subscribeSharedTauriEvent];
        }
      `),
    ).toEqual([]);
  });

  it("flags named, aliased, and namespace listen imports from @tauri-apps/api/event", () => {
    const messages = messagesFor(`
      import { listen, listen as rawListen } from "@tauri-apps/api/event";
      import * as ev from "@tauri-apps/api/event";
      export function bad() {
        void listen("a", () => {});
        void rawListen("b", () => {});
        void ev.listen("c", () => {});
        return ev["listen"]("d", () => {});
      }
    `);
    expect(messages).toHaveLength(4);
    for (const msg of messages) {
      expect(msg.message).toContain("shared-tauri-event-bus");
    }
  });
});
