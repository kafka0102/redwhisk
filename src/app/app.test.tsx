import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "./app";
import { listAgentSessions } from "../features/agents/agent-session-commands";
import {
  listMonitoredAgentSessions,
  openMonitoredAgentSession,
} from "../features/agents/session-notifications/session-monitor-commands";
import {
  listProjectChangeRequests,
  syncProjectChangeRequests,
} from "../features/issues/change-request-commands";
import { listIssues } from "../features/issues/issue-commands";
import { resetIssuePageStateCacheForTests } from "../features/issues/issues-activity-cache";
import {
  initializeLocalData,
  listProjects,
  type ProjectListResponse,
} from "../features/project/project-commands";
import { getProjectIssueSourceSettings } from "../features/settings/issue-source-commands";
import {
  getUserProfile,
  listAgentProfiles,
  listProjectLabels,
  listSavedAgentSkills,
} from "../features/settings/settings-commands";
import { makeAgentSession } from "../test/agent-session-fixture";
import { makeEmptyChangeRequestListResponse } from "./single-window/single-window-test-fixtures";

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
}));

const mockAppWindow = {
  label: "main",
  isFocused: vi.fn().mockResolvedValue(false),
  isMaximized: vi.fn().mockResolvedValue(false),
  maximize: vi.fn().mockResolvedValue(undefined),
  requestUserAttention: vi.fn().mockResolvedValue(undefined),
  setPosition: vi.fn().mockResolvedValue(undefined),
  setSize: vi.fn().mockResolvedValue(undefined),
  unmaximize: vi.fn().mockResolvedValue(undefined),
};

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: vi.fn(() => mockAppWindow),
  LogicalPosition: class LogicalPosition {
    constructor(
      public x: number,
      public y: number,
    ) {}
  },
  LogicalSize: class LogicalSize {
    constructor(
      public width: number,
      public height: number,
    ) {}
  },
  UserAttentionType: {
    Critical: "critical",
    Informational: "informational",
  },
  primaryMonitor: vi.fn().mockResolvedValue(null),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(vi.fn())),
}));

vi.mock("@tauri-apps/plugin-notification", () => ({
  isPermissionGranted: vi.fn().mockResolvedValue(false),
  removeActive: vi.fn().mockResolvedValue(undefined),
  requestPermission: vi.fn().mockResolvedValue("denied"),
  sendNotification: vi.fn(),
}));

vi.mock("../shared/audio/notification-sound", () => ({
  playNotificationSound: vi.fn(),
}));

vi.mock("../features/project/project-commands", () => ({
  createProject: vi.fn(),
  getProjectIcon: vi.fn(async ({ projectId }: { projectId: number }) => ({
    projectId,
    dataUri: null,
  })),
  initializeLocalData: vi.fn(),
  listProjects: vi.fn(),
  validateProjectRepoPath: vi.fn(),
}));

vi.mock(
  "../features/agents/session-notifications/session-monitor-commands",
  () => ({
    closeSessionMonitorWindow: vi.fn(),
    listMonitoredAgentSessions: vi.fn(),
    OPEN_AGENT_SESSION_EVENT: "open-agent-session",
    openMonitoredAgentSession: vi.fn(),
    openSessionMonitorWindow: vi.fn().mockResolvedValue({
      windowLabel: "session-monitor",
    }),
  }),
);

vi.mock("../features/agents/agent-session-commands", () => ({
  listAgentSessions: vi.fn(),
  readAgentTimeline: vi.fn(),
  updateAgentSessionTitle: vi.fn(),
}));

vi.mock("../features/issues/issue-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../features/issues/issue-commands")>();
  return {
    ...actual,
    listIssues: vi.fn(),
  };
});

vi.mock("../features/issues/change-request-commands", () => ({
  CHANGE_REQUEST_SYNC_CHANGED_EVENT: "change-request-sync-changed",
  listProjectChangeRequests: vi.fn(),
  syncProjectChangeRequests: vi.fn(),
}));

vi.mock("../features/terminals/project-terminal-commands", () => ({
  ensureProjectTerminals: vi.fn(),
}));

vi.mock("../features/settings/issue-source-commands", () => ({
  getProjectIssueSourceSettings: vi.fn(),
}));

