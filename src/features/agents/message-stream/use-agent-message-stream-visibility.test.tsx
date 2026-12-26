import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import type {
  AgentPermissionRequest,
  AgentStreamEvent,
  AgentStreamEventEnvelope,
  AgentTimelineItem,
  TimelineHistoryItem,
} from "../agent-stream-types";
import type { SessionFileLinks } from "./session-file-links";
import {
  clearAgentMessageStreamCacheForTest,
  isAgentMessageStreamSubscriptionStaleForTest,
  useAgentMessageStream,
} from "./use-agent-message-stream";
import {
  createHiddenStreamBuffer,
  drainHiddenStreamBuffer,
  MAX_HIDDEN_BUFFERED_EVENTS,
  pushHiddenStreamEvent,
  resetHiddenStreamBuffer,
} from "./hidden-stream-buffer";
import { AgentMessageStreamView } from "./agent-message-stream";
import { createInitialState } from "./message-stream-reducer";
import type { MessageStreamState } from "./message-stream-types";
import { AgentSessionView } from "../session-pane/agent-session-view";
import {
  SessionWorkspacePane,
  type SessionWorkspaceEntry,
} from "../session-pane/session-workspace-pane";

const mocks = vi.hoisted(() => ({
  listeners: [] as Array<{
    eventName: string;
    callback: (event: { payload: AgentStreamEventEnvelope }) => void;
  }>,
  unlisten: vi.fn(),
  listenError: null as Error | null,
  readAgentTimeline: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    (
      eventName: string,
      callback: (event: { payload: AgentStreamEventEnvelope }) => void,
    ) => {
      if (mocks.listenError) {
        return Promise.reject(mocks.listenError);
      }
      const entry = { eventName, callback };
      mocks.listeners.push(entry);
      return Promise.resolve(() => {
        const index = mocks.listeners.indexOf(entry);
        if (index >= 0) {
          mocks.listeners.splice(index, 1);
        }
        mocks.unlisten();
      });
    },
  ),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: vi.fn(async () => true),
    onFocusChanged: () => Promise.resolve(vi.fn()),
  }),
}));

vi.mock("@tauri-apps/api/path", () => ({
  homeDir: vi.fn(async () => "/Users/tester"),
}));

vi.mock("../agent-session-commands", () => ({
  readAgentTimeline: mocks.readAgentTimeline,
  readTimelineItemAtOffset: vi.fn(),
  listAgentModels: vi.fn(async () => ({ models: [], currentModelId: null })),
  listAgentProfileModels: vi.fn(async () => ({
    models: [],
    currentModelId: null,
  })),
  listAgentModes: vi.fn(async () => ({ modes: [] })),
  resumeAgentSession: vi.fn(),
  sendAgentMessage: vi.fn(),
  steerAgentTurn: vi.fn(),
  cancelAgentTurn: vi.fn(),
  respondAgentPermission: vi.fn(),
  setAgentModel: vi.fn(),
  setAgentThinking: vi.fn(),
  setAgentMode: vi.fn(),
  saveAgentAttachment: vi.fn(),
  readAgentSessionTerminal: vi.fn(),
  switchAgentSessionDisplayMode: vi.fn(),
}));

vi.mock("../../../shared/workspace/workspace-commands", () => ({
  statProjectWorktreeFile: vi.fn(async () => ({ exists: false })),
  statProjectWorktreeFiles: vi.fn(
    async ({ filePaths }: { filePaths: string[] }) => ({
      entries: filePaths.map((filePath) => ({ filePath, exists: false })),
    }),
  ),
  readSessionImagePreview: vi.fn(async () => ""),
  readProjectWorktreeFile: vi.fn(async () => ""),
}));

const readAgentTimelineMock = mocks.readAgentTimeline;

function historyItems(items: AgentTimelineItem[]): TimelineHistoryItem[] {
  return items.map((item) => ({ item }));
}

function permissionRequest(id: string): AgentPermissionRequest {
  return { id, kind: "tool", actions: [] };
}

function makeEnvelope(
  sessionId: number,
  seq: number,
  event: AgentStreamEvent,
  options?: { projectId?: number; logOffset?: number },
): AgentStreamEventEnvelope {
  return {
    projectId: options?.projectId ?? 1,
    sessionId,
    seq,
    epoch: "epoch-1",
    event,
    logOffset: options?.logOffset,
  };
}

function emitEnvelope(envelope: AgentStreamEventEnvelope) {
  act(() => {
    for (const listener of [...mocks.listeners]) {
      listener.callback({ payload: envelope });
    }
  });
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

let originalRequestAnimationFrame: typeof window.requestAnimationFrame;
let originalCancelAnimationFrame: typeof window.cancelAnimationFrame;
let rafSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  mocks.listeners.length = 0;
  mocks.listenError = null;
  mocks.unlisten.mockReset();
  readAgentTimelineMock.mockReset();
  originalRequestAnimationFrame = window.requestAnimationFrame;
  originalCancelAnimationFrame = window.cancelAnimationFrame;
  rafSpy = vi.fn((callback: FrameRequestCallback) =>
    window.setTimeout(() => callback(performance.now()), 16),
  );
  window.requestAnimationFrame =
    rafSpy as unknown as typeof window.requestAnimationFrame;
  window.cancelAnimationFrame = (handle) => window.clearTimeout(handle);
});

