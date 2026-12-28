import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearAgentMessageStreamCacheForTest,
  clearSubscriptionStale,
  coveredLogOffset,
  deleteCachedSessionState,
  deleteCachedSessionStatesForSession,
  getCachedSessionState,
  isAgentMessageStreamSubscriptionStaleForTest,
  markSubscriptionStale,
  rememberLogOffset,
  syncProtectedMessageStreamSessionIds,
  updateCachedSessionState,
} from "./message-stream-cache";
import { MAX_TOTAL_CACHE_BYTES } from "./message-stream-memory";
import { createInitialState } from "./message-stream-reducer";
import type { MessageStreamState } from "./message-stream-types";

function makeSizedState(
  tag: string,
  estimatedMemoryBytes?: number,
  latestLogOffset?: number | null,
): MessageStreamState {
  return {
    ...createInitialState(),
    isInitialized: true,
    estimatedMemoryBytes,
    latestLogOffset,
    entries: [
      {
        id: `entry-${tag}`,
        kind: "assistant_message",
        logOffset: 100,
        item: { type: "assistant_message", text: tag },
      },
    ],
  };
}

describe("message-stream-cache 复合键、字节硬上限与 O(1) offset", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    clearAgentMessageStreamCacheForTest();
  });

  afterEach(() => {
    clearAgentMessageStreamCacheForTest();
    vi.useRealTimers();
  });

  it("按 projectId:sessionId:viewScope:subagentId 隔离缓存并支持缺省兼容", () => {
    updateCachedSessionState(1, 42, makeSizedState("all"), false);
    updateCachedSessionState(1, 42, makeSizedState("main"), false, "main");
    updateCachedSessionState(
      1,
      42,
      makeSizedState("sub-a"),
      false,
      "subagent",
      "sub-a",
    );
    updateCachedSessionState(
      1,
      42,
      makeSizedState("sub-b"),
      false,
      "subagent",
      "sub-b",
    );

    expect(getCachedSessionState(1, 42)?.state.entries[0].id).toBe("entry-all");
    expect(getCachedSessionState(1, 42, "all", "")?.state.entries[0].id).toBe(
      "entry-all",
    );
    expect(getCachedSessionState(1, 42, "main")?.state.entries[0].id).toBe(
      "entry-main",
    );
    expect(
      getCachedSessionState(1, 42, "subagent", "sub-a")?.state.entries[0].id,
    ).toBe("entry-sub-a");
    expect(
      getCachedSessionState(1, 42, "subagent", "sub-b")?.state.entries[0].id,
    ).toBe("entry-sub-b");
  });

  it("deleteCachedSessionStatesForSession 一次清除该会话全部 viewScope/subagentId 缓存且不影响其他会话", () => {
    updateCachedSessionState(1, 42, makeSizedState("all"), false);
    updateCachedSessionState(1, 42, makeSizedState("main"), false, "main");
    updateCachedSessionState(
      1,
      42,
      makeSizedState("sub-a"),
      false,
      "subagent",
      "sub-a",
    );
    markSubscriptionStale(1, 42, "main");
    updateCachedSessionState(1, 420, makeSizedState("other"), false, "main");

    deleteCachedSessionStatesForSession(1, 42);

    expect(getCachedSessionState(1, 42)).toBeUndefined();
    expect(getCachedSessionState(1, 42, "main")).toBeUndefined();
    expect(getCachedSessionState(1, 42, "subagent", "sub-a")).toBeUndefined();
    expect(getCachedSessionState(1, 420, "main")).toBeDefined();
  });

  it("总字节超过 32 MiB 时按 LRU 优先驱逐非保护会话且永不驱逐刚写入的当前 key", () => {
    const tenMiB = 10 * 1024 * 1024;
    syncProtectedMessageStreamSessionIds(1, []);

    vi.setSystemTime(1_000);
    updateCachedSessionState(1, 1, makeSizedState("s1", tenMiB), false, "main");
    vi.setSystemTime(2_000);
    updateCachedSessionState(1, 2, makeSizedState("s2", tenMiB), false, "main");
    vi.setSystemTime(3_000);
    updateCachedSessionState(1, 3, makeSizedState("s3", tenMiB), false, "main");
    // 写入 s4 后总计 40 MiB > 32 MiB：s1 受保护，必须优先驱逐最旧未保护 s2
    vi.setSystemTime(4_000);
    updateCachedSessionState(1, 4, makeSizedState("s4", tenMiB), false, "main");

    expect(getCachedSessionState(1, 1, "main")).toBeDefined();
    expect(getCachedSessionState(1, 2, "main")).toBeUndefined();
    expect(getCachedSessionState(1, 3, "main")).toBeDefined();
    expect(getCachedSessionState(1, 4, "main")).toBeDefined();

    // 单条超大（> 32 MiB）写入时驱逐其它条目，永不驱逐刚写入的当前 key
    vi.setSystemTime(5_000);
    updateCachedSessionState(
      1,
      5,
      makeSizedState("huge", MAX_TOTAL_CACHE_BYTES + 1024),
      false,
      "main",
    );
    expect(getCachedSessionState(1, 5, "main")).toBeDefined();
    expect(getCachedSessionState(1, 1, "main")).toBeUndefined();
    expect(getCachedSessionState(1, 3, "main")).toBeUndefined();
    expect(getCachedSessionState(1, 4, "main")).toBeUndefined();
  });

  it("coveredLogOffset 优先 O(1) 返回 state.latestLogOffset，缺省时回退扫描 entries", () => {
    const withCachedOffset = makeSizedState("fast", 100, 9999);
    expect(coveredLogOffset(withCachedOffset)).toBe(9999);

    const withoutCachedOffset = makeSizedState("fallback", 100, null);
    expect(coveredLogOffset(withoutCachedOffset)).toBe(100);
  });

  it("deleteCachedSessionState / mark / clear / rememberLogOffset 支持复合键与缺省参数", () => {
    updateCachedSessionState(1, 7, makeSizedState("default"), false);
    markSubscriptionStale(1, 7);
    expect(isAgentMessageStreamSubscriptionStaleForTest(1, 7)).toBe(true);
    clearSubscriptionStale(1, 7);
    expect(isAgentMessageStreamSubscriptionStaleForTest(1, 7)).toBe(false);
    rememberLogOffset(1, 7, 555);
    expect(getCachedSessionState(1, 7)?.logOffset).toBe(555);
    deleteCachedSessionState(1, 7);
    expect(getCachedSessionState(1, 7)).toBeUndefined();
  });

  it("总字节未超 32 MiB 但超过 8 个槽位时仍按 LRU 驱逐最旧项", () => {
    for (let sessionId = 1; sessionId <= 9; sessionId += 1) {
      vi.setSystemTime(sessionId * 1_000);
      updateCachedSessionState(
        1,
        sessionId,
        makeSizedState(`s${sessionId}`, 100),
        false,
        "main",
      );
    }
    expect(getCachedSessionState(1, 1, "main")).toBeUndefined();
    expect(getCachedSessionState(1, 2, "main")).toBeDefined();
    expect(getCachedSessionState(1, 9, "main")).toBeDefined();
  });
});