vi.mock("../features/settings/settings-commands", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../features/settings/settings-commands")
    >();
  return {
    ...actual,
    getUserProfile: vi.fn(),
    listAgentProfiles: vi.fn(),
    listProjectLabels: vi.fn(),
    listSavedAgentSkills: vi.fn(),
  };
});

vi.mock("../shared/commands/app-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../shared/commands/app-commands")>();
  return {
    ...actual,
    setAppTheme: vi.fn().mockResolvedValue(undefined),
  };
});

const initializeLocalDataMock = vi.mocked(initializeLocalData);
const listProjectsMock = vi.mocked(listProjects);
const listIssuesMock = vi.mocked(listIssues);
const listProjectChangeRequestsMock = vi.mocked(listProjectChangeRequests);
const syncProjectChangeRequestsMock = vi.mocked(syncProjectChangeRequests);
const listAgentSessionsMock = vi.mocked(listAgentSessions);
const listMonitoredAgentSessionsMock = vi.mocked(listMonitoredAgentSessions);
const openMonitoredAgentSessionMock = vi.mocked(openMonitoredAgentSession);
const getProjectIssueSourceSettingsMock = vi.mocked(
  getProjectIssueSourceSettings,
);
const getUserProfileMock = vi.mocked(getUserProfile);
const listAgentProfilesMock = vi.mocked(listAgentProfiles);
const listProjectLabelsMock = vi.mocked(listProjectLabels);
const listSavedAgentSkillsMock = vi.mocked(listSavedAgentSkills);

const SAMPLE_PROJECTS: ProjectListResponse = {
  projects: [
    {
      id: 1,
      name: "RedWhisk",
      repoPath: "/Users/kafka0102/workspace/kafka/redwhisk",
      worktreeLocation: "repo_sibling",
      worktreeSetupCommand: "",
      completionAction: "merge_to_base",
      prTarget: "issue_base",
      prDraft: true,
      confirmCompletionAction: false,
      createdAt: 1_780_581_600_000,
      lastOpenedAt: 1_780_624_800_000,
      hiddenInAll: false,
      pinnedAt: null,
      lastIssueActivityAt: null,
      defaultWorkflowId: null,
      pathStatus: "available",
    },
  ],
};