afterEach(() => {
  window.requestAnimationFrame = originalRequestAnimationFrame;
  window.cancelAnimationFrame = originalCancelAnimationFrame;
  clearAgentMessageStreamCacheForTest();
  vi.useRealTimers();
});

function dispatchFrame() {
  act(() => {
    vi.advanceTimersByTime(16);
    vi.advanceTimersByTime(1);
  });
}

interface ProbeProps {
  projectId: number;
  sessionId: number;
  readOnly?: boolean;
  isActive?: boolean;
  onState: (result: ReturnType<typeof useAgentMessageStream>) => void;
}

function Probe({
  projectId,
  sessionId,
  readOnly,
  isActive,
  onState,
}: ProbeProps) {
  const result = useAgentMessageStream({
    projectId,
    sessionId,
    ...(readOnly !== undefined ? { readOnly } : {}),
    ...(isActive !== undefined ? { isActive } : {}),
  });
  onState(result);
  return <div data-testid="probe" />;
}

async function renderProbe(props: {
  projectId: number;
  sessionId: number;
  readOnly?: boolean;
  isActive?: boolean;
  onRender?: () => void;
}) {
  let latest: MessageStreamState | null = null;
  let renderCount = 0;
  const captureState = (result: ReturnType<typeof useAgentMessageStream>) => {
    latest = result.state;
    renderCount += 1;
    props.onRender?.();
  };
  const view = render(
    <Probe
      projectId={props.projectId}
      sessionId={props.sessionId}
      readOnly={props.readOnly}
      isActive={props.isActive}
      onState={captureState}
    />,
  );
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  return {
    view,
    getState: () => latest!,
    getRenderCount: () => renderCount,
    rerenderWith: async (next: {
      projectId: number;
      sessionId: number;
      readOnly?: boolean;
      isActive?: boolean;
    }) => {
      view.rerender(
        <Probe
          projectId={next.projectId}
          sessionId={next.sessionId}
          readOnly={next.readOnly}
          isActive={next.isActive}
          onState={captureState}
        />,
      );
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
    },
  };
}

