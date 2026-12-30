import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  AGENT_SESSION_CONTROL_EVENT,
  type AgentSessionControlEventEnvelope,
} from "../agent-control-events";
import type {
  AgentStreamEventEnvelope,
  AgentTimelineItem,
  TimelineHistoryItem,
} from "../agent-stream-types";
import type { AgentSessionListItem } from "../agent-session-commands";
import { readAgentTimeline } from "../agent-session-commands";
import { playNotificationSound } from "../../../shared/audio/notification-sound";
import { I18nProvider, useAppPreferences } from "../../../shared/i18n/i18n";
import { NOTIFICATION_REMINDER_STORAGE_KEY } from "../../../shared/i18n/i18n-constants";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import { AGENT_SESSION_STREAM_EVENT } from "../message-stream/agent-stream-events";
import type { AgentSessionNotificationTransport } from "./agent-session-notification-transport";
import { useAgentSessionNotifications } from "./use-agent-session-notifications";

const mocks = vi.hoisted(() => ({
  listeners: [] as Array<{
    eventName: string;
    callback: (event: {
      payload: AgentSessionControlEventEnvelope | AgentStreamEventEnvelope;
    }) => void;
  }>,
  unlisten: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    (
      eventName: string,
      callback: (event: {
        payload: AgentSessionControlEventEnvelope | AgentStreamEventEnvelope;
      }) => void,
    ) => {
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

interface ProbeProps {
  projects: ReadonlyArray<{ id: number; name: string }>;
  sessions: ReadonlyArray<AgentSessionListItem>;
  transport: AgentSessionNotificationTransport;
}

function Probe({ projects, sessions, transport }: ProbeProps) {
  const { notificationReminder, setNotificationReminder } = useAppPreferences();
  useAgentSessionNotifications({
    projects,
    sessions,
    transport,
  });
  return (
    <div data-testid="probe">
      <button
        type="button"
        onClick={() => setNotificationReminder(!notificationReminder)}
      >
        toggle-reminder
      </button>
    </div>
  );
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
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
    <I18nProvider>
      <Probe projects={projects} sessions={sessions} transport={transport} />
    </I18nProvider>,
  );

  await flushMicrotasks();

  return {
    ...result,
    async updateProps(next: {
      projects?: ReadonlyArray<{ id: number; name: string }>;
      sessions?: ReadonlyArray<AgentSessionListItem>;
    }) {
      result.rerender(
        <I18nProvider>
          <Probe
            projects={next.projects ?? projects}
            sessions={next.sessions ?? sessions}
            transport={transport}
          />
        </I18nProvider>,
      );
      await flushMicrotasks();
    },
  };
}

function historyItems(items: AgentTimelineItem[]): TimelineHistoryItem[] {
  return items.map((item) => ({ item }));
}

describe("useAgentSessionNotifications", () => {
  beforeEach(() => {
    mocks.listeners.length = 0;
    mocks.unlisten.mockClear();
    readAgentTimelineMock.mockReset();
    readAgentTimelineMock.mockResolvedValue({
      items: historyItems([]),
      effort: null,
      model: null,
    });
    mockedPlayNotificationSound.mockReset();
    window.localStorage.removeItem(NOTIFICATION_REMINDER_STORAGE_KEY);
  });

  it("shows an in-app notification when the window is focused", async () => {
    const transport = createTransport({ isWindowFocused: true });
    await renderProbe({ transport });

    await emit({
      projectId: 1,
      sessionId: 2,
      seq: 4,
      epoch: "epoch-1",
      event: {
        type: "permission_requested",
        request: {
          id: "req-1",
          kind: "tool",
          title: "Run command",
          actions: [],
        },
      },
    });

    expect(transport.showInAppNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        body: "Run command",
        level: "urgent",
        title: "RedWhisk needs your input",
      }),
    );
    expect(transport.sendSystemNotification).not.toHaveBeenCalled();
    expect(transport.requestAttention).not.toHaveBeenCalled();
  });

  it("sends a system notification naming the project and issue number", async () => {
    const transport = createTransport({ isWindowFocused: false });
    await renderProbe({
      projects: [{ id: 1, name: "RedWhisk" }],
      sessions: [
        session({
          projectId: 1,
          projectName: "RedWhisk",
          sessionId: 2,
          status: "running",
          issueNumber: 12,
        }),
      ],
      transport,
    });

    await emit({
      projectId: 1,
      sessionId: 2,
      seq: 5,
      epoch: "epoch-1",
      event: {
        type: "turn_completed",
        turnId: "turn-1",
      },
    });

    expect(transport.sendSystemNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        body: "RedWhisk · #12 has finished the latest turn.",
        level: "normal",
        title: "RedWhisk session updated",
      }),
    );
    expect(transport.requestAttention).toHaveBeenCalledWith("normal");
    expect(transport.showInAppNotification).not.toHaveBeenCalled();
  });

  it("notifies across multiple projects and resolves each projectName and issueNumber", async () => {
    const transport = createTransport({ isWindowFocused: false });
    await renderProbe({
      projects: [
        { id: 1, name: "RedWhisk" },
        { id: 2, name: "AcmeAPI" },
      ],
      sessions: [
        session({
          projectId: 1,
          projectName: "RedWhisk",
          sessionId: 10,
          status: "running",
          issueNumber: 12,
        }),
        session({
          projectId: 2,
          projectName: "AcmeAPI",
          sessionId: 20,
          status: "running",
          issueNumber: 34,
        }),
      ],
      transport,
    });

    await emit({
      projectId: 1,
      sessionId: 10,
      seq: 1,
      epoch: "epoch-1",
      event: {
        type: "turn_completed",
        turnId: "turn-1",
      },
    });
    await emit({
      projectId: 2,
      sessionId: 20,
      seq: 1,
      epoch: "epoch-2",
      event: {
        type: "turn_completed",
        turnId: "turn-2",
      },
    });

    expect(transport.sendSystemNotification).toHaveBeenCalledTimes(2);
    expect(transport.sendSystemNotification).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        body: "RedWhisk · #12 has finished the latest turn.",
        title: "RedWhisk session updated",
      }),
    );
    expect(transport.sendSystemNotification).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        body: "AcmeAPI · #34 has finished the latest turn.",
        title: "AcmeAPI session updated",
      }),
    );
  });

  it("falls back projectName from projects list to session metadata and then empty string", async () => {
    const transport = createTransport({ isWindowFocused: true });
    await renderProbe({
      projects: [{ id: 1, name: "Latest Project Name" }],
      sessions: [
        session({
          projectId: 1,
          projectName: "Stale Session Project",
          sessionId: 11,
          status: "running",
          issueNumber: 5,
        }),
        session({
          projectId: 9,
          projectName: "Session Only Project",
          sessionId: 91,
          status: "running",
          issueNumber: null,
        }),
      ],
      transport,
    });

    // 级 1：projects 列表优先于 session.projectName
    await emit({
      projectId: 1,
      sessionId: 11,
      seq: 1,
      epoch: "epoch-1",
      event: { type: "turn_completed", turnId: "t-1" },
    });
    expect(transport.showInAppNotification).toHaveBeenLastCalledWith(
      expect.objectContaining({
        body: "Latest Project Name · #5 has finished the latest turn.",
        title: "Latest Project Name session updated",
      }),
    );

    // 级 2：projects 缺失该项目时回退到 session.projectName，且 issueNumber=null 时回退 undefined
    await emit({
      projectId: 9,
      sessionId: 91,
      seq: 2,
      epoch: "epoch-2",
      event: { type: "turn_completed", turnId: "t-2" },
    });
    expect(transport.showInAppNotification).toHaveBeenLastCalledWith(
      expect.objectContaining({
        body: "Session Only Project has finished the latest turn.",
        title: "Session Only Project session updated",
      }),
    );

    // 级 3：projects 与 sessions 均未命中时回退为空字符串 ""
    await emit({
      projectId: 99,
      sessionId: 999,
      seq: 3,
      epoch: "epoch-3",
      event: { type: "turn_completed", turnId: "t-3" },
    });
    expect(transport.showInAppNotification).toHaveBeenLastCalledWith(
      expect.objectContaining({
        body: " has finished the latest turn.",
        title: " session updated",
      }),
    );
  });

  it("ignores non-notifiable stream events", async () => {
    window.localStorage.setItem(NOTIFICATION_REMINDER_STORAGE_KEY, "true");
    const transport = createTransport({ isWindowFocused: false });
    await renderProbe({ transport });

    await emit({
      projectId: 1,
      sessionId: 2,
      seq: 1,
      epoch: "epoch-1",
      event: {
        type: "turn_started",
        turnId: "turn-1",
      },
    });

    expect(transport.showInAppNotification).not.toHaveBeenCalled();
    expect(transport.sendSystemNotification).not.toHaveBeenCalled();
    expect(transport.requestAttention).not.toHaveBeenCalled();
    expect(mockedPlayNotificationSound).not.toHaveBeenCalled();
  });

  it("deduplicates the same event envelope", async () => {
    const transport = createTransport({ isWindowFocused: false });
    await renderProbe({ transport });
    const envelope: AgentSessionControlEventEnvelope = {
      projectId: 1,
      sessionId: 2,
      seq: 7,
      epoch: "epoch-1",
      event: {
        type: "turn_failed",
        turnId: "turn-1",
        error: "Network error",
      },
    };

    await emit(envelope);
    await emit(envelope);

    expect(transport.sendSystemNotification).toHaveBeenCalledTimes(1);
    expect(transport.requestAttention).toHaveBeenCalledTimes(1);
  });

  it("falls back to in-app notification when isWindowFocused rejects", async () => {
    const transport = createTransport({ isWindowFocused: false });
    vi.mocked(transport.isWindowFocused).mockRejectedValueOnce(
      new Error("window unavailable"),
    );
    await renderProbe({ transport });

    await emit({
      projectId: 1,
      sessionId: 2,
      seq: 10,
      epoch: "epoch-1",
      event: {
        type: "turn_failed",
        turnId: "turn-1",
        error: "Crash",
      },
    });

    expect(transport.showInAppNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        body: "Crash",
        level: "urgent",
        title: "RedWhisk session failed",
      }),
    );
    expect(transport.sendSystemNotification).not.toHaveBeenCalled();
    expect(transport.requestAttention).not.toHaveBeenCalled();
  });

  it("notifies when a running session closes with recent timeline context and uses latest project name", async () => {
    window.localStorage.setItem(NOTIFICATION_REMINDER_STORAGE_KEY, "true");
    const transport = createTransport({ isWindowFocused: false });
    readAgentTimelineMock.mockResolvedValue({
      effort: null,
      model: null,
      items: historyItems([
        { type: "user_message", text: "Add monitor" },
        { type: "assistant_message", text: "Monitor implementation finished." },
      ]),
    });

    const runningSession = session({
      projectId: 2,
      projectName: "OldAcmeName",
      sessionId: 8,
      status: "running",
    });
    const probe = await renderProbe({
      projects: [{ id: 2, name: "AcmeAPI" }],
      sessions: [runningSession],
      transport,
    });

    await probe.updateProps({
      projects: [{ id: 2, name: "AcmeAPI" }],
      sessions: [{ ...runningSession, status: "closed" }],
    });

    expect(readAgentTimelineMock).toHaveBeenCalledWith({
      projectId: 2,
      sessionId: 8,
    });
    expect(transport.sendSystemNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.stringContaining("Monitor implementation finished."),
        durationMs: 300_000,
        level: "normal",
        title: "AcmeAPI session completed",
      }),
    );
    expect(mockedPlayNotificationSound).not.toHaveBeenCalled();
  });

  it("falls back to session.projectName for status transition when project is absent from projects list", async () => {
    const transport = createTransport({ isWindowFocused: false });
    const runningSession = session({
      projectId: 55,
      projectName: "FallbackProject",
      sessionId: 88,
      status: "running",
    });
    const probe = await renderProbe({
      projects: [],
      sessions: [runningSession],
      transport,
    });

    await probe.updateProps({
      projects: [],
      sessions: [{ ...runningSession, status: "closed" }],
    });

    expect(transport.sendSystemNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        level: "normal",
        title: "FallbackProject session completed",
      }),
    );
  });

  it("does not show the long completion summary as an in-app notification when focused", async () => {
    const transport = createTransport({ isWindowFocused: true });
    readAgentTimelineMock.mockResolvedValue({
      effort: null,
      model: null,
      items: historyItems([
        { type: "user_message", text: "Mark the issue done." },
        {
          type: "assistant_message",
          text: "Summary: finished with status completed and lots of detail.",
        },
      ]),
    });

    const runningSession = session({
      projectId: 1,
      projectName: "RedWhisk",
      sessionId: 8,
      status: "running",
    });
    const probe = await renderProbe({
      projects: [{ id: 1, name: "RedWhisk" }],
      sessions: [runningSession],
      transport,
    });

    await probe.updateProps({
      projects: [{ id: 1, name: "RedWhisk" }],
      sessions: [{ ...runningSession, status: "closed" }],
    });

    expect(readAgentTimelineMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 8,
    });
    expect(transport.showInAppNotification).not.toHaveBeenCalled();
    expect(transport.sendSystemNotification).not.toHaveBeenCalled();
    expect(transport.requestAttention).not.toHaveBeenCalled();
  });

  it("sends an urgent notification when a running session crashes and degrades safely when readAgentTimeline throws", async () => {
    const transport = createTransport({ isWindowFocused: false });
    readAgentTimelineMock
      .mockResolvedValueOnce({
        effort: null,
        model: null,
        items: historyItems([
          { type: "error", message: "Process exited with code 1." },
        ]),
      })
      .mockRejectedValueOnce(new Error("timeline read failed"));

    const crashA = session({
      projectId: 1,
      projectName: "RedWhisk",
      sessionId: 9,
      status: "running",
    });
    const crashB = session({
      projectId: 2,
      projectName: "AcmeAPI",
      sessionId: 10,
      status: "running",
    });

    const probe = await renderProbe({
      projects: [
        { id: 1, name: "RedWhisk" },
        { id: 2, name: "AcmeAPI" },
      ],
      sessions: [crashA, crashB],
      transport,
    });

    await probe.updateProps({
      projects: [
        { id: 1, name: "RedWhisk" },
        { id: 2, name: "AcmeAPI" },
      ],
      sessions: [
        { ...crashA, status: "crashed" },
        { ...crashB, status: "crashed" },
      ],
    });

    expect(transport.requestAttention).toHaveBeenCalledWith("urgent");
    expect(transport.sendSystemNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.stringContaining("Process exited with code 1."),
        level: "urgent",
        title: "RedWhisk session failed",
      }),
    );
    expect(transport.sendSystemNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.stringContaining("No final summary was captured."),
        level: "urgent",
        title: "AcmeAPI session failed",
      }),
    );
  });

  it("still shows an in-app urgent notification when a running session crashes while focused", async () => {
    const transport = createTransport({ isWindowFocused: true });
    const runningSession = session({
      projectId: 1,
      projectName: "RedWhisk",
      sessionId: 15,
      status: "running",
    });
    const probe = await renderProbe({
      projects: [{ id: 1, name: "RedWhisk" }],
      sessions: [runningSession],
      transport,
    });

    await probe.updateProps({
      projects: [{ id: 1, name: "RedWhisk" }],
      sessions: [{ ...runningSession, status: "crashed" }],
    });

    expect(transport.showInAppNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        level: "urgent",
        title: "RedWhisk session failed",
      }),
    );
  });

  it("does not notify when a running session transitions to stopped", async () => {
    const transport = createTransport({ isWindowFocused: false });
    const runningSession = session({
      projectId: 1,
      projectName: "RedWhisk",
      sessionId: 16,
      status: "running",
    });
    const probe = await renderProbe({
      projects: [{ id: 1, name: "RedWhisk" }],
      sessions: [runningSession],
      transport,
    });

    await probe.updateProps({
      projects: [{ id: 1, name: "RedWhisk" }],
      sessions: [{ ...runningSession, status: "stopped" }],
    });

    expect(readAgentTimelineMock).not.toHaveBeenCalled();
    expect(transport.sendSystemNotification).not.toHaveBeenCalled();
    expect(transport.showInAppNotification).not.toHaveBeenCalled();
  });

  it("does not notify for initial closed/crashed sessions or after a running session is removed and reappears", async () => {
    const transport = createTransport({ isWindowFocused: false });
    const initialClosed = session({
      projectId: 1,
      projectName: "RedWhisk",
      sessionId: 30,
      status: "closed",
    });
    const initialCrashed = session({
      projectId: 2,
      projectName: "AcmeAPI",
      sessionId: 31,
      status: "crashed",
    });
    const probe = await renderProbe({
      projects: [
        { id: 1, name: "RedWhisk" },
        { id: 2, name: "AcmeAPI" },
      ],
      sessions: [initialClosed, initialCrashed],
      transport,
    });

    expect(readAgentTimelineMock).not.toHaveBeenCalled();
    expect(transport.sendSystemNotification).not.toHaveBeenCalled();

    // 异步拉取场景：首帧 sessions 为空 []，随后加载到已有 closed/crashed 会话也不误报
    const emptyProbe = await renderProbe({
      projects: [
        { id: 1, name: "RedWhisk" },
        { id: 2, name: "AcmeAPI" },
      ],
      sessions: [],
      transport,
    });
    await emptyProbe.updateProps({
      projects: [
        { id: 1, name: "RedWhisk" },
        { id: 2, name: "AcmeAPI" },
      ],
      sessions: [
        session({
          projectId: 1,
          projectName: "RedWhisk",
          sessionId: 34,
          status: "closed",
        }),
        session({
          projectId: 2,
          projectName: "AcmeAPI",
          sessionId: 35,
          status: "crashed",
        }),
      ],
    });

    // 异步移除场景：running 会话被移除后，同 sessionId 再以 closed 出现不误报
    const runningSession = session({
      projectId: 1,
      projectName: "RedWhisk",
      sessionId: 32,
      status: "running",
    });
    await probe.updateProps({
      projects: [{ id: 1, name: "RedWhisk" }],
      sessions: [runningSession],
    });
    // 从 sessions 移除 runningSession，应从 sessionStatusByIdRef 中清除
    await probe.updateProps({
      projects: [{ id: 1, name: "RedWhisk" }],
      sessions: [],
    });
    // 同 sessionId 重新以 closed 出现，不能因旧 running 状态残留而误发通知
    await probe.updateProps({
      projects: [{ id: 1, name: "RedWhisk" }],
      sessions: [
        { ...runningSession, status: "closed" },
        session({
          projectId: 2,
          projectName: "AcmeAPI",
          sessionId: 33,
          status: "crashed",
        }),
      ],
    });

    expect(readAgentTimelineMock).not.toHaveBeenCalled();
    expect(transport.sendSystemNotification).not.toHaveBeenCalled();
    expect(transport.showInAppNotification).not.toHaveBeenCalled();
  });

  it("偏好开启时结构化通知事件按级别播放提示音（不受窗口聚焦门控）", async () => {
    window.localStorage.setItem(NOTIFICATION_REMINDER_STORAGE_KEY, "true");
    const transport = createTransport({ isWindowFocused: true });

    await renderProbe({ transport });

    await emit({
      projectId: 1,
      sessionId: 2,
      seq: 8,
      epoch: "epoch-1",
      event: {
        type: "turn_completed",
        turnId: "turn-1",
      },
    });
    expect(mockedPlayNotificationSound).toHaveBeenCalledTimes(1);
    expect(mockedPlayNotificationSound).toHaveBeenLastCalledWith("normal");

    await emit({
      projectId: 1,
      sessionId: 2,
      seq: 9,
      epoch: "epoch-1",
      event: {
        type: "turn_failed",
        turnId: "turn-2",
        error: "Failed",
      },
    });
    await emit({
      projectId: 1,
      sessionId: 2,
      seq: 10,
      epoch: "epoch-1",
      event: {
        type: "permission_requested",
        request: {
          id: "req-2",
          kind: "tool",
          title: "Approve",
          actions: [],
        },
      },
    });

    expect(mockedPlayNotificationSound.mock.calls).toEqual([
      ["normal"],
      ["urgent"],
      ["urgent"],
    ]);
  });

  it("偏好关闭时不播放提示音，且动态切换开关无需重建事件监听即可读到最新值", async () => {
    window.localStorage.setItem(NOTIFICATION_REMINDER_STORAGE_KEY, "false");
    const transport = createTransport({ isWindowFocused: false });

    await renderProbe({ transport });
    const controlListenersBefore = mocks.listeners.filter(
      (listener) => listener.eventName === AGENT_SESSION_CONTROL_EVENT,
    );
    expect(controlListenersBefore).toHaveLength(1);
    expect(
      mocks.listeners.filter(
        (listener) => listener.eventName === AGENT_SESSION_STREAM_EVENT,
      ),
    ).toHaveLength(0);

    await emit({
      projectId: 1,
      sessionId: 2,
      seq: 9,
      epoch: "epoch-1",
      event: {
        type: "turn_completed",
        turnId: "turn-1",
      },
    });
    expect(mockedPlayNotificationSound).not.toHaveBeenCalled();
    expect(transport.sendSystemNotification).toHaveBeenCalledTimes(1);

    // 切换开启 reminder，事件监听数量保持不变且下次 turn_completed 播放提示音
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "toggle-reminder" }));
      await Promise.resolve();
    });
    expect(
      mocks.listeners.filter(
        (listener) => listener.eventName === AGENT_SESSION_CONTROL_EVENT,
      ),
    ).toHaveLength(1);

    await emit({
      projectId: 1,
      sessionId: 2,
      seq: 10,
      epoch: "epoch-1",
      event: {
        type: "turn_completed",
        turnId: "turn-2",
      },
    });
    expect(mockedPlayNotificationSound).toHaveBeenCalledTimes(1);
  });
});

