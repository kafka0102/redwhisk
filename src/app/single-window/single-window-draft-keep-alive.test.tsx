import { useEffect, useState } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  listAgentSessions,
  type AgentSessionListItem,
} from "../../features/agents/agent-session-commands";
import { OPEN_AGENT_SESSION_EVENT } from "../../features/agents/session-notifications/session-monitor-commands";
import {
  getProjectIcon,
  initializeLocalData,
  listProjects,
} from "../../features/project/project-commands";
import { getUpdateStatus } from "../../shared/commands/app-update-commands";
import { listWorkflowRuns } from "../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../shared/i18n/i18n";
import {
  makeSingleWindowProjectItem,
  makeStandaloneSession,
} from "./single-window-test-fixtures";
import { SingleWindowWorkbenchApp } from "./single-window-workbench-app";

const tauriEventMocks = vi.hoisted(() => ({
  listeners: [] as Array<{
    eventName: string;
    callback: (event: { payload: unknown }) => void;
  }>,
}));

const draftLifecycle = vi.hoisted(() => ({
  nextInstanceId: 0,
  mountCount: 0,
  unmountCount: 0,
  isVisibleHistory: [] as Array<boolean | undefined>,
  latestProps: null as Record<string, unknown> | null,
}));

const sessionFixtureState = vi.hoisted(() => ({
  sessions: [] as AgentSessionListItem[],
}));

vi.mock("../../shared/window/use-window-fullscreen", () => ({
  useWindowFullscreen: () => false,
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: vi.fn().mockResolvedValue(true),
    requestUserAttention: vi.fn().mockResolvedValue(undefined),
  }),
  UserAttentionType: {
    Critical: "critical",
    Informational: "informational",
  },
}));

vi.mock("@tauri-apps/plugin-notification", () => ({
  isPermissionGranted: vi.fn().mockResolvedValue(false),
  removeActive: vi.fn(),
  requestPermission: vi.fn().mockResolvedValue("default"),
  sendNotification: vi.fn(),
}));

