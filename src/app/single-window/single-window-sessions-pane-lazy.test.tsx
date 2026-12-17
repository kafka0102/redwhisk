import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  listAgentSessions,
  type AgentSessionListItem,
} from "../../features/agents/agent-session-commands";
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

const sessionsPaneSpy = vi.hoisted(() => ({
  moduleEvaluations: 0,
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
  listen: vi.fn(() => Promise.resolve(() => undefined)),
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

vi.mock("./single-window-issues-view", () => ({
  SingleWindowIssuesView: () => <div data-testid="mock-issues-view" />,
}));

vi.mock("../../features/agents/single-window/single-window-draft-view", () => ({
  SingleWindowDraftView: () => <div data-testid="mock-draft-view" />,
}));

vi.mock(
  "../../features/agents/single-window/single-window-sessions-pane",
  async () => {
    sessionsPaneSpy.moduleEvaluations += 1;
    const React = await import("react");
    return {
      SingleWindowSessionsPane: ({
        selectedSession,
      }: {
        selectedSession: AgentSessionListItem | null;
      }) => {
        const [localCounter, setLocalCounter] = React.useState(0);
        return (
          <div data-testid="mock-sessions-pane">
            <span>
              {selectedSession
                ? `Session:${selectedSession.sessionId}`
                : "Session:none"}
            </span>
            <span data-testid="sessions-pane-local-count">{localCounter}</span>
            <button
              type="button"
              onClick={() => setLocalCounter((value) => value + 1)}
            >
              increment-pane-state
            </button>
          </div>
        );
      },
    };
  },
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

describe("SingleWindowWorkbenchApp SingleWindowSessionsPane 懒加载隔离", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionFixtureState.sessions = [
      makeStandaloneSession({
        sessionId: 101,
        projectId: 1,
        projectName: "alpha-repo",
        title: "Alpha Session",
      }),
    ];
    vi.mocked(initializeLocalData).mockResolvedValue({
      databaseExists: true,
      currentVersion: "1",
      appliedVersions: ["1"],
    });
    vi.mocked(listProjects).mockResolvedValue({
      projects: [makeSingleWindowProjectItem(1, "alpha-repo")],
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

  it("冷启动默认 Issues 视图不解析也不挂载 SingleWindowSessionsPane", async () => {
    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowWorkbenchApp />
      </I18nProvider>,
    );

    expect(await screen.findByTestId("mock-issues-view")).toBeInTheDocument();
    expect(sessionsPaneSpy.moduleEvaluations).toBe(0);
    expect(document.querySelector(".activity-keep-alive-host")).toBeNull();
    expect(screen.queryByTestId("mock-sessions-pane")).toBeNull();
  });

  it("首次切入 Sessions 异步挂载，切回 Issues 保持保活状态，移除选中项目清空会话后卸载", async () => {
    const user = userEvent.setup();

    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowWorkbenchApp />
      </I18nProvider>,
    );

    expect(await screen.findByTestId("mock-issues-view")).toBeInTheDocument();
    expect(sessionsPaneSpy.moduleEvaluations).toBe(0);

    await user.click(screen.getByRole("button", { name: "执行" }));
    expect(await screen.findByTestId("mock-sessions-pane")).toBeInTheDocument();
    expect(sessionsPaneSpy.moduleEvaluations).toBe(1);

    const keepAliveHost = document.querySelector(".activity-keep-alive-host");
    expect(keepAliveHost).not.toBeNull();
    expect(keepAliveHost?.hasAttribute("hidden")).toBe(false);

    await user.click(
      await screen.findByRole("button", { name: /Alpha Session/ }),
    );
    expect(await screen.findByText("Session:101")).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "increment-pane-state" }),
    );
    expect(screen.getByTestId("sessions-pane-local-count")).toHaveTextContent(
      "1",
    );

    await user.click(screen.getByRole("button", { name: "Issues" }));
    expect(await screen.findByTestId("mock-issues-view")).toBeInTheDocument();
    expect(keepAliveHost).toBeInTheDocument();
    expect(keepAliveHost?.hasAttribute("hidden")).toBe(true);
    expect(screen.getByTestId("sessions-pane-local-count")).toHaveTextContent(
      "1",
    );

    await user.click(screen.getByRole("button", { name: "设置" }));
    expect(
      await screen.findByTestId("mock-unified-settings"),
    ).toBeInTheDocument();

    sessionFixtureState.sessions = [];
    await user.click(screen.getByRole("button", { name: "remove-project-1" }));

    await waitFor(() => {
      expect(document.querySelector(".activity-keep-alive-host")).toBeNull();
    });
    expect(screen.queryByTestId("mock-sessions-pane")).toBeNull();

    await user.click(screen.getByRole("button", { name: "执行" }));
    expect(await screen.findByTestId("mock-sessions-pane")).toBeInTheDocument();
    expect(screen.getByTestId("sessions-pane-local-count")).toHaveTextContent(
      "0",
    );
  });
});
