import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { playNotificationSound } from "../../../shared/audio/notification-sound";
import {
  WORKFLOW_PROGRESS_EVENT,
  WORKFLOW_RUN_UPDATED_EVENT,
  type WorkflowProgressEvent,
  type WorkflowRunUpdatedEvent,
} from "../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import {
  DEFAULT_NOTIFICATION_REMINDER,
  NOTIFICATION_REMINDER_STORAGE_KEY,
} from "../../../shared/i18n/i18n-constants";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import {
  AGENT_SESSION_CONTROL_EVENT,
  type AgentSessionControlEventEnvelope,
} from "../agent-control-events";
import {
  readAgentTimeline,
  type AgentSessionListItem,
} from "../agent-session-commands";
import type { AgentSessionNotificationTransport } from "./agent-session-notification-transport";
import {
  useAgentSessionNotifications,
  type WorkflowRunNotificationSnapshot,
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

const readAgentTimelineMock = vi.mocked(readAgentTimeline);
const mockedPlayNotificationSound = vi.mocked(playNotificationSound);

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

function Probe({
  projects = [{ id: 1, name: "RedWhisk" }],
  sessions,
  transport,
  workflowRuns,
}: {
  projects?: ReadonlyArray<{ id: number; name: string }>;
  sessions: ReadonlyArray<AgentSessionListItem>;
  transport: AgentSessionNotificationTransport;
  workflowRuns?: ReadonlyArray<WorkflowRunNotificationSnapshot>;
}) {
  useAgentSessionNotifications({
    projects,
    sessions,
    transport,
    workflowRuns,
  });
  return null;
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function emitEvent(eventName: string, payload: unknown): Promise<void> {
  const targets = mocks.listeners.filter((l) => l.eventName === eventName);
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
}: {
  projects?: ReadonlyArray<{ id: number; name: string }>;
  sessions?: ReadonlyArray<AgentSessionListItem>;
  transport: AgentSessionNotificationTransport;
  workflowRuns?: ReadonlyArray<WorkflowRunNotificationSnapshot>;
}) {
  const view = render(
    <I18nProvider fixedLocale="zh">
      <Probe
        projects={projects}
        sessions={sessions}
        transport={transport}
        workflowRuns={workflowRuns}
      />
    </I18nProvider>,
  );
  await flushMicrotasks();
  return {
    ...view,
    async update(next: {
      sessions?: ReadonlyArray<AgentSessionListItem>;
      workflowRuns?: ReadonlyArray<WorkflowRunNotificationSnapshot>;
    }) {
      view.rerender(
        <I18nProvider fixedLocale="zh">
          <Probe
            projects={projects}
            sessions={next.sessions ?? sessions}
            transport={transport}
            workflowRuns={next.workflowRuns ?? workflowRuns}
          />
        </I18nProvider>,
      );
      await flushMicrotasks();
    },
  };
}

function controlEnvelope(
  sessionId: number,
  seq: number,
  event: AgentSessionControlEventEnvelope["event"],
): AgentSessionControlEventEnvelope {
  return { projectId: 1, sessionId, seq, epoch: "epoch-1", event };
}

function wfRunEvent(
  runId: number,
  status: WorkflowRunUpdatedEvent["status"],
): WorkflowRunUpdatedEvent {
  return {
    projectId: 1,
    issueId: runId,
    runId,
    status,
    activeNodeId: null,
    anchorSessionId: null,
  };
}

function wfProgressEvent(
  override: Partial<WorkflowProgressEvent> &
    Pick<WorkflowProgressEvent, "eventType">,
): WorkflowProgressEvent {
  return {
    seq: 1,
    runId: 30,
    issueId: 42,
    projectId: 1,
    nodeId: "plan",
    attempt: 1,
    reworkCount: 0,
    payload: null,
    createdAt: 1_780_638_000_000,
    ...override,
  };
}

describe("useAgentSessionNotifications 全口径声音与触发", () => {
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

  it("保持 DEFAULT_NOTIFICATION_REMINDER = false，默认关闭时全路径静音但仍投递通知", async () => {
    expect(DEFAULT_NOTIFICATION_REMINDER).toBe(false);
    window.localStorage.removeItem(NOTIFICATION_REMINDER_STORAGE_KEY);
    const transport = createTransport(true);
    const tuiBase = makeAgentSession({
      sessionId: 101,
      displayMode: "tui",
      status: "running",
      attention: "none",
      isTurnRunning: true,
    });
    const view = await renderProbe({ sessions: [tuiBase], transport });

    await emitEvent(
      AGENT_SESSION_CONTROL_EVENT,
      controlEnvelope(2, 1, {
        type: "permission_requested",
        request: { id: "r1", kind: "tool", title: "Approve", actions: [] },
      }),
    );
    await emitEvent(
      AGENT_SESSION_CONTROL_EVENT,
      controlEnvelope(2, 2, {
        type: "turn_failed",
        turnId: "t1",
        error: "Boom",
      }),
    );
    await emitEvent(
      AGENT_SESSION_CONTROL_EVENT,
      controlEnvelope(2, 3, { type: "turn_completed", turnId: "t2" }),
    );
    await emitEvent(
      WORKFLOW_RUN_UPDATED_EVENT,
      wfRunEvent(88, "waiting_approval"),
    );
    await view.update({
      sessions: [{ ...tuiBase, attention: "requested", isTurnRunning: false }],
    });
    await view.update({
      sessions: [{ ...tuiBase, status: "crashed", isTurnRunning: false }],
    });

    expect(mockedPlayNotificationSound).not.toHaveBeenCalled();
    expect(transport.showInAppNotification).toHaveBeenCalledTimes(6);
  });

  it("结构化控制事件按 intent.level 播音：permission_requested/turn_failed 为 urgent，turn_completed 为 normal", async () => {
    const transport = createTransport(true);
    await renderProbe({ transport });

    await emitEvent(
      AGENT_SESSION_CONTROL_EVENT,
      controlEnvelope(2, 1, {
        type: "permission_requested",
        request: { id: "r1", kind: "tool", title: "Run cmd", actions: [] },
      }),
    );
    await emitEvent(
      AGENT_SESSION_CONTROL_EVENT,
      controlEnvelope(2, 2, {
        type: "turn_failed",
        turnId: "t1",
        error: "Failed",
      }),
    );
    await emitEvent(
      AGENT_SESSION_CONTROL_EVENT,
      controlEnvelope(2, 3, { type: "turn_completed", turnId: "t2" }),
    );

    expect(mockedPlayNotificationSound.mock.calls).toEqual([
      ["urgent"],
      ["urgent"],
      ["normal"],
    ]);
  });

  it("Workflow 更新事件与 dispatchWorkflowIntent 均透传 intent.level 播音", async () => {
    const transport = createTransport(true);
    const interactiveSession = makeAgentSession({
      sessionId: 201,
      sessionKind: "workflow_node",
      workflowRunNodeId: "run:70:chat",
      status: "running",
    });
    await renderProbe({
      sessions: [interactiveSession],
      transport,
      workflowRuns: [
        {
          id: 70,
          status: "running",
          nodes: [
            {
              nodeId: "chat",
              name: "对话节点",
              nodeType: "interactive",
              sessionId: 201,
            },
          ],
        },
      ],
    });

    await emitEvent(
      WORKFLOW_RUN_UPDATED_EVENT,
      wfRunEvent(70, "waiting_approval"),
    );
    await emitEvent(WORKFLOW_RUN_UPDATED_EVENT, wfRunEvent(71, "failed"));
    await emitEvent(WORKFLOW_RUN_UPDATED_EVENT, wfRunEvent(72, "completed"));
    await emitEvent(
      WORKFLOW_PROGRESS_EVENT,
      wfProgressEvent({
        runId: 73,
        eventType: "plan_revision_proposed",
        seq: 1,
        payload: { revisionId: 1, proposedByName: "架构师" },
      }),
    );
    await emitEvent(
      WORKFLOW_PROGRESS_EVENT,
      wfProgressEvent({
        runId: 74,
        eventType: "directive_completed",
        seq: 2,
        payload: { round: 1, memberName: "开发者" },
      }),
    );
    await emitEvent(
      AGENT_SESSION_CONTROL_EVENT,
      controlEnvelope(201, 1, { type: "turn_completed", turnId: "chat-t1" }),
    );

    expect(mockedPlayNotificationSound.mock.calls).toEqual([
      ["urgent"],
      ["urgent"],
      ["normal"],
      ["urgent"],
      ["normal"],
      ["normal"],
    ]);
  });

  it("基线建立后 workflowRuns prop 抢先刷新新 run 到终态/等待态时，随后事件不会被吞掉", async () => {
    const transport = createTransport(true);
    const view = await renderProbe({
      transport,
      workflowRuns: [{ id: 10, status: "waiting_approval" }],
    });

    // 初始基线中的 10 同态重发应被忽略
    await emitEvent(
      WORKFLOW_RUN_UPDATED_EVENT,
      wfRunEvent(10, "waiting_approval"),
    );
    expect(mockedPlayNotificationSound).not.toHaveBeenCalled();
    expect(transport.showInAppNotification).not.toHaveBeenCalled();

    // 基线建立后新 run 99 通过 prop 抢先刷新至 waiting_approval
    await view.update({
      workflowRuns: [
        { id: 10, status: "waiting_approval" },
        { id: 99, status: "waiting_approval" },
      ],
    });

    // 随后的 WORKFLOW_RUN_UPDATED_EVENT 不应被同状态去重吞掉
    await emitEvent(
      WORKFLOW_RUN_UPDATED_EVENT,
      wfRunEvent(99, "waiting_approval"),
    );
    expect(mockedPlayNotificationSound).toHaveBeenCalledTimes(1);
    expect(mockedPlayNotificationSound).toHaveBeenCalledWith("urgent");
    expect(transport.showInAppNotification).toHaveBeenCalledWith(
      expect.objectContaining({ key: "workflow-run:99:waiting_approval" }),
    );
  });

  it("初始 workflowRuns 尚未到达时已由事件见过的 runId，首份基线不预填覆盖", async () => {
    const transport = createTransport(true);
    const view = await renderProbe({ transport });

    // workflowRuns 尚未加载时，running 事件先将 run 120 记入 seenRunIds
    await emitEvent(WORKFLOW_RUN_UPDATED_EVENT, wfRunEvent(120, "running"));

    // 首次收到 workflowRuns prop，虽然 isInitialBaseline=true，但 120 已 seen，不应预填
    await view.update({
      workflowRuns: [{ id: 120, status: "waiting_approval" }],
    });

    await emitEvent(
      WORKFLOW_RUN_UPDATED_EVENT,
      wfRunEvent(120, "waiting_approval"),
    );
    expect(mockedPlayNotificationSound).toHaveBeenCalledTimes(1);
    expect(mockedPlayNotificationSound).toHaveBeenCalledWith("urgent");
    expect(transport.showInAppNotification).toHaveBeenCalledWith(
      expect.objectContaining({ key: "workflow-run:120:waiting_approval" }),
    );
  });

  it("sessions diff 中 running -> crashed 播 urgent 音，running -> closed 不播音", async () => {
    const transport = createTransport(false);
    const crashedBase = makeAgentSession({
      sessionId: 301,
      status: "running",
      projectName: "RedWhisk",
    });
    const closedBase = makeAgentSession({
      sessionId: 302,
      status: "running",
      projectName: "RedWhisk",
    });
    const view = await renderProbe({
      sessions: [crashedBase, closedBase],
      transport,
    });

    await view.update({
      sessions: [
        { ...crashedBase, status: "crashed" },
        { ...closedBase, status: "closed" },
      ],
    });

    expect(mockedPlayNotificationSound.mock.calls).toEqual([["urgent"]]);
    expect(transport.sendSystemNotification).toHaveBeenCalledTimes(2);
  });

  it("TUI 会话首次挂载不爆音；后续提问/完成/双命中合并按 level 播音并投递，二次触发不被旧 key 吞掉", async () => {
    const transport = createTransport(true);
    const tuiBase = makeAgentSession({
      sessionId: 401,
      displayMode: "tui",
      projectName: "RedWhisk",
      issueNumber: 15,
      status: "running",
      attention: "requested",
      isTurnRunning: false,
    });
    const view = await renderProbe({ sessions: [tuiBase], transport });

    // 首次挂载仅建立基线，不爆音不弹 toast
    expect(mockedPlayNotificationSound).not.toHaveBeenCalled();
    expect(transport.showInAppNotification).not.toHaveBeenCalled();

    // 回落并开始运行
    await view.update({
      sessions: [{ ...tuiBase, attention: "none", isTurnRunning: true }],
    });
    expect(mockedPlayNotificationSound).not.toHaveBeenCalled();

    // turn 完成：normal
    await view.update({
      sessions: [{ ...tuiBase, attention: "none", isTurnRunning: false }],
    });
    expect(mockedPlayNotificationSound).toHaveBeenLastCalledWith("normal");
    expect(transport.showInAppNotification).toHaveBeenCalledTimes(1);

    // 再次开始运行后同时触发 attention=requested 与 turn 完成：合并为单条 urgent
    await view.update({
      sessions: [{ ...tuiBase, attention: "none", isTurnRunning: true }],
    });
    await view.update({
      sessions: [{ ...tuiBase, attention: "requested", isTurnRunning: false }],
    });
    expect(mockedPlayNotificationSound).toHaveBeenCalledTimes(2);
    expect(mockedPlayNotificationSound).toHaveBeenLastCalledWith("urgent");
    expect(transport.showInAppNotification).toHaveBeenCalledTimes(2);

    // 回落后再次请求输入：新 key 可正常再次提醒
    await view.update({
      sessions: [{ ...tuiBase, attention: "none", isTurnRunning: false }],
    });
    await view.update({
      sessions: [{ ...tuiBase, attention: "requested", isTurnRunning: false }],
    });
    expect(mockedPlayNotificationSound).toHaveBeenCalledTimes(3);
    expect(mockedPlayNotificationSound).toHaveBeenLastCalledWith("urgent");
    expect(transport.showInAppNotification).toHaveBeenCalledTimes(3);
  });

  it("TUI 会话短时离开列表后携同 key 再次出现时由 notifiedKeys 去重不双报", async () => {
    const transport = createTransport(true);
    const view = await renderProbe({ sessions: [], transport });
    const session = makeAgentSession({
      sessionId: 402,
      displayMode: "tui",
      status: "running",
      attention: "requested",
      isTurnRunning: false,
    });

    // 首次出现触发 key = tui-session:402:attention:1
    await view.update({ sessions: [session] });
    expect(mockedPlayNotificationSound).toHaveBeenCalledTimes(1);
    expect(transport.showInAppNotification).toHaveBeenCalledTimes(1);

    // 列表短暂缺失后再重新出现，仍产生相同 key = tui-session:402:attention:1，应被去重
    await view.update({ sessions: [] });
    await view.update({ sessions: [session] });
    expect(mockedPlayNotificationSound).toHaveBeenCalledTimes(1);
    expect(transport.showInAppNotification).toHaveBeenCalledTimes(1);
  });

  it("TUI 会话无关联 issue 且 projectId 不在 projects 时回退 session.projectName 与无 issue 文案", async () => {
    const transport = createTransport(true);
    const tuiBase = makeAgentSession({
      sessionId: 403,
      displayMode: "tui",
      projectId: 99,
      projectName: "FallbackProj",
      issueNumber: null,
      status: "running",
      attention: "none",
      isTurnRunning: true,
    });
    const view = await renderProbe({
      projects: [{ id: 1, name: "RedWhisk" }],
      sessions: [tuiBase],
      transport,
    });

    await view.update({
      sessions: [{ ...tuiBase, isTurnRunning: false }],
    });
    expect(transport.showInAppNotification).toHaveBeenLastCalledWith(
      expect.objectContaining({
        title: "FallbackProj 会话已更新",
        body: "FallbackProj 终端会话已完成最新一轮输出。",
        level: "normal",
      }),
    );

    await view.update({
      sessions: [{ ...tuiBase, isTurnRunning: false, attention: "requested" }],
    });
    expect(transport.showInAppNotification).toHaveBeenLastCalledWith(
      expect.objectContaining({
        title: "FallbackProj 需要你的输入",
        body: "FallbackProj 终端会话正在等待你的确认或输入。",
        level: "urgent",
      }),
    );
  });
});
