import { describe, expect, it } from "vitest";

import {
  MAX_NOTIFIED_KEYS,
  recordNotifiedKey,
} from "./use-agent-session-notifications";

describe("recordNotifiedKey 有界去重集合", () => {
  it("首次写入返回 true，重复键返回 false", () => {
    const keys = new Set<string>();

    expect(recordNotifiedKey(keys, "turn-1")).toBe(true);
    expect(recordNotifiedKey(keys, "turn-1")).toBe(false);
    expect(keys.size).toBe(1);
  });

  it("超过上限时淘汰最旧键、保留最新键，并允许已淘汰键重新记录", () => {
    expect(MAX_NOTIFIED_KEYS).toBe(500);
    const keys = new Set<string>();

    for (let i = 0; i < MAX_NOTIFIED_KEYS; i += 1) {
      expect(recordNotifiedKey(keys, `key-${i}`)).toBe(true);
    }
    expect(keys.size).toBe(MAX_NOTIFIED_KEYS);
    expect(keys.has("key-0")).toBe(true);

    // 写入第 501 个键后应淘汰最旧的 key-0。
    expect(recordNotifiedKey(keys, `key-${MAX_NOTIFIED_KEYS}`)).toBe(true);
    expect(keys.size).toBe(MAX_NOTIFIED_KEYS);
    expect(keys.has("key-0")).toBe(false);
    expect(keys.has("key-1")).toBe(true);
    expect(keys.has(`key-${MAX_NOTIFIED_KEYS}`)).toBe(true);

    // 已淘汰键允许重新记录，并进一步淘汰 key-1。
    expect(recordNotifiedKey(keys, "key-0")).toBe(true);
    expect(keys.size).toBe(MAX_NOTIFIED_KEYS);
    expect(keys.has("key-0")).toBe(true);
    expect(keys.has("key-1")).toBe(false);
  });

  it("自定义上限裁剪多余既有键", () => {
    const keys = new Set<string>(["a", "b", "c", "d"]);

    expect(recordNotifiedKey(keys, "e", 2)).toBe(true);
    expect([...keys]).toEqual(["d", "e"]);
  });
});
