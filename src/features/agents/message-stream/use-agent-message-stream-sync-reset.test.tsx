import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider, useI18n } from "../../../shared/i18n/i18n";
import { readAgentTimeline } from "../agent-session-commands";
import type {
  AgentStreamEventEnvelope,
  TimelineHistoryItem,
} from "../agent-stream-types";
import { MAX_HIDDEN_BUFFERED_EVENTS } from "./hidden-stream-buffer";
import {
  clearAgentMessageStreamCacheForTest,
  useAgentMessageStream,
} from "./use-agent-message-stream";

type StreamHandler = (envelope: AgentStreamEventEnvelope) => void;

const mocks = vi.hoisted(() => ({
  activeHandlers: new Set<StreamHandler>(),
  lastHandlerBySession: new Map<number, StreamHandler>(),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: () => Promise.resolve(true),
    onFocusChanged: () => Promise.resolve(() => {}),
  }),
}));

vi.mock("./agent-stream-events", () => ({
  subscribeAgentSessionStream: vi.fn(
    (handler: StreamHandler, options?: { sessionId?: number | null }) => {
      mocks.activeHandlers.add(handler);
      if (options?.sessionId != null) {
        mocks.lastHandlerBySession.set(options.sessionId, handler);
      }
      return Promise.resolve(() => {
        mocks.activeHandlers.delete(handler);
      });
    },
  ),
}));

vi.mock("../agent-session-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../agent-session-commands")>();
  return {
    ...actual,
    readAgentTimeline: vi.fn(),
  };
});

const readAgentTimelineMock = vi.mocked(readAgentTimeline);

function wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider initialLocale="zh">{children}</I18nProvider>;
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function historyItem(
  id: string,
  text: string,
  logOffset?: number,
): TimelineHistoryItem {
  return {
    item: {
      type: "assistant_message",
      messageId: id,
      text,
    },
    logOffset,
  };
}

function makeEnvelope(
  projectId: number,
  sessionId: number,
  seq: number,
  text: string,
  logOffset?: number,
): AgentStreamEventEnvelope {
  return {
    projectId,
    sessionId,
    seq,
    epoch: "epoch-sync-reset",
    logOffset,
    event: {
      type: "timeline",
      item: {
        type: "assistant_message",
        messageId: `msg-${sessionId}-${seq}`,
        text,
      },
      seq,
      timestamp: seq,
    },
  };
}