describe("hidden-stream-buffer", () => {
  it("按上限暂存并在触发 overflow 时清空 timeline 缓冲但保留控制事件", () => {
    expect(MAX_HIDDEN_BUFFERED_EVENTS).toBe(200);
    const buffer = createHiddenStreamBuffer();

    pushHiddenStreamEvent(
      buffer,
      makeEnvelope(1, 1, { type: "turn_started", turnId: "t1" }),
      3,
    );
    pushHiddenStreamEvent(
      buffer,
      makeEnvelope(1, 2, {
        type: "timeline",
        item: { type: "assistant_message", text: "a", messageId: "m1" },
        seq: 2,
        timestamp: 2,
      }),
      3,
    );
    pushHiddenStreamEvent(
      buffer,
      makeEnvelope(1, 3, {
        type: "usage_updated",
        usage: { inputTokens: 10 },
      }),
      3,
    );
    expect(buffer.overflowed).toBe(false);
    expect(buffer.events).toHaveLength(3);

    // 第 4 条超过 limit=3，触发 overflow：迁移前面控制事件并清空 timeline。
    pushHiddenStreamEvent(
      buffer,
      makeEnvelope(1, 4, {
        type: "timeline",
        item: { type: "assistant_message", text: "b", messageId: "m2" },
        seq: 4,
        timestamp: 4,
      }),
      3,
    );
    pushHiddenStreamEvent(
      buffer,
      makeEnvelope(1, 5, {
        type: "usage_updated",
        usage: { inputTokens: 99 },
      }),
      3,
    );
    pushHiddenStreamEvent(
      buffer,
      makeEnvelope(1, 6, { type: "model_changed", modelId: "gpt-5" }),
      3,
    );
    pushHiddenStreamEvent(
      buffer,
      makeEnvelope(1, 7, {
        type: "turn_completed",
        turnId: "t1",
        usage: { outputTokens: 20 },
      }),
      3,
    );

    const drained = drainHiddenStreamBuffer(buffer);
    expect(drained.overflowed).toBe(true);
    expect(drained.events).toEqual([]);
    expect(drained.controlEvents.map((e) => e.event.type)).toEqual([
      "turn_started",
      "usage_updated",
      "model_changed",
      "turn_completed",
    ]);
    // usage_updated 同类型收敛到最新值
    const usageEvent = drained.controlEvents.find(
      (e) => e.event.type === "usage_updated",
    );
    expect(usageEvent?.event).toEqual({
      type: "usage_updated",
      usage: { inputTokens: 99 },
    });

    // drain 后内部已归零
    expect(buffer.overflowed).toBe(false);
    expect(buffer.events).toEqual([]);
    expect(buffer.controlEvents).toEqual([]);

    pushHiddenStreamEvent(
      buffer,
      makeEnvelope(1, 8, { type: "turn_started", turnId: "t2" }),
      3,
    );
    resetHiddenStreamBuffer(buffer);
    expect(buffer.events).toEqual([]);
    expect(buffer.controlEvents).toEqual([]);
    expect(buffer.overflowed).toBe(false);

    // permission_requested 去重与 permission_resolved 按 id 精确抵消、controlEvents 上限收敛
    const permBuffer = createHiddenStreamBuffer();
    pushHiddenStreamEvent(
      permBuffer,
      makeEnvelope(1, 1, {
        type: "permission_requested",
        request: permissionRequest("p-1"),
      }),
      0,
    );
    pushHiddenStreamEvent(
      permBuffer,
      makeEnvelope(1, 2, {
        type: "permission_requested",
        request: permissionRequest("p-1"),
      }),
      0,
    );
    pushHiddenStreamEvent(
      permBuffer,
      makeEnvelope(1, 3, {
        type: "permission_requested",
        request: permissionRequest("p-2"),
      }),
      0,
    );
    pushHiddenStreamEvent(
      permBuffer,
      makeEnvelope(1, 4, {
        type: "permission_resolved",
        requestId: "p-1",
        resolution: "allow",
      }),
      0,
    );
    pushHiddenStreamEvent(
      permBuffer,
      makeEnvelope(1, 5, {
        type: "permission_resolved",
        requestId: "p-1",
        resolution: "allow",
      }),
      0,
    );
    expect(
      permBuffer.controlEvents.map((e) =>
        e.event.type === "permission_requested"
          ? `req:${e.event.request.id}`
          : e.event.type === "permission_resolved"
            ? `res:${e.event.requestId}`
            : e.event.type,
      ),
    ).toEqual(["req:p-2", "res:p-1"]);

    // 省略 limit 时默认 200：200 条不溢出，第 201 条才触发 overflow
    const defaultLimitBuffer = createHiddenStreamBuffer();
    for (let i = 0; i < MAX_HIDDEN_BUFFERED_EVENTS; i += 1) {
      pushHiddenStreamEvent(
        defaultLimitBuffer,
        makeEnvelope(1, i + 1, {
          type: "timeline",
          item: {
            type: "assistant_message",
            text: `m-${i}`,
            messageId: `m-${i}`,
          },
          seq: i + 1,
          timestamp: i + 1,
        }),
      );
    }
    expect(defaultLimitBuffer.overflowed).toBe(false);
    expect(defaultLimitBuffer.events).toHaveLength(MAX_HIDDEN_BUFFERED_EVENTS);
    pushHiddenStreamEvent(
      defaultLimitBuffer,
      makeEnvelope(1, MAX_HIDDEN_BUFFERED_EVENTS + 1, {
        type: "timeline",
        item: {
          type: "assistant_message",
          text: "m-over",
          messageId: "m-over",
        },
        seq: MAX_HIDDEN_BUFFERED_EVENTS + 1,
        timestamp: MAX_HIDDEN_BUFFERED_EVENTS + 1,
      }),
    );
    expect(defaultLimitBuffer.overflowed).toBe(true);
    expect(defaultLimitBuffer.events).toEqual([]);

    const cappedBuffer = createHiddenStreamBuffer();
    for (let i = 0; i < MAX_HIDDEN_BUFFERED_EVENTS + 5; i += 1) {
      pushHiddenStreamEvent(
        cappedBuffer,
        makeEnvelope(1, i + 1, { type: "turn_started", turnId: `t-${i}` }),
        0,
      );
    }
    expect(cappedBuffer.controlEvents).toHaveLength(MAX_HIDDEN_BUFFERED_EVENTS);
  });
});

