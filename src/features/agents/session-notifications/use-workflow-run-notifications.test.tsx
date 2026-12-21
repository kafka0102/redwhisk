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
import type { AgentStreamEventEnvelope } from "../agent-stream-types";
import { AGENT_SESSION_STREAM_EVENT } from "../message-stream/agent-stream-events";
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
}: {
  projects: ReadonlyArray<{ id: number; name: string }>;
  sessions: ReadonlyArray<AgentSessionListItem>;
  transport: AgentSessionNotificationTransport;
}) {
  useAgentSessionNotifications({ projects, sessions, transport });
  return null;
}

function createTransport(
  isWindowFocused: boolean,
): AgentSessionNotificationTransport {
  return {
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
}: {
  projects?: ReadonlyArray<{ id: number; name: string }>;
  sessions?: ReadonlyArray<AgentSessionListItem>;
  transport: AgentSessionNotificationTransport;
}) {
  const result = render(
    <I18nProvider fixedLocale="zh">
      <Probe projects={projects} sessions={sessions} transport={transport} />
    </I18nProvider>,
  );
  await flushMicrotasks();
  return {
    ...result,
    async updateSessions(nextSessions: ReadonlyArray<AgentSessionListItem>) {
      result.rerender(
        <I18nProvider fixedLocale="zh">
          <Probe
            projects={projects}
            sessions={nextSessions}
            transport={transport}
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

function streamEnvelope(
  sessionId: number,
  seq: number,
  event: AgentStreamEventEnvelope["event"],
): AgentStreamEventEnvelope {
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
      AGENT_SESSION_STREAM_EVENT,
      streamEnvelope(501, 1, {
        type: "turn_completed",
        turnId: "t1",
        usage: null,
      }),
    );
    expect(mockedPlayNotificationSound).not.toHaveBeenCalled();
    expect(transport.sendSystemNotification).not.toHaveBeenCalled();

    // workflow_node permission_requested 保留紧急提醒
    await emitEvent(
      AGENT_SESSION_STREAM_EVENT,
      streamEnvelope(501, 2, {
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

    // workflow_node running -> closed 被抑制，普通会话 running -> closed 正常通知
    await view.updateSessions([
      makeSessionItem(501, "closed", "workflow_node"),
      makeSessionItem(601, "closed", "single_execution"),
    ]);
    expect(transport.sendSystemNotification).toHaveBeenCalledTimes(2);
    expect(transport.sendSystemNotification).toHaveBeenLastCalledWith(
      expect.objectContaining({ key: "agent-session-status:601:closed" }),
    );

    // 普通会话 turn_completed 正常响音并通知
    await emitEvent(
      AGENT_SESSION_STREAM_EVENT,
      streamEnvelope(601, 1, {
        type: "turn_completed",
        turnId: "t2",
        usage: null,
      }),
    );
    expect(mockedPlayNotificationSound).toHaveBeenCalledTimes(1);
    expect(transport.sendSystemNotification).toHaveBeenCalledTimes(3);

    // workflow_node running -> crashed 保留紧急提醒
    const wfRunningAgain = makeSessionItem(502, "running", "workflow_node");
    await view.updateSessions([wfRunningAgain]);
    await view.updateSessions([
      makeSessionItem(502, "crashed", "workflow_node"),
    ]);
    expect(transport.sendSystemNotification).toHaveBeenCalledTimes(4);
    expect(transport.sendSystemNotification).toHaveBeenLastCalledWith(
      expect.objectContaining({ key: "agent-session-status:502:crashed" }),
    );
  });
});
