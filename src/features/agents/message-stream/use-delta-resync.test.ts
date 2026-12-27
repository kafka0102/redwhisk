import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readAgentTimeline } from "../agent-session-commands";
import type { MessageStreamAction } from "./message-stream-types";
import { DELTA_RESYNC_THROTTLE_MS, useDeltaResync } from "./use-delta-resync";

vi.mock("../agent-session-commands", () => ({
  readAgentTimeline: vi.fn(),
}));

const readAgentTimelineMock = vi.mocked(readAgentTimeline);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("useDeltaResync", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    readAgentTimelineMock.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("needsDeltaResync 为 true 时触发全量 readAgentTimeline 并派发 HYDRATE，受 readOnly/isActive 门控", async () => {
    const dispatch = vi.fn<(action: MessageStreamAction) => void>();
    const advanceLogOffset = vi.fn();
    const setReplaying = vi.fn();
    const lastOffsetRef = { current: 120 as number | undefined };

    readAgentTimelineMock.mockResolvedValue({
      items: [
        {
          item: { type: "assistant_message", messageId: "m1", text: "ok" },
          logOffset: 200,
        },
      ],
      effort: null,
      model: null,
      windowEndOffset: 200,
      hasEarlier: false,
      windowStartOffset: null,
      pendingPermissions: [],
    });

    const { rerender } = renderHook(
      (props: {
        projectId: number;
        sessionId: number;
        readOnly: boolean;
        isActive: boolean;
        needsDeltaResync: boolean;
      }) =>
        useDeltaResync({
          ...props,
          dispatch,
          advanceLogOffset,
          getFallbackOffset: () => lastOffsetRef.current,
          setReplaying,
          formatError: (err) => String(err),
        }),
      {
        initialProps: {
          projectId: 1,
          sessionId: 10,
          readOnly: true,
          isActive: true,
          needsDeltaResync: true,
        },
      },
    );

    expect(readAgentTimelineMock).not.toHaveBeenCalled();

    rerender({
      projectId: 1,
      sessionId: 10,
      readOnly: false,
      isActive: false,
      needsDeltaResync: true,
    });
    expect(readAgentTimelineMock).not.toHaveBeenCalled();

    rerender({
      projectId: 1,
      sessionId: 10,
      readOnly: false,
      isActive: true,
      needsDeltaResync: false,
    });
    expect(readAgentTimelineMock).not.toHaveBeenCalled();

    await act(async () => {
      rerender({
        projectId: 1,
        sessionId: 10,
        readOnly: false,
        isActive: true,
        needsDeltaResync: true,
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(readAgentTimelineMock).toHaveBeenCalledTimes(1);
    // 必须走全量回放（不传 sinceLogOffset），才能重建缺失基线
    expect(readAgentTimelineMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 10,
    });
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: "HYDRATE" }),
    );
  });

  it("在节流窗口内合并重复 resync 并于窗口到期后补跑，卸载时取消定时", async () => {
    const dispatch = vi.fn<(action: MessageStreamAction) => void>();
    readAgentTimelineMock.mockResolvedValue({
      items: [],
      effort: null,
      model: null,
      windowEndOffset: 10,
      hasEarlier: false,
      windowStartOffset: null,
      pendingPermissions: [],
    });

    const { rerender, unmount } = renderHook(
      (props: { needsDeltaResync: boolean }) =>
        useDeltaResync({
          projectId: 1,
          sessionId: 11,
          readOnly: false,
          isActive: true,
          needsDeltaResync: props.needsDeltaResync,
          dispatch,
          advanceLogOffset: vi.fn(),
          getFallbackOffset: () => undefined,
          setReplaying: vi.fn(),
          formatError: (err) => String(err),
        }),
      { initialProps: { needsDeltaResync: true } },
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(readAgentTimelineMock).toHaveBeenCalledTimes(1);

    // 紧接着再次失配：落入 300ms 节流窗，不得立刻重复请求
    rerender({ needsDeltaResync: false });
    rerender({ needsDeltaResync: true });
    expect(readAgentTimelineMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(DELTA_RESYNC_THROTTLE_MS - 1);
      await Promise.resolve();
    });
    expect(readAgentTimelineMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(1);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(readAgentTimelineMock).toHaveBeenCalledTimes(2);

    // 再次进入节流窗后仅置 needsDeltaResync = false（同会话不卸载），也必须清理待触发定时器
    rerender({ needsDeltaResync: false });
    rerender({ needsDeltaResync: true });
    rerender({ needsDeltaResync: false });
    await act(async () => {
      vi.advanceTimersByTime(DELTA_RESYNC_THROTTLE_MS - 10);
      await Promise.resolve();
    });
    expect(readAgentTimelineMock).toHaveBeenCalledTimes(2);

    // 仍在 300ms 节流窗内再次置 true 后卸载，不得泄漏触发第 3 次
    rerender({ needsDeltaResync: true });
    unmount();
    await act(async () => {
      vi.advanceTimersByTime(DELTA_RESYNC_THROTTLE_MS * 2);
      await Promise.resolve();
    });
    expect(readAgentTimelineMock).toHaveBeenCalledTimes(2);
  });

  it("A -> B -> A 竞态下丢弃陈旧会话响应，不覆盖最新会话状态", async () => {
    const firstA = deferred<Awaited<ReturnType<typeof readAgentTimeline>>>();
    const secondA = deferred<Awaited<ReturnType<typeof readAgentTimeline>>>();
    readAgentTimelineMock
      .mockReturnValueOnce(firstA.promise)
      .mockReturnValueOnce(secondA.promise);

    const dispatch = vi.fn<(action: MessageStreamAction) => void>();
    const { rerender } = renderHook(
      (props: { sessionId: number; needsDeltaResync: boolean }) =>
        useDeltaResync({
          projectId: 1,
          sessionId: props.sessionId,
          readOnly: false,
          isActive: true,
          needsDeltaResync: props.needsDeltaResync,
          dispatch,
          advanceLogOffset: vi.fn(),
          getFallbackOffset: () => undefined,
          setReplaying: vi.fn(),
          formatError: (err) => String(err),
        }),
      { initialProps: { sessionId: 1, needsDeltaResync: true } },
    );

    rerender({ sessionId: 2, needsDeltaResync: false });
    rerender({ sessionId: 1, needsDeltaResync: true });

    await act(async () => {
      firstA.resolve({
        items: [
          {
            item: {
              type: "assistant_message",
              messageId: "stale",
              text: "stale",
            },
          },
        ],
        effort: null,
        model: null,
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(dispatch).not.toHaveBeenCalled();

    await act(async () => {
      secondA.resolve({
        items: [
          {
            item: {
              type: "assistant_message",
              messageId: "fresh",
              text: "fresh",
            },
          },
        ],
        effort: null,
        model: null,
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "HYDRATE",
        items: [
          {
            item: {
              type: "assistant_message",
              messageId: "fresh",
              text: "fresh",
            },
          },
        ],
      }),
    );
  });
});
