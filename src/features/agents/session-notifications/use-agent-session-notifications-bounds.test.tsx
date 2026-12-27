import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  WORKFLOW_RUN_UPDATED_EVENT,
  type WorkflowRunStatus,
  type WorkflowRunUpdatedEvent,
} from "../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import type { AgentSessionNotificationTransport } from "./agent-session-notification-transport";
import {
  MAX_NOTIFIED_KEYS,
  MAX_TRACKED_WORKFLOW_RUNS,
  pruneTrackedWorkflowRuns,
  recordNotifiedKey,
  touchTrackedWorkflowRun,
  useAgentSessionNotifications,
  type WorkflowRunTrackingState,
} from "./use-agent-session-notifications";

const mocks = vi.hoisted(() => ({
  listeners: [] as Array<{
    eventName: string;
    callback: (event: { payload: unknown }) => void;
  }>,
  unlisten: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    (eventName: string, callback: (event: { payload: unknown }) => void) => {
      mocks.listeners.push({ eventName, callback });
      return Promise.resolve(mocks.unlisten);
    },
  ),
}));

vi.mock("../agent-session-commands", () => ({
  readAgentTimeline: vi.fn(),
}));

vi.mock("../../../shared/audio/notification-sound", () => ({
  playNotificationSound: vi.fn(),
}));

function createTrackingState(): WorkflowRunTrackingState {
  return {
    lastStatusByRunId: new Map<number, WorkflowRunStatus>(),
    seenRunIds: new Set<number>(),
    deliverySeqByRunId: new Map<number, number>(),
  };
}

function createTransport(): AgentSessionNotificationTransport {
  return {
    dismissInAppNotification: vi.fn(),
    isWindowFocused: vi.fn().mockResolvedValue(true),
    requestAttention: vi.fn().mockResolvedValue(undefined),
    sendSystemNotification: vi.fn().mockResolvedValue(undefined),
    showInAppNotification: vi.fn(),
  };
}

function Probe({
  transport,
  workflowRuns,
}: {
  transport: AgentSessionNotificationTransport;
  workflowRuns?: ReadonlyArray<{ id: number; status: WorkflowRunStatus }>;
}) {
  useAgentSessionNotifications({
    projects: [{ id: 1, name: "RedWhisk" }],
    sessions: [],
    transport,
    workflowRuns,
  });
  return null;
}

function emitWorkflowRunUpdated(
  runId: number,
  status: WorkflowRunStatus,
): void {
  const entry = mocks.listeners.find(
    (item) => item.eventName === WORKFLOW_RUN_UPDATED_EVENT,
  );
  if (!entry) {
    throw new Error("workflow run updated listener not registered");
  }
  const payload: WorkflowRunUpdatedEvent = {
    projectId: 1,
    issueId: runId,
    runId,
    status,
    activeNodeId: null,
    anchorSessionId: null,
  };
  entry.callback({ payload });
}

