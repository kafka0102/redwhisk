import { act, render, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { playNotificationSound } from "../../../shared/audio/notification-sound";
import {
  WORKFLOW_PROGRESS_EVENT,
  type WorkflowProgressEvent,
} from "../../../shared/commands/workflow-run-commands";
import { I18nProvider, useI18n } from "../../../shared/i18n/i18n";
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
import type { TimelineHistoryItem } from "../agent-stream-types";
import * as notificationHelpers from "./agent-session-notification-helpers";
import type { AgentSessionNotificationTransport } from "./agent-session-notification-transport";
import {
  MAX_NOTIFIED_KEYS,
  MAX_TRACKED_WORKFLOW_RUNS,
  pruneTrackedWorkflowRuns,
  recordNotifiedKey,
  touchTrackedWorkflowRun,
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
  workflowRuns?: ReadonlyArray<WorkflowRunNotificationSnapshot>;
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
  activeWorkflowRunId,
}: {
  projects?: ReadonlyArray<{ id: number; name: string }>;
  sessions?: ReadonlyArray<AgentSessionListItem>;
  transport: AgentSessionNotificationTransport;
  workflowRuns?: ReadonlyArray<WorkflowRunNotificationSnapshot>;
  activeWorkflowRunId?: number | null;
}) {
  const view = render(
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
    ...view,
    async updateSessions(nextSessions: ReadonlyArray<AgentSessionListItem>) {
      view.rerender(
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
    async updateActiveRun(nextRunId: number | null) {
      view.rerender(
        <I18nProvider fixedLocale="zh">
          <Probe
            projects={projects}
            sessions={sessions}
            transport={transport}
            workflowRuns={workflowRuns}
            activeWorkflowRunId={nextRunId}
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
  projectId = 1,
): AgentSessionControlEventEnvelope {
  return { projectId, sessionId, seq, epoch: "epoch-1", event };
}

function progressEvent(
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

function makeSession(
  sessionId: number,
  sessionKind: AgentSessionListItem["sessionKind"],
  status: "running" | "closed" | "crashed" = "running",
  workflowRunNodeId: string | null = null,
): AgentSessionListItem {
  return makeAgentSession({
    sessionId,
    projectId: 1,
    projectName: "RedWhisk",
    status,
    sessionKind,
    workflowRunNodeId,
    isTurnRunning: status === "running",
    closedAt: status === "running" ? null : 1_780_638_000_000,
    issueId: sessionKind === "standalone" ? null : 42,
    issueNumber: sessionKind === "standalone" ? null : 42,
    title: `Session ${sessionId}`,
  });
}

describe("useAgentSessionNotifications 小队工作流通知与拆分解耦", () => {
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

  it("原样 re-export agent-session-notification-helpers 公开符号且卸载释放监听", async () => {
    expect(MAX_NOTIFIED_KEYS).toBe(notificationHelpers.MAX_NOTIFIED_KEYS);
    expect(MAX_TRACKED_WORKFLOW_RUNS).toBe(
      notificationHelpers.MAX_TRACKED_WORKFLOW_RUNS,
    );
    expect(touchTrackedWorkflowRun).toBe(
      notificationHelpers.touchTrackedWorkflowRun,
    );
    expect(pruneTrackedWorkflowRuns).toBe(
      notificationHelpers.pruneTrackedWorkflowRuns,
    );
    expect(recordNotifiedKey).toBe(notificationHelpers.recordNotifiedKey);

    const view = await renderProbe({
      transport: createTransport(true),
      workflowRuns: [{ id: 1, status: "running" }],
    });
    const registered = mocks.listeners.length;
    expect(
      mocks.listeners.some((l) => l.eventName === WORKFLOW_PROGRESS_EVENT),
    ).toBe(true);
    view.unmount();
    expect(mocks.unlisten).toHaveBeenCalledTimes(registered);
  });

  it("interactive 节点 turn_completed 支持首/非首节点、无 turnId 多轮不碰撞、聚焦抑 toast 仍响音及失焦系统通知", async () => {
    const transport = createTransport(true);
    const workflowRuns: WorkflowRunNotificationSnapshot[] = [
      {
        id: 30,
        status: "running",
        activeNodeId: "n2",
        nodes: [
          {
            nodeId: "n1",
            name: "需求澄清",
            nodeType: "interactive",
            sessionId: 501,
          },
          {
            nodeId: "n2",
            name: "方案评审",
            nodeType: "interactive",
            sessionId: 502,
          },
          {
            nodeId: "n3",
            name: "待分配交互",
            nodeType: "interactive",
            sessionId: null,
          },
          {
            nodeId: "n4",
            name: "自动实现",
            nodeType: "agent",
            sessionId: 503,
          },
        ],
      },
    ];
    const view = await renderProbe({
      projects: [],
      sessions: [
        makeSession(
          501,
          "workflow_node",
          "running",
          "run:30:node:n1:attempt:1",
        ),
        makeSession(
          502,
          "workflow_node",
          "running",
          "run:30:node:n2:attempt:1",
        ),
        makeSession(
          503,
          "workflow_node",
          "running",
          "run:30:node:n4:attempt:1",
        ),
      ],
      transport,
      workflowRuns,
      activeWorkflowRunId: 30,
    });

    // 聚焦当前 Run：抑 toast，但仍响音（首节点且缺省 project 映射时回退 sessionMeta.projectName）
    await emitEvent(
      AGENT_SESSION_CONTROL_EVENT,
      controlEnvelope(501, 1, { type: "turn_completed", turnId: "t1" }, 99),
    );
    expect(mockedPlayNotificationSound).toHaveBeenCalledTimes(1);
    expect(transport.showInAppNotification).not.toHaveBeenCalled();

    // 同 turnId 重复事件去重不双响
    await emitEvent(
      AGENT_SESSION_CONTROL_EVENT,
      controlEnvelope(501, 2, { type: "turn_completed", turnId: "t1" }, 99),
    );
    expect(mockedPlayNotificationSound).toHaveBeenCalledTimes(1);

    // 切到他处：非首节点无 turnId 退回 envelope.seq 多轮不碰撞
    await view.updateActiveRun(99);
    await emitEvent(
      AGENT_SESSION_CONTROL_EVENT,
      controlEnvelope(502, 10, { type: "turn_completed", turnId: null }, 99),
    );
    await emitEvent(
      AGENT_SESSION_CONTROL_EVENT,
      controlEnvelope(502, 11, { type: "turn_completed", turnId: null }, 99),
    );
    expect(mockedPlayNotificationSound).toHaveBeenCalledTimes(3);
    expect(transport.showInAppNotification).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        key: "workflow-interactive:30:502:10",
        toastId: "workflow-run:30",
        level: "normal",
        title: "RedWhisk 等待回复或确认",
        body: "节点「方案评审」已完成本轮回复，请查看并回复或推进下一步。",
      }),
    );
    expect(transport.showInAppNotification).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ key: "workflow-interactive:30:502:11" }),
    );

    // 非 interactive 的 agent 节点继续抑制
    await emitEvent(
      AGENT_SESSION_CONTROL_EVENT,
      controlEnvelope(503, 1, { type: "turn_completed", turnId: "a1" }, 99),
    );
    expect(mockedPlayNotificationSound).toHaveBeenCalledTimes(3);
    expect(transport.showInAppNotification).toHaveBeenCalledTimes(2);
    view.unmount();

    // 静音与失焦系统通知 + requestAttention("normal")
    mocks.listeners.length = 0;
    mockedPlayNotificationSound.mockReset();
    window.localStorage.setItem(NOTIFICATION_REMINDER_STORAGE_KEY, "false");
    const blurredTransport = createTransport(false);
    await renderProbe({
      sessions: [
        makeSession(
          501,
          "workflow_node",
          "running",
          "run:30:node:n1:attempt:1",
        ),
      ],
      transport: blurredTransport,
      workflowRuns,
    });
    await emitEvent(
      AGENT_SESSION_CONTROL_EVENT,
      controlEnvelope(501, 5, { type: "turn_completed", turnId: "t5" }),
    );
    expect(mockedPlayNotificationSound).not.toHaveBeenCalled();
    expect(blurredTransport.requestAttention).toHaveBeenCalledWith("normal");
    expect(blurredTransport.sendSystemNotification).toHaveBeenCalledWith(
      expect.objectContaining({ key: "workflow-interactive:30:501:t5" }),
    );
  });

  it("user_steer 递增 deliverySeq 取消在途 interactive 投递并 dismiss 同 runId toast", async () => {
    let resolveFocused!: (focused: boolean) => void;
    const transport = createTransport(true);
    vi.mocked(transport.isWindowFocused).mockImplementationOnce(
      () => new Promise<boolean>((resolve) => (resolveFocused = resolve)),
    );
    await renderProbe({
      sessions: [
        makeSession(
          501,
          "workflow_node",
          "running",
          "run:30:node:n1:attempt:1",
        ),
      ],
      transport,
      workflowRuns: [
        {
          id: 30,
          status: "running",
          nodes: [
            {
              nodeId: "n1",
              name: "需求澄清",
              nodeType: "interactive",
              sessionId: 501,
            },
          ],
        },
      ],
    });
    await emitEvent(
      AGENT_SESSION_CONTROL_EVENT,
      controlEnvelope(501, 1, { type: "turn_completed", turnId: "t-steer" }),
    );
    await emitEvent(
      WORKFLOW_PROGRESS_EVENT,
      progressEvent({ runId: 30, eventType: "user_steer", seq: 2 }),
    );
    expect(transport.dismissInAppNotification).toHaveBeenCalledWith(
      "workflow-run:30",
    );
    await act(async () => {
      resolveFocused(true);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(transport.showInAppNotification).not.toHaveBeenCalled();
  });

  it("plan_revision_proposed 走 urgent 通知且 applied/rejected 取消在途投递并 dismiss toast", async () => {
    const transport = createTransport(true);
    const view = await renderProbe({
      transport,
      activeWorkflowRunId: 30,
    });

    // 聚焦当前 Run 抑 toast 仍响音
    await emitEvent(
      WORKFLOW_PROGRESS_EVENT,
      progressEvent({
        eventType: "plan_revision_proposed",
        seq: 10,
        payload: { revisionId: 77, proposedByName: "架构师" },
      }),
    );
    expect(mockedPlayNotificationSound).toHaveBeenCalledTimes(1);
    expect(transport.showInAppNotification).not.toHaveBeenCalled();

    // 重复 revisionId 去重
    await emitEvent(
      WORKFLOW_PROGRESS_EVENT,
      progressEvent({
        eventType: "plan_revision_proposed",
        seq: 11,
        payload: { revisionId: 77, proposedByName: "架构师" },
      }),
    );
    expect(mockedPlayNotificationSound).toHaveBeenCalledTimes(1);

    // 切到他处 + 缺失 proposedByName / revisionId 回退 event.seq
    await view.updateActiveRun(99);
    await emitEvent(
      WORKFLOW_PROGRESS_EVENT,
      progressEvent({
        eventType: "plan_revision_proposed",
        seq: 12,
        payload: { proposedByName: "  " },
      }),
    );
    expect(transport.showInAppNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        key: "workflow-plan-revision:30:12",
        toastId: "workflow-run:30",
        level: "urgent",
        title: "RedWhisk 待审批计划修订",
        body: "运行 #30 提交了计划修订提案，请确认是否采纳。",
      }),
    );

    // applied / rejected 均撤回并取消在途异步投递
    vi.mocked(transport.dismissInAppNotification).mockClear();
    let resolveAppliedFocus!: (focused: boolean) => void;
    vi.mocked(transport.isWindowFocused).mockImplementationOnce(
      () => new Promise<boolean>((resolve) => (resolveAppliedFocus = resolve)),
    );
    await emitEvent(
      WORKFLOW_PROGRESS_EVENT,
      progressEvent({
        eventType: "plan_revision_proposed",
        seq: 13,
        payload: { revisionId: 78, proposedByName: "架构师" },
      }),
    );
    await emitEvent(
      WORKFLOW_PROGRESS_EVENT,
      progressEvent({ eventType: "plan_revision_applied", seq: 14 }),
    );
    expect(transport.dismissInAppNotification).toHaveBeenNthCalledWith(
      1,
      "workflow-run:30",
    );
    await act(async () => {
      resolveAppliedFocus(true);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(transport.showInAppNotification).toHaveBeenCalledTimes(1);

    let resolveRejectedFocus!: (focused: boolean) => void;
    vi.mocked(transport.isWindowFocused).mockImplementationOnce(
      () => new Promise<boolean>((resolve) => (resolveRejectedFocus = resolve)),
    );
    await emitEvent(
      WORKFLOW_PROGRESS_EVENT,
      progressEvent({
        eventType: "plan_revision_proposed",
        seq: 15,
        payload: { revisionId: 80, proposedByName: "架构师" },
      }),
    );
    await emitEvent(
      WORKFLOW_PROGRESS_EVENT,
      progressEvent({ eventType: "plan_revision_rejected", seq: 16 }),
    );
    expect(transport.dismissInAppNotification).toHaveBeenNthCalledWith(
      2,
      "workflow-run:30",
    );
    await act(async () => {
      resolveRejectedFocus(true);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(transport.showInAppNotification).toHaveBeenCalledTimes(1);
    view.unmount();

    // 失焦 + 静音 + 未知 projectName 回退
    mocks.listeners.length = 0;
    mockedPlayNotificationSound.mockReset();
    window.localStorage.setItem(NOTIFICATION_REMINDER_STORAGE_KEY, "false");
    const blurredTransport = createTransport(false);
    await renderProbe({ projects: [], transport: blurredTransport });
    await emitEvent(
      WORKFLOW_PROGRESS_EVENT,
      progressEvent({
        projectId: 99,
        eventType: "plan_revision_proposed",
        seq: 16,
        payload: { revisionId: 79, proposedByName: "架构师" },
      }),
    );
    expect(mockedPlayNotificationSound).not.toHaveBeenCalled();
    expect(blurredTransport.requestAttention).toHaveBeenCalledWith("urgent");
    expect(blurredTransport.sendSystemNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        key: "workflow-plan-revision:30:79",
        title: "当前项目 待审批计划修订",
        body: "架构师 为运行 #30 提交了计划修订提案，请确认是否采纳。",
      }),
    );
  });

  it("directive_completed 走 normal 通知且 directive_dispatched 撤回 toast", async () => {
    const transport = createTransport(true);
    await renderProbe({ transport, activeWorkflowRunId: 99 });

    await emitEvent(
      WORKFLOW_PROGRESS_EVENT,
      progressEvent({
        eventType: "directive_completed",
        attempt: 2,
        seq: 20,
        payload: { round: 4, memberName: "开发者" },
      }),
    );
    expect(mockedPlayNotificationSound).toHaveBeenCalledTimes(1);
    expect(transport.showInAppNotification).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        key: "workflow-directive-completed:30:4",
        toastId: "workflow-run:30",
        level: "normal",
        title: "RedWhisk 协作指令已完成",
        body: "开发者 已完成运行 #30 的协作指令。",
      }),
    );

    // 同 round 去重
    await emitEvent(
      WORKFLOW_PROGRESS_EVENT,
      progressEvent({
        eventType: "directive_completed",
        attempt: 2,
        seq: 21,
        payload: { round: 4, memberName: "开发者" },
      }),
    );
    expect(mockedPlayNotificationSound).toHaveBeenCalledTimes(1);

    // 缺失 round / memberName 回退 attempt 与无成员文案 + 静音
    window.localStorage.setItem(NOTIFICATION_REMINDER_STORAGE_KEY, "false");
    await emitEvent(
      WORKFLOW_PROGRESS_EVENT,
      progressEvent({
        eventType: "directive_completed",
        attempt: 5,
        seq: 22,
        payload: { memberName: " " },
      }),
    );
    expect(transport.showInAppNotification).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        key: "workflow-directive-completed:30:5",
        body: "运行 #30 的协作指令已执行完成。",
      }),
    );

    await emitEvent(
      WORKFLOW_PROGRESS_EVENT,
      progressEvent({ eventType: "directive_dispatched", seq: 23 }),
    );
    expect(transport.dismissInAppNotification).toHaveBeenCalledWith(
      "workflow-run:30",
    );
  });

  it("归属 Run 的 subagent 抑制 turn_completed/closed，保留 turn_failed 并阻断同轮回退 directive_completed，独立 subagent 不受影响", async () => {
    const transport = createTransport(false);
    const ownedSub = makeSession(
      701,
      "subagent",
      "running",
      "run:30:directive:5:round:3",
    );
    const ownedNonRound = makeSession(
      702,
      "subagent",
      "running",
      "run:30:other",
    );
    const standaloneSub = makeSession(703, "subagent", "running", null);
    const nonSubWithRunNode = makeSession(
      704,
      "single_execution",
      "running",
      "run:30:single",
    );
    const view = await renderProbe({
      sessions: [ownedSub, ownedNonRound, standaloneSub, nonSubWithRunNode],
      transport,
    });

    // 归属 Run subagent 抑制普通 turn_completed
    await emitEvent(
      AGENT_SESSION_CONTROL_EVENT,
      controlEnvelope(701, 1, { type: "turn_completed", turnId: "sub-t1" }),
    );
    expect(mockedPlayNotificationSound).not.toHaveBeenCalled();
    expect(transport.sendSystemNotification).not.toHaveBeenCalled();

    // 独立 subagent 仍走普通 turn_completed
    await emitEvent(
      AGENT_SESSION_CONTROL_EVENT,
      controlEnvelope(703, 1, { type: "turn_completed", turnId: "ind-t1" }),
    );
    expect(mockedPlayNotificationSound).toHaveBeenCalledTimes(1);
    expect(transport.sendSystemNotification).toHaveBeenCalledTimes(1);

    // 归属 Run subagent turn_failed 保留紧急通知并预登记 round=3 阻断回退 directive_completed
    await emitEvent(
      AGENT_SESSION_CONTROL_EVENT,
      controlEnvelope(701, 2, {
        type: "turn_failed",
        turnId: "sub-t2",
        error: "directive failed",
      }),
    );
    await emitEvent(
      AGENT_SESSION_CONTROL_EVENT,
      controlEnvelope(702, 1, {
        type: "turn_failed",
        turnId: "sub-t3",
        error: "other failed",
      }),
    );
    expect(transport.sendSystemNotification).toHaveBeenCalledTimes(3);
    expect(transport.requestAttention).toHaveBeenLastCalledWith("urgent");

    await emitEvent(
      WORKFLOW_PROGRESS_EVENT,
      progressEvent({
        runId: 30,
        eventType: "directive_completed",
        seq: 30,
        payload: { round: 3, memberName: "开发者" },
      }),
    );
    expect(transport.sendSystemNotification).toHaveBeenCalledTimes(3);

    // 不同 round 不被阻断
    await emitEvent(
      WORKFLOW_PROGRESS_EVENT,
      progressEvent({
        runId: 30,
        eventType: "directive_completed",
        seq: 31,
        payload: { round: 4, memberName: "开发者" },
      }),
    );
    expect(transport.sendSystemNotification).toHaveBeenCalledTimes(4);

    // permission_requested 保留紧急通知
    await emitEvent(
      AGENT_SESSION_CONTROL_EVENT,
      controlEnvelope(701, 3, {
        type: "permission_requested",
        request: { id: "perm-1", kind: "tool", title: "Need ok", actions: [] },
      }),
    );
    expect(transport.sendSystemNotification).toHaveBeenCalledTimes(5);

    // 未知 session 与未知 projectId 回退空 projectName
    await emitEvent(
      AGENT_SESSION_CONTROL_EVENT,
      controlEnvelope(
        999,
        1,
        { type: "turn_completed", turnId: "unknown-1" },
        999,
      ),
    );
    expect(transport.sendSystemNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        key: "agent-session:999:epoch-1:1",
        title: " 会话已更新",
      }),
    );

    // running -> closed：归属 Run 的 subagent 抑制，独立 subagent 与非 subagent 保留；crashed 保留
    await view.updateSessions([
      makeSession(701, "subagent", "closed", "run:30:directive:5:round:3"),
      makeSession(702, "subagent", "crashed", "run:30:other"),
      makeSession(703, "subagent", "closed", null),
      makeSession(704, "single_execution", "closed", "run:30:single"),
    ]);
    expect(transport.sendSystemNotification).toHaveBeenCalledTimes(9);
    expect(transport.sendSystemNotification).toHaveBeenCalledWith(
      expect.objectContaining({ key: "agent-session-status:702:crashed" }),
    );
    expect(transport.sendSystemNotification).toHaveBeenCalledWith(
      expect.objectContaining({ key: "agent-session-status:703:closed" }),
    );
    expect(transport.sendSystemNotification).toHaveBeenCalledWith(
      expect.objectContaining({ key: "agent-session-status:704:closed" }),
    );
    expect(transport.sendSystemNotification).not.toHaveBeenCalledWith(
      expect.objectContaining({ key: "agent-session-status:701:closed" }),
    );
  });

  it("后台自动流转事件零通知、零提示音、不 dismiss toast", async () => {
    const transport = createTransport(true);
    await renderProbe({ transport });

    const backgroundEvents = [
      "node_started",
      "node_succeeded",
      "rework",
      "child_stage_advanced",
    ] as const;
    for (const [idx, eventType] of backgroundEvents.entries()) {
      await emitEvent(
        WORKFLOW_PROGRESS_EVENT,
        progressEvent({
          seq: idx + 1,
          eventType,
        }),
      );
    }
    expect(mockedPlayNotificationSound).not.toHaveBeenCalled();
    expect(transport.showInAppNotification).not.toHaveBeenCalled();
    expect(transport.sendSystemNotification).not.toHaveBeenCalled();
    expect(transport.requestAttention).not.toHaveBeenCalled();
    expect(transport.dismissInAppNotification).not.toHaveBeenCalled();
  });

  it("deliverSessionStatusNotification 忽略非终态会话并兼容扁平时间轴条目", async () => {
    const { result } = renderHook(() => useI18n().messages, {
      wrapper: ({ children }) => (
        <I18nProvider fixedLocale="zh">{children}</I18nProvider>
      ),
    });
    const capturedMessages = result.current;
    const transport = createTransport(false);

    await notificationHelpers.deliverSessionStatusNotification({
      messages: capturedMessages,
      projectId: 1,
      projectName: "RedWhisk",
      session: makeSession(801, "standalone", "running"),
      transport,
    });
    expect(transport.sendSystemNotification).not.toHaveBeenCalled();

    readAgentTimelineMock.mockResolvedValueOnce({
      effort: null,
      model: null,
      items: [
        { type: "assistant_message", text: "direct summary" },
      ] as unknown as TimelineHistoryItem[],
    });
    await notificationHelpers.deliverSessionStatusNotification({
      messages: capturedMessages,
      projectId: 1,
      projectName: "RedWhisk",
      session: makeSession(802, "standalone", "crashed"),
      transport,
    });
    expect(transport.sendSystemNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        key: "agent-session-status:802:crashed",
        body: expect.stringContaining("direct summary"),
      }),
    );
  });
});