function createTransport({
  isWindowFocused,
}: {
  isWindowFocused: boolean;
}): AgentSessionNotificationTransport {
  return {
    dismissInAppNotification: vi.fn(),
    isWindowFocused: vi.fn().mockResolvedValue(isWindowFocused),
    requestAttention: vi.fn().mockResolvedValue(undefined),
    sendSystemNotification: vi.fn().mockResolvedValue(undefined),
    showInAppNotification: vi.fn(),
  };
}

async function emit(
  envelope: AgentSessionControlEventEnvelope | AgentStreamEventEnvelope,
): Promise<void> {
  const controlListener = mocks.listeners.find(
    (listener) => listener.eventName === AGENT_SESSION_CONTROL_EVENT,
  );
  await act(async () => {
    controlListener?.callback({ payload: envelope });
    await Promise.resolve();
    await Promise.resolve();
  });
}

function session({
  issueNumber = null,
  projectId = 1,
  projectName = "RedWhisk",
  sessionId,
  status,
}: {
  issueNumber?: number | null;
  projectId?: number;
  projectName?: string;
  sessionId: number;
  status: "running" | "closed" | "crashed" | "stopped";
}) {
  return makeAgentSession({
    closedAt: status === "running" ? null : 1_780_638_000_000,
    issueId: null,
    issueNumber,
    issueTitle: null,
    issueStatus: null,
    agentProfileId: 1,
    agentProfileName: "Test Profile",
    isTurnRunning: status === "running",
    originBranch: null,
    projectId,
    projectName,
    workspaceBranch: null,
    lastActiveAt: 1_780_638_000_000,
    number: sessionId,
    sessionId,
    startedAt: 1_780_637_000_000,
    status,
    title: `Session ${sessionId}`,
    startupModel: null,
  });
}