describe("useAgentMessageStream isSyncing 生命周期重置回归", () => {
  beforeEach(() => {
    mocks.activeHandlers.clear();
    mocks.lastHandlerBySession.clear();
    readAgentTimelineMock.mockReset();
    clearAgentMessageStreamCacheForTest();
  });

  afterEach(() => {
    clearAgentMessageStreamCacheForTest();
  });

  it("A -> B -> A 快速切回时旧 replay1 晚到 resolve 不误清 replayingRef", async () => {
    readAgentTimelineMock
      .mockResolvedValueOnce({
        items: [historyItem("a0", "seed-a", 1)],
        effort: null,
        model: null,
        windowEndOffset: 1,
      })
      .mockResolvedValueOnce({
        items: [],
        effort: null,
        model: null,
      });

    const { result, rerender, unmount } = renderHook(
      ({ sessionId, isActive }: { sessionId: number; isActive: boolean }) =>
        useAgentMessageStream({ projectId: 1, sessionId, isActive }),
      {
        wrapper,
        initialProps: { sessionId: 501, isActive: true },
      },
    );

    await waitFor(() => {
      expect(result.current.state.isInitialized).toBe(true);
      expect(mocks.lastHandlerBySession.has(501)).toBe(true);
    });
    const staleHandler501 = mocks.lastHandlerBySession.get(501)!;

    // 切到 B（无 logOffset，后续再切到 B 不触发 replay）
    rerender({ sessionId: 502, isActive: true });
    await waitFor(() => {
      expect(result.current.state.isInitialized).toBe(true);
      expect(mocks.lastHandlerBySession.has(502)).toBe(true);
    });

    // 切回 A 发起 replay1
    const replay1 =
      createDeferred<Awaited<ReturnType<typeof readAgentTimeline>>>();
    readAgentTimelineMock.mockReturnValueOnce(replay1.promise);
    rerender({ sessionId: 501, isActive: true });
    await waitFor(() => {
      expect(result.current.isSyncing).toBe(true);
    });

    // 切回 B 后再迅速切回 A 发起 replay3
    rerender({ sessionId: 502, isActive: true });
    const replay3 =
      createDeferred<Awaited<ReturnType<typeof readAgentTimeline>>>();
    readAgentTimelineMock.mockReturnValueOnce(replay3.promise);
    rerender({ sessionId: 501, isActive: true });
    await waitFor(() => {
      expect(result.current.isSyncing).toBe(true);
    });

    // 旧 replay1 晚到 resolve：用 macrotask 确保 replay1 的 finally 已完整执行
    await act(async () => {
      replay1.resolve({
        items: [historyItem("a1", "stale-replay-1", 2)],
        effort: null,
        model: null,
        windowEndOffset: 2,
      });
      await replay1.promise;
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // 复用 A 首次订阅回调注入 overflow，经 isActive 取消 catchup 触发 syncIsSyncing()，
    // 直接观测 replay3 在途期间 replayingRef 是否被旧 replay1 的 finally 误清。
    const catchupDeferred =
      createDeferred<Awaited<ReturnType<typeof readAgentTimeline>>>();
    readAgentTimelineMock.mockReturnValueOnce(catchupDeferred.promise);
    rerender({ sessionId: 501, isActive: false });
    act(() => {
      for (let i = 0; i <= MAX_HIDDEN_BUFFERED_EVENTS; i += 1) {
        staleHandler501(makeEnvelope(1, 501, 1 + i, `ov-${i}`, 10 + i));
      }
    });
    expect(result.current.hasPendingHiddenSync()).toBe(true);
    rerender({ sessionId: 501, isActive: true });
    expect(readAgentTimelineMock).toHaveBeenCalledTimes(5);
    rerender({ sessionId: 501, isActive: false });

    expect(result.current.isSyncing).toBe(true);

    await act(async () => {
      replay3.resolve({
        items: [historyItem("a3", "fresh-replay-3", 3)],
        effort: null,
        model: null,
        windowEndOffset: 3,
      });
      catchupDeferred.resolve({
        items: [],
        effort: null,
        model: null,
        windowEndOffset: 3,
      });
      await Promise.all([replay3.promise, catchupDeferred.promise]);
    });

    await waitFor(() => {
      expect(result.current.isSyncing).toBe(false);
    });
    expect(result.current.state.entries.some((e) => e.id === "a3")).toBe(true);
    unmount();
  });

  it("runOverflowCatchup 在途时语言切换令 t 变化且走无缓存分支后 isSyncing 恢复为 false", async () => {
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [historyItem("c0", "seed-c", 1)],
      effort: null,
      model: null,
      windowEndOffset: 1,
    });

    const { result, rerender, unmount } = renderHook(
      ({ isActive }: { isActive: boolean }) => {
        const stream = useAgentMessageStream({
          projectId: 1,
          sessionId: 601,
          isActive,
        });
        const { setLocale } = useI18n();
        return { ...stream, setLocale };
      },
      {
        wrapper,
        initialProps: { isActive: true },
      },
    );

    await waitFor(() => {
      expect(result.current.state.isInitialized).toBe(true);
      expect(mocks.lastHandlerBySession.has(601)).toBe(true);
    });

    const catchupDeferred =
      createDeferred<Awaited<ReturnType<typeof readAgentTimeline>>>();
    readAgentTimelineMock.mockReturnValueOnce(catchupDeferred.promise);

    rerender({ isActive: false });
    act(() => {
      for (let i = 0; i <= MAX_HIDDEN_BUFFERED_EVENTS; i += 1) {
        const envelope = makeEnvelope(1, 601, 1 + i, `ov-${i}`, 2 + i);
        for (const handler of [...mocks.activeHandlers]) {
          handler(envelope);
        }
      }
    });
    rerender({ isActive: true });
    expect(result.current.isSyncing).toBe(true);

    // 清空缓存并切换语言令 t 变化：新主 useEffect 走无缓存/无 replay 分支
    clearAgentMessageStreamCacheForTest();
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [historyItem("c1", "after-locale", 2)],
      effort: null,
      model: null,
      windowEndOffset: 2,
    });
    act(() => {
      result.current.setLocale("en");
    });

    expect(result.current.isSyncing).toBe(false);
    await waitFor(() => {
      expect(result.current.state.isInitialized).toBe(true);
    });
    expect(result.current.isSyncing).toBe(false);
    expect(result.current.state.entries.map((e) => e.id)).toEqual(["c1"]);

    await act(async () => {
      catchupDeferred.resolve({
        items: [historyItem("stale", "stale", 999)],
        effort: null,
        model: null,
        windowEndOffset: 999,
      });
      await catchupDeferred.promise;
    });
    expect(result.current.isSyncing).toBe(false);
    unmount();
  });
});
