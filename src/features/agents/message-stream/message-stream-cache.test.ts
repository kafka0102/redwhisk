import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearSessionWorkspaceCacheForTest,
  syncProtectedSessionWorkspaceIds,
} from "../session-workspace/session-workspace-cache-store";
import {
  clearAgentMessageStreamCacheForTest,
  getCachedSessionState,
  syncProtectedMessageStreamSessionIds,
  updateCachedSessionState,
} from "./message-stream-cache";
import { createInitialState } from "./message-stream-reducer";
import type { MessageStreamState } from "./message-stream-types";

function makeState(tag: string): MessageStreamState {
  return {
    ...createInitialState(),
    isInitialized: true,
    entries: [
      {
        id: `entry-${tag}`,
        kind: "assistant_message",
        item: {
          type: "assistant_message",
          text: tag,
        },
      },
    ],
  };
}

describe("message-stream-cache LRU 与保活池保护集", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    clearAgentMessageStreamCacheForTest();
    clearSessionWorkspaceCacheForTest();
  });

  afterEach(() => {
    clearAgentMessageStreamCacheForTest();
    clearSessionWorkspaceCacheForTest();
    vi.useRealTimers();
  });

  it("保持上限 8，未刷新且未保护时淘汰最旧项", () => {
    for (let sessionId = 1; sessionId <= 9; sessionId += 1) {
      vi.setSystemTime(sessionId * 1_000);
      updateCachedSessionState(1, sessionId, makeState(`s${sessionId}`), false);
    }

    expect(getCachedSessionState(1, 1)).toBeUndefined();
    for (let sessionId = 2; sessionId <= 9; sessionId += 1) {
      expect(getCachedSessionState(1, sessionId)).toBeDefined();
    }
  });

  it("getCachedSessionState 读命中刷新 lastAccessTime，避免最常读会话被误逐", () => {
    for (let sessionId = 1; sessionId <= 8; sessionId += 1) {
      vi.setSystemTime(sessionId * 1_000);
      updateCachedSessionState(1, sessionId, makeState(`s${sessionId}`), false);
    }

    vi.setSystemTime(20_000);
    const hit = getCachedSessionState(1, 1);
    expect(hit?.lastAccessTime).toBe(20_000);

    vi.setSystemTime(21_000);
    updateCachedSessionState(1, 9, makeState("s9"), false);

    expect(getCachedSessionState(1, 1)).toBeDefined();
    expect(getCachedSessionState(1, 2)).toBeUndefined();
    expect(getCachedSessionState(1, 9)).toBeDefined();
  });

  it("保护集（activeSessionId 与 keptAliveSessionIds）免疫淘汰并按最旧未受保护项驱逐", () => {
    for (let sessionId = 1; sessionId <= 8; sessionId += 1) {
      vi.setSystemTime(sessionId * 1_000);
      updateCachedSessionState(1, sessionId, makeState(`s${sessionId}`), false);
    }

    syncProtectedMessageStreamSessionIds(1, [2]);

    vi.setSystemTime(10_000);
    updateCachedSessionState(1, 9, makeState("s9"), false);

    expect(getCachedSessionState(1, 1)).toBeDefined();
    expect(getCachedSessionState(1, 2)).toBeDefined();
    expect(getCachedSessionState(1, 3)).toBeUndefined();
    expect(getCachedSessionState(1, 9)).toBeDefined();
  });

  it("保护判定按 sessionId 精确匹配，不会误将 projectId 当作保护命中", () => {
    vi.setSystemTime(1_000);
    updateCachedSessionState(1, 20, makeState("p1-s20"), false);
    vi.setSystemTime(2_000);
    updateCachedSessionState(2, 1, makeState("p2-s1"), false);
    for (let sessionId = 30; sessionId <= 35; sessionId += 1) {
      vi.setSystemTime(sessionId * 1_000);
      updateCachedSessionState(
        3,
        sessionId,
        makeState(`p3-s${sessionId}`),
        false,
      );
    }

    syncProtectedMessageStreamSessionIds(1, []);

    vi.setSystemTime(40_000);
    updateCachedSessionState(4, 99, makeState("p4-s99"), false);

    expect(getCachedSessionState(1, 20)).toBeUndefined();
    expect(getCachedSessionState(2, 1)).toBeDefined();
    expect(getCachedSessionState(4, 99)).toBeDefined();
  });

  it("全部缓存项都在保护集内时回退淘汰全局最旧项", () => {
    for (let sessionId = 1; sessionId <= 8; sessionId += 1) {
      vi.setSystemTime(sessionId * 1_000);
      updateCachedSessionState(1, sessionId, makeState(`s${sessionId}`), false);
    }

    syncProtectedMessageStreamSessionIds(1, [2, 3, 4, 5, 6, 7, 8]);

    vi.setSystemTime(10_000);
    updateCachedSessionState(1, 9, makeState("s9"), false);

    expect(getCachedSessionState(1, 1)).toBeUndefined();
    for (let sessionId = 2; sessionId <= 9; sessionId += 1) {
      expect(getCachedSessionState(1, sessionId)).toBeDefined();
    }
  });

  it("syncProtectedSessionWorkspaceIds 单行联动同步消息流保护集", () => {
    for (let sessionId = 1; sessionId <= 8; sessionId += 1) {
      vi.setSystemTime(sessionId * 1_000);
      updateCachedSessionState(1, sessionId, makeState(`s${sessionId}`), false);
    }

    syncProtectedSessionWorkspaceIds(1, [2]);

    vi.setSystemTime(10_000);
    updateCachedSessionState(1, 9, makeState("s9"), false);

    expect(getCachedSessionState(1, 1)).toBeDefined();
    expect(getCachedSessionState(1, 2)).toBeDefined();
    expect(getCachedSessionState(1, 3)).toBeUndefined();
  });

  it("clearAgentMessageStreamCacheForTest 同步清空保护集", () => {
    syncProtectedMessageStreamSessionIds(1, [2]);
    clearAgentMessageStreamCacheForTest();

    for (let sessionId = 1; sessionId <= 10; sessionId += 1) {
      vi.setSystemTime(sessionId * 1_000);
      updateCachedSessionState(1, sessionId, makeState(`s${sessionId}`), false);
    }

    expect(getCachedSessionState(1, 1)).toBeUndefined();
    expect(getCachedSessionState(1, 2)).toBeUndefined();
    expect(getCachedSessionState(1, 3)).toBeDefined();
    expect(getCachedSessionState(1, 10)).toBeDefined();
  });
});