describe("App entry", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/");
    window.localStorage.clear();
    document.documentElement.className = "";
    document.body.className = "";
    resetIssuePageStateCacheForTests();
    vi.clearAllMocks();

    initializeLocalDataMock.mockResolvedValue({
      databaseExists: true,
      currentVersion: "0001_core",
      appliedVersions: [],
    });
    listProjectsMock.mockResolvedValue(SAMPLE_PROJECTS);
    listIssuesMock.mockResolvedValue({ issues: [] });
    listProjectChangeRequestsMock.mockResolvedValue(
      makeEmptyChangeRequestListResponse(),
    );
    syncProjectChangeRequestsMock.mockResolvedValue({
      outcome: "skipped",
      errorCode: null,
    });
    listAgentSessionsMock.mockResolvedValue({ sessions: [] });
    listMonitoredAgentSessionsMock.mockResolvedValue({ sessions: [] });
    openMonitoredAgentSessionMock.mockResolvedValue({
      emitted: true,
      windowLabel: "main",
    });
    getProjectIssueSourceSettingsMock.mockResolvedValue({
      projectId: 1,
      issueSourceMode: "local",
      issueDisplayMode: "board",
      issueSyncScope: "all_open",
      issueSyncLabel: null,
      issueSyncEnabled: false,
      issueSyncIntervalSeconds: 90,
      issueWritebackCloseOnComplete: false,
      issueWritebackCloseOnPrMerge: false,
      issueWritebackComment: false,
      issueCreateSource: "local",
      issueProgressMode: "card_plus_milestones",
      localIssueCount: 0,
      remoteIssueCount: 0,
      connection: {
        provider: null,
        hostUrl: null,
        repoPath: null,
        login: null,
        cliInstalled: false,
        cliAuthenticated: false,
        authStatus: "unknown",
        checkedAt: 1,
      },
    });
    getUserProfileMock.mockResolvedValue({ id: 1, name: "", avatarPath: null });
    listAgentProfilesMock.mockResolvedValue({ profiles: [] });
    listProjectLabelsMock.mockResolvedValue({ labels: [] });
    listSavedAgentSkillsMock.mockResolvedValue({ skills: [] });
  });

  it("默认 App 入口始终渲染 SingleWindowWorkbenchApp 而非 ProjectHome/AppShell", async () => {
    // 即使遗留了旧版窗口模式存储或 ?projectId= 参数，入口仍固定为单窗口工作台。
    window.localStorage.setItem("redwhisk.windowMode", "multi");
    window.history.replaceState(null, "", "/?projectId=1");

    render(<App />);

    expect(
      await screen.findByRole(
        "button",
        { name: /^所有项目$/ },
        { timeout: 5000 },
      ),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("navigation", { name: "主导航" }),
    ).toBeInTheDocument();
    expect(document.querySelector(".project-home")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "打开项目 RedWhisk" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("menu", { name: "项目切换器" }),
    ).not.toBeInTheDocument();
    expect(listAgentSessionsMock).toHaveBeenCalledWith(null);
  });

  it("?surface=session-monitor&ownerWindowLabel=main 渲染 SessionMonitorSurface 并透传 ownerWindowLabel", async () => {
    const user = userEvent.setup();
    window.history.replaceState(
      null,
      "",
      "/?surface=session-monitor&ownerWindowLabel=main",
    );
    listMonitoredAgentSessionsMock.mockResolvedValue({
      sessions: [
        makeAgentSession({
          sessionId: 42,
          projectId: 1,
          projectName: "RedWhisk",
          issueTitle: null,
          title: "Monitored Task",
          status: "running",
        }),
      ],
    });

    render(<App />);

    expect(document.documentElement).toHaveClass("session-monitor-window");
    expect(document.body).toHaveClass("session-monitor-window");
    await waitFor(() => {
      expect(document.querySelector(".session-monitor-surface")).not.toBeNull();
    });
    expect(
      screen.queryByRole("navigation", { name: "主导航" }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "会话监控" }));
    await user.click(await screen.findByText("Monitored Task"));
    await user.click(document.querySelector(".agent-session-monitor__view")!);

    expect(openMonitoredAgentSessionMock).toHaveBeenCalledWith({
      ownerWindowLabel: "main",
      projectId: 1,
      sessionId: 42,
    });
  });

  it("缺少 ownerWindowLabel 时安全回落单窗口 SingleWindowWorkbenchApp", async () => {
    window.history.replaceState(null, "", "/?surface=session-monitor");

    render(<App />);

    expect(
      await screen.findByRole(
        "button",
        { name: /^所有项目$/ },
        { timeout: 5000 },
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("navigation", { name: "主导航" }),
    ).toBeInTheDocument();
    expect(document.querySelector(".session-monitor-surface")).toBeNull();
    expect(document.documentElement).not.toHaveClass("session-monitor-window");
    expect(document.body).not.toHaveClass("session-monitor-window");
  });

  it("挂载时安装 installBlockEscapeDefaultAction，卸载时清理", async () => {
    const beforeMountEscape = new KeyboardEvent("keydown", {
      key: "Escape",
      code: "Escape",
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(beforeMountEscape);
    expect(beforeMountEscape.defaultPrevented).toBe(false);

    const { unmount } = render(<App />);
    await screen.findByRole("button", { name: /^所有项目$/ });

    const mountedEscape = new KeyboardEvent("keydown", {
      key: "Escape",
      code: "Escape",
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(mountedEscape);
    expect(mountedEscape.defaultPrevented).toBe(true);

    unmount();

    const afterUnmountEscape = new KeyboardEvent("keydown", {
      key: "Escape",
      code: "Escape",
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(afterUnmountEscape);
    expect(afterUnmountEscape.defaultPrevented).toBe(false);
    await waitFor(() => {
      expect(listProjectsMock).toHaveBeenCalled();
    });
  });

  it("挂载时安装 installBlockDefaultContextMenu，卸载时清理", async () => {
    const beforeMountEvent = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(beforeMountEvent);
    expect(beforeMountEvent.defaultPrevented).toBe(false);

    const { unmount } = render(<App />);
    await screen.findByRole("button", { name: /^所有项目$/ });

    const mountedEvent = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(mountedEvent);
    expect(mountedEvent.defaultPrevented).toBe(true);

    unmount();

    const afterUnmountEvent = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(afterUnmountEvent);
    expect(afterUnmountEvent.defaultPrevented).toBe(false);
    await waitFor(() => {
      expect(listProjectsMock).toHaveBeenCalled();
    });
  });
});
