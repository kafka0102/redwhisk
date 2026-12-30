import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { playNotificationSound } from "../../../shared/audio/notification-sound";
import {
  WORKFLOW_RUN_UPDATED_EVENT,
  type WorkflowRunUpdatedEvent,
} from "../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { NOTIFICATION_REMINDER_STORAGE_KEY } from "../../../shared/i18n/i18n-constants";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import {
  readAgentTimeline,
  type AgentSessionListItem,
} from "../agent-session-commands";
import {
  AGENT_SESSION_CONTROL_EVENT,
  type AgentSessionControlEventEnvelope,
} from "../agent-control-events";
import type { AgentSessionNotificationTransport } from "./agent-session-notification-transport";
import { useAgentSessionNotifications } from "./use-agent-session-notifications";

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

const readAgentTimelineMock = vi.mocked(readAgentTimeline);
const mockedPlayNotificationSound = vi.mocked(playNotificationSound);

function Probe({
  projects,
  sessions,
  transport,
  workflowRuns,
  activeWorkflowRunId,
}: {
  projects: ReadonlyArray<{ id: number; name: string }>;
  sessions: ReadonlyArray<AgentSessionListItem>;
  transport: AgentSessionNotificationTransport;
  workflowRuns?: ReadonlyArray<{
    id: number;
    status: WorkflowRunUpdatedEvent["status"];
  }>;
  activeWorkflowRunId?: number | null;
}) {
  useAgentSessionNotifications({
    projects,
    sessions,
    transport,
    workflowRuns,
    activeWorkflowRunId,
  });
  return null;
}