describe("recordNotifiedKey 有界去重集合", () => {
  beforeEach(() => {
    mocks.listeners.length = 0;
    mocks.unlisten.mockReset();
  });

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

describe("workflow run 跟踪状态上限与活跃保护", () => {
  beforeEach(() => {
    mocks.listeners.length = 0;
    mocks.unlisten.mockReset();
  });

  it("超过 MAX_TRACKED_WORKFLOW_RUNS 时同步裁剪 3 个容器并保护活跃 runId", () => {
    expect(MAX_TRACKED_WORKFLOW_RUNS).toBe(500);
    const state = createTrackingState();

    for (let runId = 1; runId <= MAX_TRACKED_WORKFLOW_RUNS + 2; runId += 1) {
      state.seenRunIds.add(runId);
      state.lastStatusByRunId.set(runId, "completed");
      state.deliverySeqByRunId.set(runId, runId);
    }

    // runId 1 在活跃集合内，必须受到保护；runId 2 与 3 应被裁剪。
    pruneTrackedWorkflowRuns(state, new Set([1]));

    expect(state.seenRunIds.size).toBe(MAX_TRACKED_WORKFLOW_RUNS);
    expect(state.lastStatusByRunId.size).toBe(MAX_TRACKED_WORKFLOW_RUNS);
    expect(state.deliverySeqByRunId.size).toBe(MAX_TRACKED_WORKFLOW_RUNS);

    expect(state.seenRunIds.has(1)).toBe(true);
    expect(state.lastStatusByRunId.get(1)).toBe("completed");
    expect(state.deliverySeqByRunId.get(1)).toBe(1);

    expect(state.seenRunIds.has(2)).toBe(false);
    expect(state.lastStatusByRunId.has(2)).toBe(false);
    expect(state.deliverySeqByRunId.has(2)).toBe(false);

    expect(state.seenRunIds.has(3)).toBe(false);
    expect(state.lastStatusByRunId.has(3)).toBe(false);
    expect(state.deliverySeqByRunId.has(3)).toBe(false);

    expect(state.seenRunIds.has(4)).toBe(true);
  });

  it("touchTrackedWorkflowRun 仅在条目已存在时刷新顺序", () => {
    const state = createTrackingState();
    state.seenRunIds.add(1);
    state.lastStatusByRunId.set(1, "failed");
    state.deliverySeqByRunId.set(1, 10);
    state.seenRunIds.add(2);
    state.lastStatusByRunId.set(2, "completed");
    state.deliverySeqByRunId.set(2, 20);

    // 刷新 1 后，1 移至最新位，裁剪上限 1 时保留 1、淘汰 2。
    touchTrackedWorkflowRun(state, 1);
    // 刷新未记录 status/seq 的 3 不应写入空 status/seq。
    touchTrackedWorkflowRun(state, 3);
    expect(state.lastStatusByRunId.has(3)).toBe(false);
    expect(state.deliverySeqByRunId.has(3)).toBe(false);

    // 刷新 1 后 seenRunIds 顺序为 [2, 1, 3]，裁剪至 2 时同步淘汰最旧的 2。
    pruneTrackedWorkflowRuns(state, new Set(), 2);
    expect([...state.seenRunIds]).toEqual([1, 3]);
    expect([...state.lastStatusByRunId.keys()]).toEqual([1]);
    expect([...state.deliverySeqByRunId.keys()]).toEqual([1]);

    // 单独写入使 status/seq 顺序可观测：刷新 1 后裁剪到 1 保留 1、淘汰 2。
    state.lastStatusByRunId.set(2, "completed");
    state.deliverySeqByRunId.set(2, 20);
    touchTrackedWorkflowRun(state, 1);
    pruneTrackedWorkflowRuns(state, new Set(), 1);
    expect([...state.lastStatusByRunId.keys()]).toEqual([1]);
    expect([...state.deliverySeqByRunId.keys()]).toEqual([1]);
  });

  it("hook 集成：超过 500 条事件后淘汰最旧非活跃 runId 且保护活跃 runId", async () => {
    const transport = createTransport();
    render(
      <I18nProvider fixedLocale="zh">
        <Probe
          transport={transport}
          workflowRuns={[{ id: 1, status: "completed" }]}
        />
      </I18nProvider>,
    );

    const showSpy = vi.mocked(transport.showInAppNotification);

    // 发送 runId 2..500 共 499 条 completed 事件，加上活跃 runId 1 正好填满 500。
    await act(async () => {
      for (let runId = 2; runId <= MAX_TRACKED_WORKFLOW_RUNS; runId += 1) {
        emitWorkflowRunUpdated(runId, "completed");
      }
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(showSpy).toHaveBeenCalledTimes(MAX_TRACKED_WORKFLOW_RUNS - 1);
    showSpy.mockClear();

    // 再发 runId 501，应淘汰最旧非活跃 runId 2，而活跃 runId 1 仍受保护。
    await act(async () => {
      emitWorkflowRunUpdated(MAX_TRACKED_WORKFLOW_RUNS + 1, "completed");
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(showSpy).toHaveBeenCalledTimes(1);
    showSpy.mockClear();

    // 活跃 runId 1 仍在跟踪表中，相同状态不应重复通知。
    await act(async () => {
      emitWorkflowRunUpdated(1, "completed");
      await Promise.resolve();
    });
    expect(showSpy).not.toHaveBeenCalled();

    // 最旧非活跃 runId 2 已被裁剪，相同状态会重新触发通知。
    await act(async () => {
      emitWorkflowRunUpdated(2, "completed");
      await Promise.resolve();
    });
    expect(showSpy).toHaveBeenCalledTimes(1);
  });

  it("hook 集成：500 个活跃 runId 存在时新到达事件自身不会被误裁剪", async () => {
    const transport = createTransport();
    const activeRuns = Array.from(
      { length: MAX_TRACKED_WORKFLOW_RUNS },
      (_, i) => ({
        id: i + 1,
        status: "completed" as const,
      }),
    );
    render(
      <I18nProvider>
        <Probe transport={transport} workflowRuns={activeRuns} />
      </I18nProvider>,
    );

    const showSpy = vi.mocked(transport.showInAppNotification);

    // 收到第 501 条新事件，首次应通知。
    await act(async () => {
      emitWorkflowRunUpdated(MAX_TRACKED_WORKFLOW_RUNS + 1, "completed");
      await Promise.resolve();
    });
    expect(showSpy).toHaveBeenCalledTimes(1);
    showSpy.mockClear();

    // 立即重发同状态，因未被自身误淘汰，应去重不重复通知。
    await act(async () => {
      emitWorkflowRunUpdated(MAX_TRACKED_WORKFLOW_RUNS + 1, "completed");
      await Promise.resolve();
    });
    expect(showSpy).not.toHaveBeenCalled();
  });
});
