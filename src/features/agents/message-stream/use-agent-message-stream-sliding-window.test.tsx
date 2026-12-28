import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { readAgentTimeline } from "../agent-session-commands";
import type { AgentStreamEventEnvelope } from "../agent-stream-types";
import {
  clearAgentMessageStreamCacheForTest,
  getCachedSessionState,
  isAgentMessageStreamSubscriptionStaleForTest,
} from "./message-stream-cache";
import { subscribeAgentSessionStream } from "./agent-stream-events";
import { useAgentMessageStream } from "./use-agent-message-stream";

const mocks = vi.hoisted(() => ({
  handler: null as ((envelope: AgentStreamEventEnvelope) => void) | null,
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: () => Promise.resolve(true),
    onFocusChanged: () => Promise.resolve(() => {}),
  }),
}));

vi.mock("./agent-stream-events", () => ({
  subscribeAgentSessionStream: vi.fn(
    (cb: (envelope: AgentStreamEventEnvelope) => void) => {
      mocks.handler = cb;
      return Promise.resolve(() => {
        if (mocks.handler === cb) {
          mocks.handler = null;
        }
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

describe("useAgentMessageStream 双向滑动窗口与 viewScope 隔离", () => {
  beforeEach(() => {
    clearAgentMessageStreamCacheForTest();
    mocks.handler = null;
    readAgentTimelineMock.mockReset();
  });

  it("main 与 subagent 缓存严格隔离并透传 viewScope/subagentId 与新字段", async () => {
    readAgentTimelineMock
      .mockResolvedValueOnce({
        items: [
          {
            logOffset: 100,
            turnId: "t1",
            item: {
              type: "assistant_message",
              messageId: "main-1",
              text: "main-body",
            },
          },
        ],
        effort: null,
        model: "m1",
        windowStartOffset: 50,
        windowEndOffset: 120,
        hasEarlier: true,
        hasLater: true,
        logSizeBytes: 2048,
        reasoningOmitted: true,
        subagentSummaries: [
          {
            subagentId: "sub-a",
            status: "running",
            latestSummary: "pnpm test",
            startedAtMs: 1000,
            endedAtMs: null,
            lastActivityOrder: 5,
          },
        ],
      })
      .mockResolvedValueOnce({
        items: [
          {
            logOffset: 200,
            turnId: "t1",
            item: {
              type: "assistant_message",
              messageId: "sub-1",
              subagentId: "sub-a",
              text: "sub-body",
            },
          },
        ],
        effort: null,
        model: "m1",
        windowStartOffset: 150,
        windowEndOffset: 220,
        hasEarlier: false,
        hasLater: false,
        logSizeBytes: 2048,
        reasoningOmitted: false,
      });

    const { result, rerender } = renderHook(
      ({
        viewScope,
        subagentId,
      }: {
        viewScope: "main" | "subagent";
        subagentId?: string | null;
      }) =>
        useAgentMessageStream({
          projectId: 1,
          sessionId: 42,
          viewScope,
          subagentId,
        }),
      {
        initialProps: {
          viewScope: "main" as "main" | "subagent",
          subagentId: null as string | null,
        },
        wrapper,
      },
    );

    await waitFor(() => {
      expect(result.current.state.isInitialized).toBe(true);
    });

    expect(readAgentTimelineMock).toHaveBeenNthCalledWith(1, {
      projectId: 1,
      sessionId: 42,
      viewScope: "main",
    });
    expect(result.current.state.hasLaterHistory).toBe(true);
    expect(result.current.state.latestLogOffset).toBe(120);
    expect(result.current.state.logSizeBytes).toBe(2048);
    expect(result.current.state.reasoningOmitted).toBe(true);
    expect(result.current.state.subagents).toEqual([
      expect.objectContaining({
        id: "sub-a",
        status: "running",
        latestSummary: "pnpm test",
      }),
    ]);

    rerender({ viewScope: "subagent", subagentId: "sub-a" });

    await waitFor(() => {
      expect(result.current.state.viewScope).toBe("subagent");
    });

    expect(readAgentTimelineMock).toHaveBeenNthCalledWith(2, {
      projectId: 1,
      sessionId: 42,
      viewScope: "subagent",
      subagentId: "sub-a",
    });
    expect(
      result.current.state.entries
        .filter((e) => e.kind !== "turn_boundary")
        .map((e) => e.id),
    ).toEqual(["sub-a:sub-1"]);
    expect(
      getCachedSessionState(1, 42, "main", null)
        ?.state.entries.filter((e) => e.kind !== "turn_boundary")
        .map((e) => e.id),
    ).toEqual(["main-1"]);
    expect(
      getCachedSessionState(1, 42, "subagent", "sub-a")
        ?.state.entries.filter((e) => e.kind !== "turn_boundary")
        .map((e) => e.id),
    ).toEqual(["sub-a:sub-1"]);
  });

  it("loadEarlier 透传 viewScope/subagentId 与 hasLater/logSizeBytes/reasoningOmitted，loadLater 与 jumpToLatest 正常工作", async () => {
    readAgentTimelineMock
      .mockResolvedValueOnce({
        items: [
          {
            logOffset: 500,
            turnId: "t1",
            item: {
              type: "assistant_message",
              messageId: "m-500",
              text: "mid",
            },
          },
        ],
        effort: null,
        model: null,
        windowStartOffset: 500,
        windowEndOffset: 550,
        hasEarlier: true,
        hasLater: true,
        logSizeBytes: 4096,
      })
      .mockResolvedValueOnce({
        items: [
          {
            logOffset: 100,
            turnId: "t1",
            item: {
              type: "assistant_message",
              messageId: "m-100",
              text: "old",
            },
          },
        ],
        effort: null,
        model: null,
        windowStartOffset: 100,
        windowEndOffset: 499,
        hasEarlier: false,
        hasLater: true,
        logSizeBytes: 4096,
        reasoningOmitted: true,
      })
      .mockResolvedValueOnce({
        items: [
          {
            logOffset: 700,
            turnId: "t1",
            item: {
              type: "assistant_message",
              messageId: "m-700",
              text: "newer",
            },
          },
        ],
        effort: null,
        model: null,
        windowStartOffset: 500,
        windowEndOffset: 750,
        hasEarlier: true,
        hasLater: true,
        logSizeBytes: 4096,
      })
      .mockResolvedValueOnce({
        items: [
          {
            logOffset: 900,
            turnId: "t1",
            item: {
              type: "assistant_message",
              messageId: "m-900",
              text: "latest",
            },
          },
        ],
        effort: null,
        model: null,
        windowStartOffset: 800,
        windowEndOffset: 950,
        hasEarlier: true,
        hasLater: false,
        logSizeBytes: 4096,
      });

    const { result } = renderHook(
      () =>
        useAgentMessageStream({
          projectId: 1,
          sessionId: 77,
          viewScope: "main",
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.state.isInitialized).toBe(true);
    });

    await act(async () => {
      result.current.loadEarlier();
      await Promise.resolve();
    });
    expect(readAgentTimelineMock).toHaveBeenNthCalledWith(2, {
      projectId: 1,
      sessionId: 77,
      beforeLogOffset: 500,
      viewScope: "main",
    });
    expect(result.current.state.reasoningOmitted).toBe(true);
    expect(result.current.state.hasLaterHistory).toBe(true);

    await act(async () => {
      result.current.loadLater();
      await Promise.resolve();
    });
    expect(readAgentTimelineMock).toHaveBeenNthCalledWith(3, {
      projectId: 1,
      sessionId: 77,
      afterLogOffset: 550,
      viewScope: "main",
    });
    expect(result.current.state.entries.map((e) => e.id)).toContain("m-700");

    await act(async () => {
      result.current.jumpToLatest();
      await Promise.resolve();
    });
    expect(readAgentTimelineMock).toHaveBeenNthCalledWith(4, {
      projectId: 1,
      sessionId: 77,
      viewScope: "main",
    });
    expect(result.current.state.hasLaterHistory).toBe(false);
    expect(
      result.current.state.entries
        .filter((e) => e.kind !== "turn_boundary")
        .map((e) => e.id),
    ).toEqual(["m-900"]);
  });

  it("缓存恢复、readOnly 作废缓存、事件过滤、隐藏态缓冲与订阅失败标记均按复合键隔离", async () => {
    const subscribeMock = vi.mocked(subscribeAgentSessionStream);
    readAgentTimelineMock.mockResolvedValue({
      items: [
        {
          logOffset: 100,
          turnId: "t1",
          item: {
            type: "assistant_message",
            messageId: "m-1",
            text: "hello",
          },
        },
      ],
      effort: null,
      model: null,
      windowStartOffset: 100,
      windowEndOffset: 120,
      hasEarlier: true,
    });

    const { result, rerender, unmount } = renderHook(
      ({ readOnly, isActive }: { readOnly: boolean; isActive: boolean }) =>
        useAgentMessageStream({
          projectId: 1,
          sessionId: 55,
          viewScope: "main",
          readOnly,
          isActive,
        }),
      { initialProps: { readOnly: false, isActive: true }, wrapper },
    );

    await waitFor(() => {
      expect(result.current.state.isInitialized).toBe(true);
    });
    expect(mocks.handler).not.toBeNull();

    // 异 projectId 事件被忽略。
    act(() => {
      mocks.handler?.({
        projectId: 999,
        sessionId: 55,
        seq: 1,
        epoch: "e1",
        event: {
          type: "timeline",
          seq: 1,
          timestamp: 1,
          item: {
            type: "assistant_message",
            messageId: "wrong-proj",
            text: "nope",
          },
        },
      });
    });

    // 同 projectId/sessionId 隐藏态事件暂存缓冲，不立即入流。
    rerender({ readOnly: false, isActive: false });
    act(() => {
      mocks.handler?.({
        projectId: 1,
        sessionId: 55,
        seq: 2,
        epoch: "e1",
        event: {
          type: "timeline",
          seq: 2,
          timestamp: 2,
          item: {
            type: "assistant_message",
            messageId: "hidden-msg",
            text: "buffered",
          },
        },
      });
    });

    // 从运行态切到 readOnly 归档态作废旧缓存并重读，且跳过订阅。
    rerender({ readOnly: true, isActive: true });
    await waitFor(() => {
      expect(readAgentTimelineMock).toHaveBeenCalledTimes(2);
      expect(result.current.state.readOnly).toBe(true);
      expect(result.current.state.isInitialized).toBe(true);
      expect(getCachedSessionState(1, 55, "main", null)?.readOnly).toBe(true);
    });
    const cachedBeforeUnmount = getCachedSessionState(1, 55, "main", null);
    expect(cachedBeforeUnmount?.state.isInitialized).toBe(true);
    expect(cachedBeforeUnmount?.readOnly).toBe(true);
    unmount();

    // 再次以 readOnly=true 进入应命中只读缓存且不发起新订阅。
    const callsBeforeRestore = subscribeMock.mock.calls.length;
    const restored = renderHook(
      () =>
        useAgentMessageStream({
          projectId: 1,
          sessionId: 55,
          viewScope: "main",
          readOnly: true,
        }),
      { wrapper },
    );
    await waitFor(() => {
      expect(restored.result.current.state.isInitialized).toBe(true);
    });
    expect(readAgentTimelineMock).toHaveBeenCalledTimes(2);
    expect(subscribeMock.mock.calls.length).toBe(callsBeforeRestore);
    restored.unmount();

    // 订阅在途时卸载，resolve 后应主动调用 unlisten 防止泄漏。
    const unlistenSpy = vi.fn();
    let resolveSub!: (fn: () => void) => void;
    subscribeMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSub = resolve;
        }),
    );
    const disposedHook = renderHook(
      () =>
        useAgentMessageStream({
          projectId: 3,
          sessionId: 77,
          viewScope: "main",
        }),
      { wrapper },
    );
    await waitFor(() => {
      expect(subscribeMock).toHaveBeenCalledTimes(
        subscribeMock.mock.calls.length,
      );
      expect(resolveSub).toBeDefined();
    });
    disposedHook.unmount();
    await act(async () => {
      resolveSub(unlistenSpy);
      await Promise.resolve();
    });
    expect(unlistenSpy).toHaveBeenCalledTimes(1);

    // 订阅失败时按复合键标记 stale。
    subscribeMock.mockRejectedValueOnce(new Error("sub-fail"));
    const staleHook = renderHook(
      () =>
        useAgentMessageStream({
          projectId: 2,
          sessionId: 66,
          viewScope: "subagent",
          subagentId: "   ",
        }),
      { wrapper },
    );
    await waitFor(() => {
      expect(
        isAgentMessageStreamSubscriptionStaleForTest(2, 66, "subagent", "   "),
      ).toBe(true);
    });
    staleHook.unmount();
  });

  it("loadEarlier 在当前窗口尚无 latestLogOffset 时采纳旧页 windowEndOffset", async () => {
    readAgentTimelineMock
      .mockResolvedValueOnce({
        items: [
          {
            turnId: "t1",
            item: {
              type: "assistant_message",
              messageId: "m-no-offset",
              text: "no-offset",
            },
          },
        ],
        effort: null,
        model: null,
        windowStartOffset: 500,
        windowEndOffset: null,
        hasEarlier: true,
      })
      .mockResolvedValueOnce({
        items: [
          {
            logOffset: 100,
            turnId: "t1",
            item: {
              type: "assistant_message",
              messageId: "m-old",
              text: "old",
            },
          },
        ],
        effort: null,
        model: null,
        windowStartOffset: 100,
        windowEndOffset: 420,
        hasEarlier: false,
      });

    const { result } = renderHook(
      () =>
        useAgentMessageStream({
          projectId: 1,
          sessionId: 88,
          viewScope: "main",
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.state.isInitialized).toBe(true);
    });
    expect(result.current.state.latestLogOffset).toBeNull();

    await act(async () => {
      result.current.loadEarlier();
      await Promise.resolve();
    });
    expect(result.current.state.latestLogOffset).toBe(420);
  });

  it("startWindowStreamSession 在 flush 期间切为 !isActive 与追平态时分流至对应缓冲", async () => {
    const { startWindowStreamSession } = await import("./stream-window-sync");
    const { createHiddenStreamBuffer } = await import("./hidden-stream-buffer");
    const { createInitialState } = await import("./message-stream-reducer");

    let active = true;
    let catchingUp = false;
    const flushRef: { current: (() => void) | null } = { current: null };
    const hiddenBuffer = createHiddenStreamBuffer();
    const pushCatchupEvent = vi.fn();
    const dispatch = vi.fn();
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [],
      effort: null,
      model: null,
      windowEndOffset: 10,
    });

    const cleanup = startWindowStreamSession({
      target: {
        projectId: 9,
        sessionId: 99,
        readOnly: false,
        viewScope: "main",
        subagentId: null,
      },
      previous: {
        projectId: 9,
        sessionId: 99,
        readOnly: false,
        viewScope: "main",
        subagentId: null,
      },
      previousState: createInitialState(),
      dispatch,
      advanceLogOffset: vi.fn(),
      getFallbackOffset: () => undefined,
      isWindowFocused: () => true,
      isActive: () => active,
      isCatchingUp: () => catchingUp,
      pushCatchupEvent,
      hiddenBuffer,
      setFlushNow: (fn) => {
        flushRef.current = fn;
      },
      setReplaying: vi.fn(),
      onSyncNeeded: vi.fn(),
      onSessionBound: vi.fn(),
      formatError: String,
    });

    await waitFor(() => {
      expect(mocks.handler).not.toBeNull();
    });

    // 先推入一条实时事件至 flusher，然后在 flush 执行前切为 !isActive。
    mocks.handler?.({
      projectId: 9,
      sessionId: 99,
      seq: 1,
      epoch: "e1",
      event: {
        type: "timeline",
        seq: 1,
        timestamp: 1,
        item: { type: "assistant_message", messageId: "m1", text: "t1" },
      },
    });
    active = false;
    flushRef.current?.();
    expect(hiddenBuffer.events).toHaveLength(1);

    // 切回 active 且处于 catchingUp 时事件进入 catchupQueue。
    active = true;
    catchingUp = true;
    mocks.handler?.({
      projectId: 9,
      sessionId: 99,
      seq: 2,
      epoch: "e1",
      event: {
        type: "timeline",
        seq: 2,
        timestamp: 2,
        item: { type: "assistant_message", messageId: "m2", text: "t2" },
      },
    });
    expect(pushCatchupEvent).toHaveBeenCalledTimes(1);
    cleanup();
  });

  const makeTimeline = (messageId: string, logOffset: number) => ({
    items: [
      {
        logOffset,
        turnId: "t1",
        item: {
          type: "assistant_message" as const,
          messageId,
          text: messageId,
        },
      },
    ],
    effort: null,
    model: null,
    windowStartOffset: logOffset,
    windowEndOffset: logOffset + 20,
    hasEarlier: false,
  });

  it.each([
    {
      label: "仅改 sessionId 时隔离旧缓存并全量重读",
      initial: {
        projectId: 1,
        sessionId: 42,
        viewScope: "main" as const,
        subagentId: null as string | null,
      },
      next: {
        projectId: 1,
        sessionId: 43,
        viewScope: "main" as const,
        subagentId: null as string | null,
      },
      expectedNextCall: { projectId: 1, sessionId: 43, viewScope: "main" },
      expectedEntryId: "new-msg",
    },
    {
      label: "仅改 projectId 时隔离旧缓存并全量重读",
      initial: {
        projectId: 1,
        sessionId: 42,
        viewScope: "main" as const,
        subagentId: null as string | null,
      },
      next: {
        projectId: 2,
        sessionId: 42,
        viewScope: "main" as const,
        subagentId: null as string | null,
      },
      expectedNextCall: { projectId: 2, sessionId: 42, viewScope: "main" },
      expectedEntryId: "new-msg",
    },
    {
      label: "仅改 viewScope 时隔离旧缓存并全量重读",
      initial: {
        projectId: 1,
        sessionId: 42,
        viewScope: "main" as const,
        subagentId: null as string | null,
      },
      next: {
        projectId: 1,
        sessionId: 42,
        viewScope: "all" as const,
        subagentId: null as string | null,
      },
      expectedNextCall: { projectId: 1, sessionId: 42 },
      expectedEntryId: "new-msg",
    },
    {
      label: "仅改 subagentId 时隔离旧缓存并全量重读",
      initial: {
        projectId: 1,
        sessionId: 42,
        viewScope: "subagent" as const,
        subagentId: "sub-a" as string | null,
      },
      next: {
        projectId: 1,
        sessionId: 42,
        viewScope: "subagent" as const,
        subagentId: "sub-b" as string | null,
      },
      expectedNextCall: {
        projectId: 1,
        sessionId: 42,
        viewScope: "subagent",
        subagentId: "sub-b",
      },
      expectedEntryId: "new-msg",
    },
  ])("$label", async ({ initial, next, expectedNextCall, expectedEntryId }) => {
    let resolveNext!: (value: ReturnType<typeof makeTimeline>) => void;
    readAgentTimelineMock
      .mockResolvedValueOnce(makeTimeline("old-msg", 100))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveNext = resolve;
          }),
      );

    type SwitchProps = {
      projectId: number;
      sessionId: number;
      viewScope: "all" | "main" | "subagent";
      subagentId: string | null;
    };
    const { result, rerender } = renderHook<
      ReturnType<typeof useAgentMessageStream>,
      SwitchProps
    >((props) => useAgentMessageStream(props), {
      initialProps: initial,
      wrapper,
    });

    await waitFor(() => {
      expect(result.current.state.isInitialized).toBe(true);
    });

    rerender(next);

    expect(
      getCachedSessionState(
        next.projectId,
        next.sessionId,
        next.viewScope,
        next.subagentId,
      ),
    ).toBeUndefined();
    expect(result.current.state.isInitialized).toBe(false);
    expect(readAgentTimelineMock).toHaveBeenNthCalledWith(2, expectedNextCall);

    await act(async () => {
      resolveNext(makeTimeline("new-msg", 200));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(result.current.state.isInitialized).toBe(true);
    });

    expect(
      result.current.state.entries
        .filter((e) => e.kind !== "turn_boundary")
        .map((e) => e.id),
    ).toEqual([expectedEntryId]);
    expect(
      getCachedSessionState(
        initial.projectId,
        initial.sessionId,
        initial.viewScope,
        initial.subagentId,
      )
        ?.state.entries.filter((e) => e.kind !== "turn_boundary")
        .map((e) => e.id),
    ).toEqual(["old-msg"]);
  });

  it("viewScope=subagent 时 subagentId 从省略变为 null 不触发重置与二次 readAgentTimeline", async () => {
    readAgentTimelineMock.mockResolvedValue(makeTimeline("sub-default-1", 100));

    const { result, rerender } = renderHook(
      ({ subagentId }: { subagentId?: string | null }) =>
        useAgentMessageStream({
          projectId: 1,
          sessionId: 42,
          viewScope: "subagent",
          ...(subagentId === undefined ? {} : { subagentId }),
        }),
      {
        initialProps: { subagentId: undefined as string | null | undefined },
        wrapper,
      },
    );

    await waitFor(() => {
      expect(result.current.state.isInitialized).toBe(true);
    });
    expect(readAgentTimelineMock).toHaveBeenCalledTimes(1);
    expect(readAgentTimelineMock).toHaveBeenNthCalledWith(1, {
      projectId: 1,
      sessionId: 42,
      viewScope: "subagent",
    });

    rerender({ subagentId: null });

    expect(result.current.state.isInitialized).toBe(true);
    expect(readAgentTimelineMock).toHaveBeenCalledTimes(1);
    expect(
      result.current.state.entries
        .filter((e) => e.kind !== "turn_boundary")
        .map((e) => e.id),
    ).toEqual(["sub-default-1"]);
  });
});