function createTransport(
  isWindowFocused: boolean,
): AgentSessionNotificationTransport {
  return {
    dismissInAppNotification: vi.fn(),
    isWindowFocused: vi.fn().mockResolvedValue(isWindowFocused),
    requestAttention: vi.fn().mockResolvedValue(undefined),
    sendSystemNotification: vi.fn().mockResolvedValue(undefined),
    showInAppNotification: vi.fn(),
  };
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function emitEvent(eventName: string, payload: unknown): Promise<void> {
  const targets = mocks.listeners.filter(
    (item) => item.eventName === eventName,
  );
  await act(async () => {
    for (const target of targets) {
      target.callback({ payload });
    }
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function renderProbe({
  projects = [{ id: 1, name: "RedWhisk" }],
  sessions = [],
  transport,
  workflowRuns,
  activeWorkflowRunId,
}: {
  projects?: ReadonlyArray<{ id: number; name: string }>;
  sessions?: ReadonlyArray<AgentSessionListItem>;
  transport: AgentSessionNotificationTransport;
  workflowRuns?: ReadonlyArray<{
    id: number;
    status: WorkflowRunUpdatedEvent["status"];
  }>;
  activeWorkflowRunId?: number | null;
}) {
  const result = render(
    <I18nProvider fixedLocale="zh">
      <Probe
        projects={projects}
        sessions={sessions}
        transport={transport}
        workflowRuns={workflowRuns}
        activeWorkflowRunId={activeWorkflowRunId}
      />
    </I18nProvider>,
  );
  await flushMicrotasks();
  return {
    ...result,
    async updateProbe(next: {
      sessions?: ReadonlyArray<AgentSessionListItem>;
      workflowRuns?: ReadonlyArray<{
        id: number;
        status: WorkflowRunUpdatedEvent["status"];
      }>;
      activeWorkflowRunId?: number | null;
    }) {
      result.rerender(
        <I18nProvider fixedLocale="zh">
          <Probe
            projects={projects}
            sessions={next.sessions ?? sessions}
            transport={transport}
            workflowRuns={
              "workflowRuns" in next ? next.workflowRuns : workflowRuns
            }
            activeWorkflowRunId={
              "activeWorkflowRunId" in next
                ? next.activeWorkflowRunId
                : activeWorkflowRunId
            }
          />
        </I18nProvider>,
      );
      await flushMicrotasks();
    },
    async updateSessions(nextSessions: ReadonlyArray<AgentSessionListItem>) {
      result.rerender(
        <I18nProvider fixedLocale="zh">
          <Probe
            projects={projects}
            sessions={nextSessions}
            transport={transport}
            workflowRuns={workflowRuns}
            activeWorkflowRunId={activeWorkflowRunId}
          />
        </I18nProvider>,
      );
      await flushMicrotasks();
    },
  };
}

function wfRunEvent(
  override: Partial<WorkflowRunUpdatedEvent>,
): WorkflowRunUpdatedEvent {
  return {
    projectId: 1,
    issueId: 42,
    runId: 30,
    status: "completed",
    activeNodeId: null,
    anchorSessionId: 501,
    ...override,
  };
}

function controlEnvelope(
  sessionId: number,
  seq: number,
  event: AgentSessionControlEventEnvelope["event"],
): AgentSessionControlEventEnvelope {
  return {
    projectId: 1,
    sessionId,
    seq,
    epoch: "epoch-1",
    event,
  };
}

function makeSessionItem(
  sessionId: number,
  status: "running" | "closed" | "crashed",
  sessionKind: AgentSessionListItem["sessionKind"],
): AgentSessionListItem {
  return makeAgentSession({
    sessionId,
    projectId: 1,
    projectName: "RedWhisk",
    status,
    sessionKind,
    isTurnRunning: status === "running",
    closedAt: status === "running" ? null : 1_780_638_000_000,
    issueId: sessionKind === "standalone" ? null : 42,
    issueNumber: sessionKind === "standalone" ? null : 42,
    title: `Session ${sessionId}`,
  });
}

describe("useAgentSessionNotifications 工作流与 workflow_node 隔离", () => {
  beforeEach(() => {
    mocks.listeners.length = 0;
    mocks.unlisten.mockClear();
    readAgentTimelineMock.mockReset().mockResolvedValue({
      items: [],
      effort: null,
      model: null,
    });
    mockedPlayNotificationSound.mockReset();
    window.localStorage.setItem(NOTIFICATION_REMINDER_STORAGE_KEY, "true");
  });

  it("completed 聚焦走应用内通知且响提示音，失焦 waiting_approval/failed 走系统通知+requestAttention", async () => {
    const focusedTransport = createTransport(true);
    const focused = await renderProbe({ transport: focusedTransport });

    await emitEvent(WORKFLOW_RUN_UPDATED_EVENT, wfRunEvent({ runId: 10 }));
    expect(mockedPlayNotificationSound).toHaveBeenCalledTimes(1);
    expect(focusedTransport.showInAppNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        key: "workflow-run:10:completed",
        level: "normal",
        title: "RedWhisk 工作流已完成",
      }),
    );
    expect(focusedTransport.requestAttention).not.toHaveBeenCalled();
    expect(focusedTransport.sendSystemNotification).not.toHaveBeenCalled();

    // running / cancelled 不响音也不发通知
    await emitEvent(
      WORKFLOW_RUN_UPDATED_EVENT,
      wfRunEvent({ runId: 11, status: "running" }),
    );
    await emitEvent(
      WORKFLOW_RUN_UPDATED_EVENT,
      wfRunEvent({ runId: 11, status: "cancelled" }),
    );
    expect(mockedPlayNotificationSound).toHaveBeenCalledTimes(1);
    expect(focusedTransport.showInAppNotification).toHaveBeenCalledTimes(1);
    focused.unmount();

    mocks.listeners.length = 0;
    mockedPlayNotificationSound.mockReset();
    const blurredTransport = createTransport(false);
    await renderProbe({ projects: [], transport: blurredTransport });

    await emitEvent(
      WORKFLOW_RUN_UPDATED_EVENT,
      wfRunEvent({ projectId: 99, runId: 20, status: "waiting_approval" }),
    );
    await emitEvent(
      WORKFLOW_RUN_UPDATED_EVENT,
      wfRunEvent({ projectId: 99, runId: 21, status: "failed" }),
    );
    expect(mockedPlayNotificationSound).toHaveBeenCalledTimes(2);
    expect(blurredTransport.showInAppNotification).not.toHaveBeenCalled();
    expect(blurredTransport.requestAttention).toHaveBeenNthCalledWith(
      1,
      "urgent",
    );
    expect(blurredTransport.requestAttention).toHaveBeenNthCalledWith(
      2,
      "urgent",
    );
    expect(blurredTransport.sendSystemNotification).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        key: "workflow-run:20:waiting_approval",
        level: "urgent",
        title: "当前项目 工作流等待确认",
      }),
    );
    expect(blurredTransport.sendSystemNotification).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        key: "workflow-run:21:failed",
        level: "urgent",
        title: "当前项目 工作流执行失败",
      }),
    );
  });

  it("notificationReminder 关闭时静音但仍投递通知", async () => {
    window.localStorage.setItem(NOTIFICATION_REMINDER_STORAGE_KEY, "false");
    const transport = createTransport(false);
    await renderProbe({ transport });

    await emitEvent(WORKFLOW_RUN_UPDATED_EVENT, wfRunEvent({ runId: 33 }));
    expect(mockedPlayNotificationSound).not.toHaveBeenCalled();
    expect(transport.requestAttention).toHaveBeenCalledWith("normal");
    expect(transport.sendSystemNotification).toHaveBeenCalledWith(
      expect.objectContaining({ key: "workflow-run:33:completed" }),
    );
  });

  it("同状态重复事件去重不双响，重开 running 后二次 completed 再次响音并通知", async () => {
    const transport = createTransport(true);
    await renderProbe({ transport });

    await emitEvent(WORKFLOW_RUN_UPDATED_EVENT, wfRunEvent({ runId: 40 }));
    await emitEvent(WORKFLOW_RUN_UPDATED_EVENT, wfRunEvent({ runId: 40 }));
    expect(mockedPlayNotificationSound).toHaveBeenCalledTimes(1);
    expect(transport.showInAppNotification).toHaveBeenCalledTimes(1);

    await emitEvent(
      WORKFLOW_RUN_UPDATED_EVENT,
      wfRunEvent({ runId: 40, status: "running" }),
    );
    await emitEvent(WORKFLOW_RUN_UPDATED_EVENT, wfRunEvent({ runId: 40 }));
    expect(mockedPlayNotificationSound).toHaveBeenCalledTimes(2);
    expect(transport.showInAppNotification).toHaveBeenCalledTimes(2);
  });

  it("workflow_node 抑制 turn_completed 与 running->closed，保留 permission_requested 与 crashed；普通会话不受影响", async () => {
    const transport = createTransport(false);
    const wfRunning = makeSessionItem(501, "running", "workflow_node");
    const normalRunning = makeSessionItem(601, "running", "single_execution");
    const view = await renderProbe({
      sessions: [wfRunning, normalRunning],
      transport,
    });

    // workflow_node turn_completed 被抑制
    await emitEvent(
      AGENT_SESSION_CONTROL_EVENT,
      controlEnvelope(501, 1, {
        type: "turn_completed",
        turnId: "t1",
      }),
    );
    expect(mockedPlayNotificationSound).not.toHaveBeenCalled();
    expect(transport.sendSystemNotification).not.toHaveBeenCalled();

    // workflow_node permission_requested 保留紧急提醒与 urgent 提示音
    await emitEvent(
      AGENT_SESSION_CONTROL_EVENT,
      controlEnvelope(501, 2, {
        type: "permission_requested",
        request: {
          id: "req-wf",
          kind: "tool",
          title: "Approve workflow tool",
          actions: [],
        },
      }),
    );
    expect(transport.sendSystemNotification).toHaveBeenCalledTimes(1);
    expect(transport.requestAttention).toHaveBeenLastCalledWith("urgent");
    expect(mockedPlayNotificationSound).toHaveBeenCalledTimes(1);
    expect(mockedPlayNotificationSound).toHaveBeenLastCalledWith("urgent");

    // workflow_node running -> closed 被抑制，普通会话 running -> closed 正常通知且不响音
    await view.updateSessions([
      makeSessionItem(501, "closed", "workflow_node"),
      makeSessionItem(601, "closed", "single_execution"),
    ]);
    expect(transport.sendSystemNotification).toHaveBeenCalledTimes(2);
    expect(transport.sendSystemNotification).toHaveBeenLastCalledWith(
      expect.objectContaining({ key: "agent-session-status:601:closed" }),
    );
    expect(mockedPlayNotificationSound).toHaveBeenCalledTimes(1);

    // 普通会话 turn_completed 正常响音并通知
    await emitEvent(
      AGENT_SESSION_CONTROL_EVENT,
      controlEnvelope(601, 1, {
        type: "turn_completed",
        turnId: "t2",
      }),
    );
    expect(mockedPlayNotificationSound).toHaveBeenCalledTimes(2);
    expect(mockedPlayNotificationSound).toHaveBeenLastCalledWith("normal");
    expect(transport.sendSystemNotification).toHaveBeenCalledTimes(3);

    // workflow_node running -> crashed 保留紧急提醒与 urgent 提示音
    const wfRunningAgain = makeSessionItem(502, "running", "workflow_node");
    await view.updateSessions([wfRunningAgain]);
    await view.updateSessions([
      makeSessionItem(502, "crashed", "workflow_node"),
    ]);
    expect(transport.sendSystemNotification).toHaveBeenCalledTimes(4);
    expect(transport.sendSystemNotification).toHaveBeenLastCalledWith(
      expect.objectContaining({ key: "agent-session-status:502:crashed" }),
    );
    expect(mockedPlayNotificationSound).toHaveBeenCalledTimes(3);
    expect(mockedPlayNotificationSound).toHaveBeenLastCalledWith("urgent");
  });

  it("退回上游进入 running 或 cancelled 时立即 dismiss 对应工作流 toast", async () => {
    const transport = createTransport(true);
    await renderProbe({ transport });

    await emitEvent(
      WORKFLOW_RUN_UPDATED_EVENT,
      wfRunEvent({ runId: 30, status: "waiting_approval" }),
    );
    expect(transport.showInAppNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        body: "运行 #30 需要人工介入或确认。",
        key: "workflow-run:30:waiting_approval",
        level: "urgent",
        toastId: "workflow-run:30",
      }),
    );

    await emitEvent(
      WORKFLOW_RUN_UPDATED_EVENT,
      wfRunEvent({ runId: 30, status: "running" }),
    );
    expect(transport.dismissInAppNotification).toHaveBeenNthCalledWith(
      1,
      "workflow-run:30",
    );

    await emitEvent(
      WORKFLOW_RUN_UPDATED_EVENT,
      wfRunEvent({ runId: 30, status: "cancelled" }),
    );
    expect(transport.dismissInAppNotification).toHaveBeenNthCalledWith(
      2,
      "workflow-run:30",
    );
  });

  it("waiting_approval 异步判定焦点期间收到 running 时取消在途投递不回弹", async () => {
    let resolveFocused!: (focused: boolean) => void;
    const focusedTransport = createTransport(true);
    vi.mocked(focusedTransport.isWindowFocused).mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveFocused = resolve;
        }),
    );
    const view = await renderProbe({ transport: focusedTransport });

    await emitEvent(
      WORKFLOW_RUN_UPDATED_EVENT,
      wfRunEvent({ runId: 31, status: "waiting_approval" }),
    );
    await emitEvent(
      WORKFLOW_RUN_UPDATED_EVENT,
      wfRunEvent({ runId: 31, status: "running" }),
    );
    await act(async () => {
      resolveFocused(true);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(focusedTransport.showInAppNotification).not.toHaveBeenCalled();
    expect(focusedTransport.sendSystemNotification).not.toHaveBeenCalled();
    expect(focusedTransport.requestAttention).not.toHaveBeenCalled();
    view.unmount();

    mocks.listeners.length = 0;
    let resolveBlurred!: (focused: boolean) => void;
    const blurredTransport = createTransport(false);
    vi.mocked(blurredTransport.isWindowFocused).mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveBlurred = resolve;
        }),
    );
    await renderProbe({ transport: blurredTransport });

    await emitEvent(
      WORKFLOW_RUN_UPDATED_EVENT,
      wfRunEvent({ runId: 32, status: "waiting_approval" }),
    );
    await emitEvent(
      WORKFLOW_RUN_UPDATED_EVENT,
      wfRunEvent({ runId: 32, status: "running" }),
    );
    await act(async () => {
      resolveBlurred(false);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(blurredTransport.showInAppNotification).not.toHaveBeenCalled();
    expect(blurredTransport.sendSystemNotification).not.toHaveBeenCalled();
    expect(blurredTransport.requestAttention).not.toHaveBeenCalled();
  });

  it("重复同态 waiting_approval 不会取消首个在途投递", async () => {
    let resolveFocused!: (focused: boolean) => void;
    const transport = createTransport(true);
    vi.mocked(transport.isWindowFocused).mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveFocused = resolve;
        }),
    );
    await renderProbe({ transport });

    await emitEvent(
      WORKFLOW_RUN_UPDATED_EVENT,
      wfRunEvent({ runId: 34, status: "waiting_approval" }),
    );
    await emitEvent(
      WORKFLOW_RUN_UPDATED_EVENT,
      wfRunEvent({ runId: 34, status: "waiting_approval" }),
    );
    await act(async () => {
      resolveFocused(true);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(transport.showInAppNotification).toHaveBeenCalledTimes(1);
    expect(transport.showInAppNotification).toHaveBeenCalledWith(
      expect.objectContaining({ toastId: "workflow-run:34" }),
    );
  });

  it("窗口聚焦且正在查看该 Run 时抑制应用内 toast 但保留提示音与失焦系统通知，切入时 dismiss 旧 toast", async () => {
    const focusedTransport = createTransport(true);
    const view = await renderProbe({
      transport: focusedTransport,
      activeWorkflowRunId: 30,
    });

    await emitEvent(
      WORKFLOW_RUN_UPDATED_EVENT,
      wfRunEvent({ runId: 30, status: "waiting_approval" }),
    );
    expect(mockedPlayNotificationSound).toHaveBeenCalledTimes(1);
    expect(focusedTransport.showInAppNotification).not.toHaveBeenCalled();

    // 切到其他 Run 后，30 的新状态正常弹应用内 toast
    await view.updateProbe({ activeWorkflowRunId: 99 });
    await emitEvent(
      WORKFLOW_RUN_UPDATED_EVENT,
      wfRunEvent({ runId: 30, status: "failed" }),
    );
    expect(focusedTransport.showInAppNotification).toHaveBeenCalledTimes(1);
    expect(focusedTransport.showInAppNotification).toHaveBeenLastCalledWith(
      expect.objectContaining({
        key: "workflow-run:30:failed",
        toastId: "workflow-run:30",
      }),
    );

    // 切回 30 时立即关闭既有 toast
    await view.updateProbe({ activeWorkflowRunId: 30 });
    expect(focusedTransport.dismissInAppNotification).toHaveBeenCalledWith(
      "workflow-run:30",
    );

    // 窗口失焦时即使停留在该 Run 上也发系统通知与 attention
    view.unmount();
    mocks.listeners.length = 0;
    mockedPlayNotificationSound.mockReset();
    const blurredTransport = createTransport(false);
    await renderProbe({
      transport: blurredTransport,
      activeWorkflowRunId: 30,
    });
    await emitEvent(
      WORKFLOW_RUN_UPDATED_EVENT,
      wfRunEvent({ runId: 30, status: "waiting_approval" }),
    );
    expect(mockedPlayNotificationSound).toHaveBeenCalledTimes(1);
    expect(blurredTransport.requestAttention).toHaveBeenCalledWith("urgent");
    expect(blurredTransport.sendSystemNotification).toHaveBeenCalledWith(
      expect.objectContaining({ key: "workflow-run:30:waiting_approval" }),
    );
  });

  it("初始 workflowRuns 快照为 waiting_approval 时忽略同态重发事件，running 跃迁与快照复位正常生效", async () => {
    const transport = createTransport(true);
    const view = await renderProbe({
      transport,
      workflowRuns: [
        { id: 50, status: "waiting_approval" },
        { id: 51, status: "running" },
      ],
    });

    // 50 挂载时已处于 waiting_approval，同态重发事件不响音不弹 toast
    await emitEvent(
      WORKFLOW_RUN_UPDATED_EVENT,
      wfRunEvent({ runId: 50, status: "waiting_approval" }),
    );
    expect(mockedPlayNotificationSound).not.toHaveBeenCalled();
    expect(transport.showInAppNotification).not.toHaveBeenCalled();

    // 51 挂载时为 running，快照先刷新为 waiting_approval 后，紧随事件仍正常通知
    await view.updateProbe({
      workflowRuns: [
        { id: 50, status: "waiting_approval" },
        { id: 51, status: "waiting_approval" },
      ],
    });
    await emitEvent(
      WORKFLOW_RUN_UPDATED_EVENT,
      wfRunEvent({ runId: 51, status: "waiting_approval" }),
    );
    expect(mockedPlayNotificationSound).toHaveBeenCalledTimes(1);
    expect(transport.showInAppNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        key: "workflow-run:51:waiting_approval",
        toastId: "workflow-run:51",
      }),
    );

    // 快照中 51 变为 running，应清除状态并 dismiss 旧 toast
    vi.mocked(transport.dismissInAppNotification).mockClear();
    await view.updateProbe({
      workflowRuns: [
        { id: 50, status: "waiting_approval" },
        { id: 51, status: "running" },
      ],
    });
    expect(transport.dismissInAppNotification).toHaveBeenCalledWith(
      "workflow-run:51",
    );

    // 快照再次为 running 时不重复 dismiss
    vi.mocked(transport.dismissInAppNotification).mockClear();
    await view.updateProbe({
      workflowRuns: [
        { id: 50, status: "cancelled" },
        { id: 51, status: "running" },
      ],
    });
    expect(transport.dismissInAppNotification).toHaveBeenCalledTimes(1);
    expect(transport.dismissInAppNotification).toHaveBeenCalledWith(
      "workflow-run:50",
    );

    // 51 再次进入 waiting_approval 仍可触发通知
    await emitEvent(
      WORKFLOW_RUN_UPDATED_EVENT,
      wfRunEvent({ runId: 51, status: "waiting_approval" }),
    );
    expect(mockedPlayNotificationSound).toHaveBeenCalledTimes(2);
  });

  it("isWindowFocused 抛出异常回落应用内通知时仍遵守 activeWorkflowRunId 抑制与 running 取消", async () => {
    const transport = createTransport(false);
    vi.mocked(transport.isWindowFocused).mockRejectedValueOnce(
      new Error("window unavailable"),
    );
    const view = await renderProbe({
      transport,
      activeWorkflowRunId: 60,
    });

    await emitEvent(
      WORKFLOW_RUN_UPDATED_EVENT,
      wfRunEvent({ runId: 60, status: "waiting_approval" }),
    );
    expect(transport.showInAppNotification).not.toHaveBeenCalled();

    let rejectFocus!: (error: Error) => void;
    vi.mocked(transport.isWindowFocused).mockImplementationOnce(
      () =>
        new Promise<boolean>((_, reject) => {
          rejectFocus = reject;
        }),
    );
    await view.updateProbe({ activeWorkflowRunId: null });
    await emitEvent(
      WORKFLOW_RUN_UPDATED_EVENT,
      wfRunEvent({ runId: 61, status: "waiting_approval" }),
    );
    await emitEvent(
      WORKFLOW_RUN_UPDATED_EVENT,
      wfRunEvent({ runId: 61, status: "running" }),
    );
    await act(async () => {
      rejectFocus(new Error("window unavailable"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(transport.showInAppNotification).not.toHaveBeenCalled();
  });
});