vi.mock("../../shared/audio/notification-sound", () => ({
  playNotificationSound: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    (eventName: string, callback: (event: { payload: unknown }) => void) => {
      tauriEventMocks.listeners.push({ eventName, callback });
      return Promise.resolve(() => undefined);
    },
  ),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

vi.mock("../../shared/commands/app-update-commands", () => ({
  UPDATE_PROMPT_CHANGED_EVENT: "update-prompt-changed",
  dismissUpdatePrompt: vi.fn(),
  getUpdateStatus: vi.fn(),
}));

vi.mock("../../shared/commands/workflow-run-commands", async (orig) => {
  const actual =
    await orig<typeof import("../../shared/commands/workflow-run-commands")>();
  return {
    ...actual,
    listWorkflowRuns: vi.fn().mockResolvedValue({ runs: [] }),
  };
});

vi.mock("../../features/agents/agent-session-commands", () => ({
  listAgentSessions: vi.fn(),
  readAgentTimeline: vi.fn(),
  updateAgentSessionTitle: vi.fn(),
}));

vi.mock("../../features/issues/issue-commands", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../features/issues/issue-commands")
    >();
  return {
    ...actual,
    listIssues: vi.fn().mockResolvedValue({ issues: [] }),
  };
});

vi.mock("../../features/project/project-commands", () => ({
  createProject: vi.fn(),
  getProjectIcon: vi.fn(async ({ projectId }: { projectId: number }) => ({
    projectId,
    dataUri: null,
  })),
  initializeLocalData: vi.fn(),
  listProjects: vi.fn(),
  validateProjectRepoPath: vi.fn(),
}));

vi.mock("../../features/terminals/project-terminal-commands", () => ({
  ensureProjectTerminals: vi.fn().mockResolvedValue({
    terminals: [],
    shellFailures: [],
  }),
}));

vi.mock("../../features/terminals/project-terminals-activity", () => ({
  ProjectTerminalsActivity: ({ projectId }: { projectId: number }) => (
    <div data-testid="mock-terminals-activity">Terminals:{projectId}</div>
  ),
}));

vi.mock("../../features/code/code-activity", () => ({
  CodeActivity: ({ projectId }: { projectId: number }) => (
    <div data-testid="mock-code-activity">Code:{projectId}</div>
  ),
}));

vi.mock("../../features/changes/changes-activity", () => ({
  ChangesActivity: ({ projectId }: { projectId: number }) => (
    <div data-testid="mock-changes-activity">Changes:{projectId}</div>
  ),
}));

vi.mock("./single-window-issues-view", () => ({
  SingleWindowIssuesView: () => <div data-testid="mock-issues-view" />,
}));

vi.mock("../../features/agents/single-window/single-window-draft-view", () => ({
  SingleWindowDraftView: (props: {
    project: { id: number; name: string };
    isVisible?: boolean;
    onSessionCreated: (sessionId: number, projectId: number) => void;
  }) => {
    const [instanceId] = useState(() => {
      draftLifecycle.nextInstanceId += 1;
      return draftLifecycle.nextInstanceId;
    });
    draftLifecycle.latestProps = props;
    const { project, isVisible, onSessionCreated } = props;
    useEffect(() => {
      draftLifecycle.mountCount += 1;
      return () => {
        draftLifecycle.unmountCount += 1;
      };
    }, []);
    useEffect(() => {
      draftLifecycle.isVisibleHistory.push(isVisible);
    }, [isVisible]);
    return (
      <div
        data-testid="mock-draft-view"
        data-instance-id={String(instanceId)}
        data-is-visible={String(isVisible)}
      >
        <span>Draft:{project.name}</span>
        <button type="button" onClick={() => onSessionCreated(999, project.id)}>
          模拟首条发送
        </button>
      </div>
    );
  },
}));

vi.mock(
  "../../features/agents/single-window/single-window-sessions-pane",
  () => ({
    SingleWindowSessionsPane: ({
      selectedSession,
    }: {
      selectedSession: AgentSessionListItem | null;
    }) => (
      <div data-testid="mock-sessions-pane">
        {selectedSession
          ? `Session:${selectedSession.sessionId}`
          : "Session:none"}
      </div>
    ),
  }),
);

vi.mock("../../features/settings/unified-settings-activity", () => ({
  UnifiedSettingsActivity: ({
    onProjectRemoved,
  }: {
    onProjectRemoved?: (projectId: number) => void;
  }) => (
    <div data-testid="mock-unified-settings">
      <button type="button" onClick={() => onProjectRemoved?.(1)}>
        remove-project-1
      </button>
    </div>
  ),
}));

vi.mock("../../features/studio/studio-activity", () => ({
  StudioActivity: () => <div data-testid="mock-studio-activity" />,
}));

function emitTauriEvent(eventName: string, payload: unknown) {
  for (const listener of tauriEventMocks.listeners) {
    if (listener.eventName === eventName) {
      listener.callback({ payload });
    }
  }
}

function renderWorkbench() {
  return render(
    <I18nProvider fixedLocale="zh">
      <SingleWindowWorkbenchApp />
    </I18nProvider>,
  );
}

describe("SingleWindowWorkbenchApp Draft 保活与销毁隔离", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tauriEventMocks.listeners.length = 0;
    draftLifecycle.nextInstanceId = 0;
    draftLifecycle.mountCount = 0;
    draftLifecycle.unmountCount = 0;
    draftLifecycle.isVisibleHistory = [];
    draftLifecycle.latestProps = null;
    sessionFixtureState.sessions = [
      makeStandaloneSession({
        sessionId: 101,
        projectId: 1,
        projectName: "redwhisk",
        title: "单窗口运行会话",
      }),
      makeStandaloneSession({
        sessionId: 202,
        projectId: 2,
        projectName: "acme-api",
        title: "后端会话",
      }),
    ];
    vi.mocked(initializeLocalData).mockResolvedValue({
      databaseExists: true,
      currentVersion: "1",
      appliedVersions: ["1"],
    });
    vi.mocked(listProjects).mockResolvedValue({
      projects: [
        makeSingleWindowProjectItem(1, "redwhisk"),
        makeSingleWindowProjectItem(2, "acme-api"),
      ],
    });
    vi.mocked(listAgentSessions).mockImplementation(async () => ({
      sessions: sessionFixtureState.sessions,
    }));
    vi.mocked(getProjectIcon).mockImplementation(async ({ projectId }) => ({
      projectId,
      dataUri: null,
    }));
    vi.mocked(listWorkflowRuns).mockResolvedValue({ runs: [] });
    vi.mocked(getUpdateStatus).mockResolvedValue({
      shouldShowPrompt: false,
      currentVersion: "0.0.23",
      hasUpdate: false,
      latestVersion: null,
      releaseUrl: null,
      ignoredVersion: null,
      snoozeUntil: null,
      checkedAt: null,
      errorCode: null,
    });
  });

  it("A1: draftProject 为 null 时不渲染 Draft 的 .activity-keep-alive-host", async () => {
    const user = userEvent.setup();
    const { container } = renderWorkbench();

    await screen.findByTestId("mock-issues-view");
    expect(screen.queryByTestId("mock-draft-view")).not.toBeInTheDocument();
    expect(container.querySelector(".activity-keep-alive-host")).toBeNull();

    await user.click(screen.getByRole("button", { name: "执行" }));
    await screen.findByText("单窗口运行会话");
    await screen.findByTestId("mock-sessions-pane");
    expect(screen.queryByTestId("mock-draft-view")).not.toBeInTheDocument();
    for (const host of container.querySelectorAll(
      ".activity-keep-alive-host",
    )) {
      expect(
        host.querySelector('[data-testid="mock-sessions-pane"]'),
      ).not.toBeNull();
    }

    await user.click(screen.getByRole("button", { name: "新建 Session" }));
    await user.click(screen.getByRole("option", { name: "redwhisk" }));
    const draft = screen.getByTestId("mock-draft-view");
    const draftHost = draft.closest(".activity-keep-alive-host");
    expect(draftHost).not.toBeNull();
    expect(draftHost).not.toHaveAttribute("hidden");

    await user.click(screen.getByRole("button", { name: /单窗口运行会话/ }));
    expect(screen.queryByTestId("mock-draft-view")).not.toBeInTheDocument();
    expect(draftHost).not.toBeInTheDocument();
  });

  it("A2: Draft 态切遍 terminals/code/changes/issues/studio/settings 再切回 sessions 保持同一实例挂载且切换 hidden 与 isVisible", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await screen.findByTestId("mock-issues-view");
    await user.click(screen.getByRole("button", { name: "执行" }));
    await screen.findByText("单窗口运行会话");
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "redwhisk" }));
    await user.click(screen.getByRole("button", { name: "新建 Session" }));

    const initialDraft = screen.getByTestId("mock-draft-view");
    const draftHost = initialDraft.closest(".activity-keep-alive-host");
    expect(draftHost).not.toBeNull();
    expect(draftHost).not.toHaveAttribute("hidden");
    expect(initialDraft).toHaveAttribute("data-instance-id", "1");
    expect(draftLifecycle.latestProps?.isVisible).toBe(true);

    const awayNavButtons = [
      { name: "终端", expectedTestId: "mock-terminals-activity" },
      { name: "代码", expectedTestId: "mock-code-activity" },
      { name: "变更", expectedTestId: "mock-changes-activity" },
      { name: "Issues", expectedTestId: "mock-issues-view" },
      { name: "工作室", expectedTestId: "mock-studio-activity" },
      { name: "设置", expectedTestId: "mock-unified-settings" },
    ];

    for (const target of awayNavButtons) {
      await user.click(screen.getByRole("button", { name: target.name }));
      await screen.findByTestId(target.expectedTestId);

      const currentDraft = screen.getByTestId("mock-draft-view");
      expect(currentDraft).toBe(initialDraft);
      expect(currentDraft).toHaveAttribute("data-instance-id", "1");
      expect(currentDraft.closest(".activity-keep-alive-host")).toBe(draftHost);
      expect(draftHost).toHaveAttribute("hidden");
      expect(draftLifecycle.latestProps?.isVisible).toBe(false);
    }

    await user.click(screen.getByRole("button", { name: "执行" }));
    const restoredDraft = screen.getByTestId("mock-draft-view");
    expect(restoredDraft).toBe(initialDraft);
    expect(restoredDraft).toHaveAttribute("data-instance-id", "1");
    expect(draftHost).not.toHaveAttribute("hidden");
    expect(draftLifecycle.latestProps?.isVisible).toBe(true);
    expect(draftLifecycle.mountCount).toBe(1);
    expect(draftLifecycle.unmountCount).toBe(0);
    expect(draftLifecycle.isVisibleHistory).toEqual([true, false, true]);
  });

  it("A3: Draft 态点击侧栏 Session、切换项目范围、创建成功、openSessionById 或删除该项目时均卸载销毁且再次新建为新实例", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await screen.findByTestId("mock-issues-view");
    await user.click(screen.getByRole("button", { name: "执行" }));
    await screen.findByText("单窗口运行会话");
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "redwhisk" }));

    // 1) 点击侧栏已有 Session 销毁实例 1
    await user.click(screen.getByRole("button", { name: "新建 Session" }));
    expect(screen.getByTestId("mock-draft-view")).toHaveAttribute(
      "data-instance-id",
      "1",
    );
    await user.click(screen.getByRole("button", { name: /单窗口运行会话/ }));
    expect(screen.queryByTestId("mock-draft-view")).not.toBeInTheDocument();
    expect(draftLifecycle.unmountCount).toBe(1);

    // 2) 切换单项目范围到其他项目销毁实例 2
    await user.click(screen.getByRole("button", { name: "新建 Session" }));
    expect(screen.getByTestId("mock-draft-view")).toHaveAttribute(
      "data-instance-id",
      "2",
    );
    await user.click(
      screen.getByRole("button", { name: /redwhisk \(切换项目范围\)/ }),
    );
    await user.click(screen.getByRole("button", { name: "acme-api" }));
    expect(screen.queryByTestId("mock-draft-view")).not.toBeInTheDocument();
    expect(draftLifecycle.unmountCount).toBe(2);

    // 3) 提交创建成功销毁实例 3
    await user.click(screen.getByRole("button", { name: "新建 Session" }));
    expect(screen.getByTestId("mock-draft-view")).toHaveTextContent(
      "Draft:acme-api",
    );
    expect(screen.getByTestId("mock-draft-view")).toHaveAttribute(
      "data-instance-id",
      "3",
    );
    sessionFixtureState.sessions = [
      ...sessionFixtureState.sessions,
      makeStandaloneSession({
        sessionId: 999,
        projectId: 2,
        projectName: "acme-api",
        title: "新创建会话",
      }),
    ];
    await user.click(screen.getByRole("button", { name: "模拟首条发送" }));
    await waitFor(() => {
      expect(screen.queryByTestId("mock-draft-view")).not.toBeInTheDocument();
      expect(draftLifecycle.unmountCount).toBe(3);
    });

    // 4) 收到 openSessionById 销毁实例 4
    await user.click(screen.getByRole("button", { name: "新建 Session" }));
    expect(screen.getByTestId("mock-draft-view")).toHaveAttribute(
      "data-instance-id",
      "4",
    );
    await act(async () => {
      emitTauriEvent(OPEN_AGENT_SESSION_EVENT, {
        projectId: 2,
        sessionId: 202,
      });
    });
    await waitFor(() => {
      expect(screen.queryByTestId("mock-draft-view")).not.toBeInTheDocument();
      expect(draftLifecycle.unmountCount).toBe(4);
    });

    // 5) 切回 redwhisk 后切去设置删除该项目销毁实例 5
    await user.click(
      screen.getByRole("button", { name: /acme-api \(切换项目范围\)/ }),
    );
    await user.click(screen.getByRole("button", { name: "redwhisk" }));
    await user.click(screen.getByRole("button", { name: "新建 Session" }));
    expect(screen.getByTestId("mock-draft-view")).toHaveAttribute(
      "data-instance-id",
      "5",
    );
    await user.click(screen.getByRole("button", { name: "设置" }));
    await screen.findByTestId("mock-unified-settings");
    sessionFixtureState.sessions = sessionFixtureState.sessions.filter(
      (session) => session.projectId !== 1,
    );
    await user.click(screen.getByRole("button", { name: "remove-project-1" }));
    await waitFor(() => {
      expect(screen.queryByTestId("mock-draft-view")).not.toBeInTheDocument();
      expect(draftLifecycle.unmountCount).toBe(5);
    });
  });
});