describe("useAgentMessageStream isActive 门控与追平", () => {
  it("省略 isActive 默认 true，实时事件按 rAF 正常更新", async () => {
    readAgentTimelineMock.mockResolvedValue({
      items: historyItems([]),
      effort: null,
      model: null,
    });

    const { getState } = await renderProbe({ projectId: 1, sessionId: 10 });

    emitEnvelope(
      makeEnvelope(10, 1, {
        type: "timeline",
        item: { type: "assistant_message", text: "实时回复", messageId: "a1" },
        seq: 1,
        timestamp: 1,
      }),
    );
    dispatchFrame();

    expect(getState().entries.map((e) => e.id)).toEqual(["a1"]);
  });

  it("isActive=false 时暂停状态更新与 rAF，切回 isActive=true 一次性 flush 且不调 readAgentTimeline；无事件切回无多余操作", async () => {
    readAgentTimelineMock.mockResolvedValueOnce({
      items: historyItems([
        { type: "user_message", text: "初始消息", messageId: "u1" },
      ]),
      effort: null,
      model: null,
      windowEndOffset: 50,
    });

    const { getState, getRenderCount, rerenderWith } = await renderProbe({
      projectId: 1,
      sessionId: 11,
      isActive: true,
    });
    expect(readAgentTimelineMock).toHaveBeenCalledTimes(1);

    await rerenderWith({ projectId: 1, sessionId: 11, isActive: false });
    const rendersBeforeHiddenEvents = getRenderCount();
    rafSpy.mockClear();

    emitEnvelope(
      makeEnvelope(
        11,
        1,
        {
          type: "timeline",
          item: {
            type: "assistant_message",
            text: "隐藏消息 1",
            messageId: "a1",
          },
          seq: 1,
          timestamp: 1,
        },
        { logOffset: 80 },
      ),
    );
    emitEnvelope(
      makeEnvelope(
        11,
        2,
        {
          type: "timeline",
          item: {
            type: "assistant_message",
            text: "隐藏消息 2",
            messageId: "a2",
          },
          seq: 2,
          timestamp: 2,
        },
        { logOffset: 100 },
      ),
    );
    dispatchFrame();

    // 隐藏期不排 rAF、不触发 state 更新、不调用 readAgentTimeline
    expect(rafSpy).not.toHaveBeenCalled();
    expect(getRenderCount()).toBe(rendersBeforeHiddenEvents);
    expect(getState().entries.map((e) => e.id)).toEqual(["u1"]);
    expect(readAgentTimelineMock).toHaveBeenCalledTimes(1);

    // 切回 isActive=true：立刻一次性 flush，不触发 readAgentTimeline
    await rerenderWith({ projectId: 1, sessionId: 11, isActive: true });
    expect(readAgentTimelineMock).toHaveBeenCalledTimes(1);
    expect(getState().entries.map((e) => e.id)).toEqual(["u1", "a1", "a2"]);

    // 再次隐藏但无事件到达时切回，不调 readAgentTimeline 也不额外改动 entries
    await rerenderWith({ projectId: 1, sessionId: 11, isActive: false });
    const rendersAfterHide = getRenderCount();
    await rerenderWith({ projectId: 1, sessionId: 11, isActive: true });
    expect(readAgentTimelineMock).toHaveBeenCalledTimes(1);
    expect(getRenderCount()).toBe(rendersAfterHide + 1);
  });

  it("isActive=false 超过 200 条触发 overflow 时通过 sinceLogOffset 补读，并保留控制事件与 pendingPermissions", async () => {
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [
        {
          item: { type: "user_message", text: "起点", messageId: "u1" },
          logOffset: 100,
        },
      ],
      effort: null,
      model: null,
      windowEndOffset: 100,
    });

    const { getState, rerenderWith } = await renderProbe({
      projectId: 1,
      sessionId: 12,
      isActive: true,
    });

    await rerenderWith({ projectId: 1, sessionId: 12, isActive: false });

    emitEnvelope(
      makeEnvelope(12, 1, { type: "turn_started", turnId: "turn-hidden" }),
    );
    for (let i = 1; i <= MAX_HIDDEN_BUFFERED_EVENTS + 1; i += 1) {
      emitEnvelope(
        makeEnvelope(
          12,
          i + 1,
          {
            type: "timeline",
            item: {
              type: "assistant_message",
              text: `第 ${i} 条`,
              messageId: `hidden-${i}`,
            },
            seq: i + 1,
            timestamp: i + 1,
          },
          { logOffset: 100 + i * 10 },
        ),
      );
    }
    emitEnvelope(
      makeEnvelope(12, 250, {
        type: "usage_updated",
        usage: { inputTokens: 321, outputTokens: 123 },
      }),
    );
    emitEnvelope(
      makeEnvelope(12, 251, {
        type: "model_changed",
        modelId: "gpt-5.4",
      }),
    );
    emitEnvelope(
      makeEnvelope(12, 252, {
        type: "mode_changed",
        currentModeId: "auto",
        availableModes: [{ modeId: "auto" }],
      }),
    );
    emitEnvelope(
      makeEnvelope(12, 253, {
        type: "permission_requested",
        request: permissionRequest("perm-hidden"),
      }),
    );
    emitEnvelope(
      makeEnvelope(12, 254, {
        type: "turn_completed",
        turnId: "turn-hidden",
        usage: { inputTokens: 321, outputTokens: 123 },
        stopReason: "end_turn",
      }),
    );

    readAgentTimelineMock.mockResolvedValueOnce({
      items: [
        {
          item: {
            type: "assistant_message",
            text: "补读最终条目",
            messageId: "replayed-final",
          },
          logOffset: 2200,
        },
      ],
      effort: null,
      model: null,
      windowEndOffset: 2200,
      resetRequired: false,
      pendingPermissions: [permissionRequest("perm-hidden")],
    });

    await rerenderWith({ projectId: 1, sessionId: 12, isActive: true });

    expect(readAgentTimelineMock).toHaveBeenNthCalledWith(2, {
      projectId: 1,
      sessionId: 12,
      sinceLogOffset: 100,
    });
    expect(getState().entries.map((e) => e.id)).toContain("replayed-final");
    expect(getState().turnStatus).toBe("idle");
    expect(getState().usage).toEqual({
      inputTokens: 321,
      outputTokens: 123,
      contextWindowMaxTokens: undefined,
      contextWindowUsedTokens: undefined,
    });
    expect(getState().model).toBe("gpt-5.4");
    expect(getState().mode).toBe("auto");
    expect(getState().pendingPermissions.map((p) => p.id)).toEqual([
      "perm-hidden",
    ]);
  });

  it("overflow 追平遇到 resetRequired=true 时回退全量 readAgentTimeline 并保留控制事件", async () => {
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [
        {
          item: { type: "user_message", text: "旧内容", messageId: "u-old" },
          logOffset: 60,
        },
      ],
      effort: null,
      model: null,
      windowEndOffset: 60,
    });

    const { getState, rerenderWith } = await renderProbe({
      projectId: 1,
      sessionId: 13,
      isActive: true,
    });

    await rerenderWith({ projectId: 1, sessionId: 13, isActive: false });
    for (let i = 1; i <= MAX_HIDDEN_BUFFERED_EVENTS + 2; i += 1) {
      emitEnvelope(
        makeEnvelope(13, i, {
          type: "timeline",
          item: {
            type: "assistant_message",
            text: `溢出 ${i}`,
            messageId: `ov-${i}`,
          },
          seq: i,
          timestamp: i,
        }),
      );
    }
    emitEnvelope(
      makeEnvelope(13, 300, {
        type: "usage_updated",
        usage: { inputTokens: 888 },
      }),
    );

    readAgentTimelineMock.mockResolvedValueOnce({
      items: [],
      effort: null,
      model: null,
      resetRequired: true,
    });
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [
        {
          item: {
            type: "assistant_message",
            text: "全量重建",
            messageId: "full-rehydrated",
          },
          logOffset: 900,
        },
      ],
      effort: "high",
      model: "claude-sonnet",
      windowEndOffset: 900,
      pendingPermissions: [permissionRequest("perm-full")],
    });

    await rerenderWith({ projectId: 1, sessionId: 13, isActive: true });

    expect(readAgentTimelineMock).toHaveBeenNthCalledWith(2, {
      projectId: 1,
      sessionId: 13,
      sinceLogOffset: 60,
    });
    expect(readAgentTimelineMock).toHaveBeenNthCalledWith(3, {
      projectId: 1,
      sessionId: 13,
    });
    expect(getState().entries.map((e) => e.id)).toEqual(["full-rehydrated"]);
    expect(getState().usage?.inputTokens).toBe(888);
    expect(getState().pendingPermissions.map((p) => p.id)).toEqual([
      "perm-full",
    ]);
  });

  it("异步追平期间新到达的实时事件暂存 catchupQueueRef，resolve 后按序应用不丢不乱序", async () => {
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [
        {
          item: { type: "user_message", text: "起点", messageId: "u1" },
          logOffset: 40,
        },
      ],
      effort: null,
      model: null,
      windowEndOffset: 40,
    });

    const { getState, rerenderWith } = await renderProbe({
      projectId: 1,
      sessionId: 14,
      isActive: true,
    });

    await rerenderWith({ projectId: 1, sessionId: 14, isActive: false });
    for (let i = 1; i <= MAX_HIDDEN_BUFFERED_EVENTS + 1; i += 1) {
      emitEnvelope(
        makeEnvelope(14, i, {
          type: "timeline",
          item: {
            type: "assistant_message",
            text: `m-${i}`,
            messageId: `m-${i}`,
          },
          seq: i,
          timestamp: i,
        }),
      );
    }

    const deferred = createDeferred<{
      items: TimelineHistoryItem[];
      effort: string | null;
      model: string | null;
      windowEndOffset: number;
      resetRequired: boolean;
    }>();
    readAgentTimelineMock.mockReturnValueOnce(deferred.promise);

    await rerenderWith({ projectId: 1, sessionId: 14, isActive: true });

    // 追平尚未 resolve 时，收到新的实时事件
    emitEnvelope(
      makeEnvelope(
        14,
        500,
        {
          type: "timeline",
          item: {
            type: "assistant_message",
            text: "追平期间实时事件",
            messageId: "live-during-catchup",
          },
          seq: 500,
          timestamp: 500,
        },
        { logOffset: 400 },
      ),
    );
    dispatchFrame();
    expect(getState().entries.some((e) => e.id === "live-during-catchup")).toBe(
      false,
    );

    await act(async () => {
      deferred.resolve({
        items: [
          {
            item: {
              type: "assistant_message",
              text: "补读历史事件",
              messageId: "replayed-mid",
            },
            logOffset: 300,
          },
        ],
        effort: null,
        model: null,
        windowEndOffset: 300,
        resetRequired: false,
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(getState().entries.map((e) => e.id)).toEqual([
      "u1",
      "replayed-mid",
      "live-during-catchup",
    ]);
  });

  it("追平 reject 时记录错误并释放 catchingUpRef 确保后续实时流恢复，且切换 session 拦截过期响应", async () => {
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [
        {
          item: { type: "user_message", text: "起点", messageId: "u1" },
          logOffset: 20,
        },
      ],
      effort: null,
      model: null,
      windowEndOffset: 20,
    });

    const { getState, rerenderWith } = await renderProbe({
      projectId: 1,
      sessionId: 15,
      isActive: true,
    });

    await rerenderWith({ projectId: 1, sessionId: 15, isActive: false });
    for (let i = 1; i <= MAX_HIDDEN_BUFFERED_EVENTS + 1; i += 1) {
      emitEnvelope(
        makeEnvelope(15, i, {
          type: "timeline",
          item: {
            type: "assistant_message",
            text: `x-${i}`,
            messageId: `x-${i}`,
          },
          seq: i,
          timestamp: i,
        }),
      );
    }

    readAgentTimelineMock.mockRejectedValueOnce(new Error("catchup failed"));
    await rerenderWith({ projectId: 1, sessionId: 15, isActive: true });

    expect(isAgentMessageStreamSubscriptionStaleForTest(1, 15)).toBe(true);
    expect(getState().lastError).toBe("catchup failed");

    // 追平失败后新实时事件仍正常进入 rAF 渲染
    emitEnvelope(
      makeEnvelope(15, 300, {
        type: "timeline",
        item: {
          type: "assistant_message",
          text: "失败后恢复",
          messageId: "after-reject",
        },
        seq: 300,
        timestamp: 300,
      }),
    );
    dispatchFrame();
    expect(getState().entries.map((e) => e.id)).toContain("after-reject");

    // 追平进行中切走 session，过期响应不污染新 session
    await rerenderWith({ projectId: 1, sessionId: 15, isActive: false });
    for (let i = 1; i <= MAX_HIDDEN_BUFFERED_EVENTS + 1; i += 1) {
      emitEnvelope(
        makeEnvelope(15, 400 + i, {
          type: "timeline",
          item: {
            type: "assistant_message",
            text: `y-${i}`,
            messageId: `y-${i}`,
          },
          seq: 400 + i,
          timestamp: 400 + i,
        }),
      );
    }
    const staleDeferred = createDeferred<{
      items: TimelineHistoryItem[];
      effort: string | null;
      model: string | null;
      windowEndOffset: number;
      resetRequired: boolean;
    }>();
    readAgentTimelineMock.mockReturnValueOnce(staleDeferred.promise);
    await rerenderWith({ projectId: 1, sessionId: 15, isActive: true });

    readAgentTimelineMock.mockResolvedValueOnce({
      items: historyItems([
        { type: "user_message", text: "新会话", messageId: "new-s16" },
      ]),
      effort: null,
      model: null,
    });
    await rerenderWith({ projectId: 1, sessionId: 16, isActive: true });

    await act(async () => {
      staleDeferred.resolve({
        items: [
          {
            item: {
              type: "assistant_message",
              text: "过期会话内容",
              messageId: "stale-s15",
            },
            logOffset: 999,
          },
        ],
        effort: null,
        model: null,
        windowEndOffset: 999,
        resetRequired: false,
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(getState().entries.map((e) => e.id)).toEqual(["new-s16"]);
  });

  it("已排 rAF 未执行时切到 isActive=false 不触发 dispatch；追平中途切走再切回保留待应用事件", async () => {
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [
        {
          item: { type: "user_message", text: "起点", messageId: "u1" },
          logOffset: 10,
        },
      ],
      effort: null,
      model: null,
      windowEndOffset: 10,
    });

    const { getState, rerenderWith } = await renderProbe({
      projectId: 1,
      sessionId: 17,
      isActive: true,
    });

    // 活跃态收到事件排入 rAF，帧触发前切到 isActive=false，应转入 hiddenBuffer 而不更新 state
    emitEnvelope(
      makeEnvelope(17, 1, {
        type: "timeline",
        item: {
          type: "assistant_message",
          text: "帧前切走消息",
          messageId: "pre-hide",
        },
        seq: 1,
        timestamp: 1,
      }),
    );
    await rerenderWith({ projectId: 1, sessionId: 17, isActive: false });
    dispatchFrame();
    expect(getState().entries.map((e) => e.id)).toEqual(["u1"]);

    // 再触发 overflow，切回 true 发起异步追平，未 resolve 时再次切走 false，再切回 true
    for (let i = 1; i <= MAX_HIDDEN_BUFFERED_EVENTS + 1; i += 1) {
      emitEnvelope(
        makeEnvelope(17, i + 1, {
          type: "timeline",
          item: {
            type: "assistant_message",
            text: `ov-${i}`,
            messageId: `ov-${i}`,
          },
          seq: i + 1,
          timestamp: i + 1,
        }),
      );
    }
    emitEnvelope(
      makeEnvelope(17, 250, {
        type: "usage_updated",
        usage: { inputTokens: 555 },
      }),
    );

    const abortedDeferred = createDeferred<{
      items: TimelineHistoryItem[];
      effort: string | null;
      model: string | null;
      windowEndOffset: number;
      resetRequired: boolean;
    }>();
    readAgentTimelineMock.mockReturnValueOnce(abortedDeferred.promise);
    await rerenderWith({ projectId: 1, sessionId: 17, isActive: true });

    emitEnvelope(
      makeEnvelope(17, 251, {
        type: "model_changed",
        modelId: "gpt-5.4-mini",
      }),
    );
    await rerenderWith({ projectId: 1, sessionId: 17, isActive: false });

    // 旧追平在隐藏后 reject 不应标 stale 或写 error
    await act(async () => {
      abortedDeferred.reject(new Error("aborted stale"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(isAgentMessageStreamSubscriptionStaleForTest(1, 17)).toBe(false);
    expect(getState().lastError).toBeNull();

    // 再次切回 true 时应重新补读并保留之前暂存的 usage_updated 与 model_changed；
    // 故意省略 replay.windowEndOffset 与 entry.logOffset 覆盖 fallback 偏移分支。
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [
        {
          item: {
            type: "assistant_message",
            text: "二次切回补读",
            messageId: "recovered-twice",
          },
          logOffset: null,
        },
      ],
      effort: null,
      model: null,
      windowEndOffset: null,
      resetRequired: false,
    });
    await rerenderWith({ projectId: 1, sessionId: 17, isActive: true });

    expect(getState().entries.map((e) => e.id)).toContain("recovered-twice");
    expect(getState().usage?.inputTokens).toBe(555);
    expect(getState().model).toBe("gpt-5.4-mini");
  });

  it("无已知偏移且全量重水合省略 windowEndOffset 时使用 fallback 偏移，全量读期间切走拦截过期响应", async () => {
    readAgentTimelineMock.mockResolvedValueOnce({
      items: historyItems([]),
      effort: null,
      model: null,
      windowEndOffset: null,
    });

    const { getState, rerenderWith } = await renderProbe({
      projectId: 1,
      sessionId: 18,
      isActive: true,
    });

    await rerenderWith({ projectId: 1, sessionId: 18, isActive: false });
    for (let i = 1; i <= MAX_HIDDEN_BUFFERED_EVENTS + 1; i += 1) {
      emitEnvelope(
        makeEnvelope(18, i, {
          type: "timeline",
          item: {
            type: "assistant_message",
            text: `no-off-${i}`,
            messageId: `no-off-${i}`,
          },
          seq: i,
          timestamp: i,
        }),
      );
    }

    // sinceLogOffset 为 undefined 时直接走全量 readAgentTimeline；若期间切走则拦截过期响应
    const fullStaleDeferred = createDeferred<{
      items: TimelineHistoryItem[];
      effort: string | null;
      model: string | null;
      windowEndOffset: null;
    }>();
    readAgentTimelineMock.mockReturnValueOnce(fullStaleDeferred.promise);
    await rerenderWith({ projectId: 1, sessionId: 18, isActive: true });
    await rerenderWith({ projectId: 1, sessionId: 18, isActive: false });

    await act(async () => {
      fullStaleDeferred.resolve({
        items: historyItems([
          {
            type: "assistant_message",
            text: "过期全量",
            messageId: "stale-full",
          },
        ]),
        effort: null,
        model: null,
        windowEndOffset: null,
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getState().entries.some((e) => e.id === "stale-full")).toBe(false);

    readAgentTimelineMock.mockResolvedValueOnce({
      items: [
        {
          item: {
            type: "assistant_message",
            text: "无偏移全量补读",
            messageId: "full-no-offset",
          },
          logOffset: 420,
        },
      ],
      effort: null,
      model: null,
      windowEndOffset: null,
    });
    await rerenderWith({ projectId: 1, sessionId: 18, isActive: true });
    expect(getState().entries.map((e) => e.id)).toEqual(["full-no-offset"]);
  });
});

describe("透传与 AgentMessageStreamView DOM 门控", () => {
  function buildWorkspace(
    overrides: Partial<SessionWorkspaceEntry> = {},
  ): SessionWorkspaceEntry {
    return {
      sessionId: 77,
      agentType: "codex",
      sessionStatus: "running",
      issueStatus: null,
      isTurnRunning: true,
      displayMode: "json",
      logPath: "/tmp/runtime.jsonl",
      runtimeLogPath: null,
      activeWorkspaceTab: "session",
      changeTab: null,
      fileTab: null,
      openSubagentIds: ["sub-1"],
      toolTabs: [],
      workspacePath: "/tmp/workspace",
      ...overrides,
    };
  }

  it("SessionWorkspacePane 在 isCurrent=true 且切至 subagent tab 时仍保持流活跃，仅 isCurrent=false 时暂停", async () => {
    readAgentTimelineMock.mockResolvedValue({
      items: [
        {
          item: {
            type: "tool_call",
            callId: "collab-1",
            name: "collab",
            detail: {
              type: "collab_agent",
              prompt: "子代理任务",
              receiverThreadIds: ["sub-1"],
            },
            status: "running",
          },
        },
        {
          item: {
            type: "subagent_roster",
            subagentId: "sub-1",
            status: "running",
          },
        },
      ],
      effort: null,
      model: null,
    });

    const { rerender } = render(
      <I18nProvider>
        <SessionWorkspacePane
          isCurrent
          projectId={1}
          workspace={buildWorkspace({ activeWorkspaceTab: "subagent:sub-1" })}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
        />
      </I18nProvider>,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    emitEnvelope(
      makeEnvelope(77, 1, {
        type: "timeline",
        item: {
          type: "assistant_message",
          text: "子代理实时输出",
          messageId: "sub-msg-1",
          subagentId: "sub-1",
        },
        seq: 1,
        timestamp: 1,
      }),
    );
    dispatchFrame();

    expect(screen.getAllByText("子代理实时输出").length).toBeGreaterThan(0);

    // 切到其他 session（isCurrent=false）后，流暂停不更新 DOM
    rerender(
      <I18nProvider>
        <SessionWorkspacePane
          isCurrent={false}
          projectId={1}
          workspace={buildWorkspace({ activeWorkspaceTab: "subagent:sub-1" })}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
        />
      </I18nProvider>,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    emitEnvelope(
      makeEnvelope(77, 2, {
        type: "timeline",
        item: {
          type: "assistant_message",
          text: "隐藏期子代理输出",
          messageId: "sub-msg-2",
          subagentId: "sub-1",
        },
        seq: 2,
        timestamp: 2,
      }),
    );
    dispatchFrame();
    expect(screen.queryByText("隐藏期子代理输出")).not.toBeInTheDocument();

    // 切回 isCurrent=true 后立即恢复并渲染
    rerender(
      <I18nProvider>
        <SessionWorkspacePane
          isCurrent
          projectId={1}
          workspace={buildWorkspace({ activeWorkspaceTab: "subagent:sub-1" })}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
        />
      </I18nProvider>,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getAllByText("隐藏期子代理输出").length).toBeGreaterThan(0);
  });

  it("ConnectedAgentSessionView 透传 isActive", async () => {
    readAgentTimelineMock.mockResolvedValue({
      items: historyItems([]),
      effort: null,
      model: null,
    });

    const { rerender } = render(
      <I18nProvider>
        <AgentSessionView
          agentType="codex"
          isActive={false}
          projectId={1}
          sessionId={88}
        />
      </I18nProvider>,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    emitEnvelope(
      makeEnvelope(88, 1, {
        type: "timeline",
        item: {
          type: "assistant_message",
          text: "隐藏会话消息",
          messageId: "hidden-view-msg",
        },
        seq: 1,
        timestamp: 1,
      }),
    );
    dispatchFrame();
    expect(screen.queryByText("隐藏会话消息")).not.toBeInTheDocument();

    rerender(
      <I18nProvider>
        <AgentSessionView
          agentType="codex"
          isActive
          projectId={1}
          sessionId={88}
        />
      </I18nProvider>,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText("隐藏会话消息")).toBeInTheDocument();
  });

  it("AgentMessageStreamView 在 isActive=false 时不读写 scrollHeight/scrollTop，切回 true 时恢复测量与滚底", () => {
    const fileLinks: SessionFileLinks = {
      projectId: 1,
      sessionId: 99,
      workspacePath: null,
      homePath: null,
      openFilePath: vi.fn(),
    };
    const makeState = (texts: string[]): MessageStreamState => ({
      ...createInitialState(),
      isInitialized: true,
      entries: texts.map((text, index) => ({
        id: `m-${index}`,
        kind: "assistant_message" as const,
        item: { type: "assistant_message", text, messageId: `m-${index}` },
      })),
    });

    const { container, rerender } = render(
      <I18nProvider>
        <AgentMessageStreamView
          isActive={false}
          sessionFileLinks={fileLinks}
          state={makeState(["第一条"])}
        />
      </I18nProvider>,
    );
    const scroll = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLElement;

    const scrollHeightGet = vi.fn(() => 600);
    const scrollTopGet = vi.fn(() => 0);
    const scrollTopSet = vi.fn();
    Object.defineProperty(scroll, "clientHeight", {
      configurable: true,
      get: () => 200,
    });
    Object.defineProperty(scroll, "scrollHeight", {
      configurable: true,
      get: scrollHeightGet,
    });
    Object.defineProperty(scroll, "scrollTop", {
      configurable: true,
      get: scrollTopGet,
      set: scrollTopSet,
    });

    scrollHeightGet.mockClear();
    scrollTopGet.mockClear();
    scrollTopSet.mockClear();

    rerender(
      <I18nProvider>
        <AgentMessageStreamView
          isActive={false}
          sessionFileLinks={fileLinks}
          state={makeState(["第一条", "第二条"])}
        />
      </I18nProvider>,
    );
    dispatchFrame();

    expect(scrollHeightGet).not.toHaveBeenCalled();
    expect(scrollTopGet).not.toHaveBeenCalled();
    expect(scrollTopSet).not.toHaveBeenCalled();

    rerender(
      <I18nProvider>
        <AgentMessageStreamView
          autoScrollOnActivate
          isActive
          sessionFileLinks={fileLinks}
          state={makeState(["第一条", "第二条"])}
        />
      </I18nProvider>,
    );
    dispatchFrame();

    expect(scrollHeightGet).toHaveBeenCalled();
    expect(scrollTopSet).toHaveBeenCalledWith(600);
  });
});
