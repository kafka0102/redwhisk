import { useEffect } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ActivityRouter } from "./activity-router";
import { AppShell } from "./app-shell";
import { getDefaultProjectTerminalsActivityState } from "../features/terminals/project-terminals-activity-state";
import {
  closeProjectTerminal,
  createProjectTerminal,
  listProjectTerminals,
} from "../features/terminals/project-terminal-commands";

const mockAppWindow = {
  label: "main",
  isMaximized: vi.fn().mockResolvedValue(false),
  maximize: vi.fn().mockResolvedValue(undefined),
  unmaximize: vi.fn().mockResolvedValue(undefined),
};

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => mockAppWindow,
}));

vi.mock("../features/project/project-switcher", () => ({
  ProjectSwitcher: () => <div className="project-switcher">switcher</div>,
}));

vi.mock("../features/app-update/use-update-status", () => ({
  useUpdateStatus: () => ({
    status: null,
    dismiss: vi.fn(),
  }),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(vi.fn()),
}));

vi.mock("../features/issues/issues-activity", () => ({
  IssuesActivity: ({
    issuesReturnSignal,
    onOpenProjectSettingsLabels,
  }: {
    issuesReturnSignal?: number;
    onOpenProjectSettingsLabels?: () => void;
  }) => (
    <div>
      <div>issues activity</div>
      <div>issues signal:{issuesReturnSignal ?? 0}</div>
      <button type="button" onClick={onOpenProjectSettingsLabels}>
        open labels settings
      </button>
    </div>
  ),
}));

const agentsActivityMocks = vi.hoisted(() => ({
  mountCount: 0,
  unmountCount: 0,
}));

vi.mock("../features/agents/agents-activity", () => ({
  AgentsActivity: ({
    activeSessionId,
    isActivityVisible,
  }: {
    activeSessionId?: number | null;
    isActivityVisible?: boolean;
  }) => {
    useEffect(() => {
      agentsActivityMocks.mountCount += 1;
      return () => {
        agentsActivityMocks.unmountCount += 1;
      };
    }, []);

    return (
      <div
        data-testid="mock-agents-activity"
        data-visible={String(isActivityVisible)}
      >
        <div>agents activity {activeSessionId}</div>
      </div>
    );
  },
}));

vi.mock("../features/code/code-activity", () => ({
  CodeActivity: ({
    projectId,
    sourceFileOpenRequest,
  }: {
    projectId: number;
    sourceFileOpenRequest?: {
      filePath: string;
      requestId: number;
      workspacePath: string;
    } | null;
  }) => (
    <div>
      <div>code activity {projectId}</div>
      {sourceFileOpenRequest ? (
        <div>
          {`source ${sourceFileOpenRequest.requestId} ${sourceFileOpenRequest.workspacePath} ${sourceFileOpenRequest.filePath}`}
        </div>
      ) : null}
    </div>
  ),
}));

vi.mock("../features/changes/changes-activity", () => ({
  ChangesActivity: ({
    onOpenChangedSourceFile,
    projectId,
  }: {
    onOpenChangedSourceFile?: (request: {
      filePath: string;
      workspacePath: string;
    }) => void;
    projectId: number;
  }) => (
    <div>
      <div>changes activity {projectId}</div>
      <button
        type="button"
        onClick={() =>
          onOpenChangedSourceFile?.({
            filePath: "src/app.ts",
            workspacePath: "/tmp/repo.wt/issue-1",
          })
        }
      >
        Open changed source
      </button>
    </div>
  ),
}));

vi.mock(
  "../features/agents/session-notifications/use-agent-session-notifications",
  () => ({
    useAgentSessionNotifications: vi.fn(),
  }),
);

vi.mock("../features/settings/project-settings-activity", () => ({
  ProjectSettingsActivity: ({ activeMenu }: { activeMenu?: string }) => (
    <div>project settings activity {activeMenu}</div>
  ),
}));

vi.mock("../features/settings/global-settings-activity", () => ({
  GlobalSettingsActivity: () => <div>global settings activity</div>,
}));

vi.mock("../features/terminals/project-terminal", () => ({
  ProjectTerminal: ({
    projectId,
    sessionId,
  }: {
    projectId: number;
    sessionId: number;
  }) => (
    <div data-testid={`project-terminal:${projectId}:${sessionId}`}>
      terminal {sessionId}
    </div>
  ),
}));

vi.mock("../features/terminals/project-terminal-commands", () => ({
  closeProjectTerminal: vi.fn(),
  createProjectTerminal: vi.fn(),
  listProjectTerminals: vi.fn(),
}));

const createProjectTerminalMock = vi.mocked(createProjectTerminal);
const closeProjectTerminalMock = vi.mocked(closeProjectTerminal);
const listProjectTerminalsMock = vi.mocked(listProjectTerminals);

describe("AppShell terminals activity persistence", () => {
  beforeEach(() => {
    agentsActivityMocks.mountCount = 0;
    agentsActivityMocks.unmountCount = 0;
    createProjectTerminalMock.mockReset();
    closeProjectTerminalMock.mockReset();
    listProjectTerminalsMock.mockReset();
    createProjectTerminalMock.mockResolvedValue({
      configId: 101,
      sessionId: -1,
      name: "local-dev-web",
      workingDir: "/tmp/redwhisk",
      launchCommand: "/bin/zsh",
    });
    closeProjectTerminalMock.mockResolvedValue(undefined);
    listProjectTerminalsMock.mockResolvedValue({ terminals: [] });
  });

  it("keeps project terminals after switching away and back", async () => {
    const user = userEvent.setup();
    listProjectTerminalsMock
      .mockResolvedValueOnce({ terminals: [] })
      .mockResolvedValue({
        terminals: [
          {
            configId: 101,
            sessionId: -1,
            name: "local-dev-web",
            workingDir: "/tmp/redwhisk",
            launchCommand: "/bin/zsh",
          },
        ],
      });

    render(
      <AppShell
        onCreateProject={() => {}}
        onOpenInCurrentWindow={async () => {}}
        onProjectUpdated={() => {}}
        onProjectsRefresh={vi.fn().mockResolvedValue(undefined)}
        project={{
          id: 1,
          name: "RedWhisk",
          path: "/tmp/redwhisk",
          worktreeLocation: "repo_sibling",
          worktreeSetupCommand: "",
          recentOpenedAt: "2026-06-15T00:00:00.000Z",
          status: "available",
          hasOpenWindow: false,
        }}
        projects={[]}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Terminals" }));
    await user.click(
      await screen.findByRole(
        "button",
        { name: "+ New terminal" },
        { timeout: 3000 },
      ),
    );

    await waitFor(() => {
      expect(createProjectTerminalMock).toHaveBeenCalledWith({ projectId: 1 });
    });

    await waitFor(() => {
      expect(screen.getByTestId("project-terminal:1:-1")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Issues" }));
    expect(screen.getByText("issues activity")).toBeInTheDocument();
    // 终端 Activity keep-alive：切走后 xterm 宿主仍挂载（hidden），避免 catch-up 花屏。
    expect(screen.getByTestId("project-terminal:1:-1")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Terminals" }));

    await waitFor(() => {
      expect(screen.getByTestId("project-terminal:1:-1")).toBeInTheDocument();
    });
    expect(
      screen.getByRole("button", { name: "local-dev-web" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("does not rehydrate empty terminals repeatedly", async () => {
    const user = userEvent.setup();

    render(
      <AppShell
        onCreateProject={() => {}}
        onOpenInCurrentWindow={async () => {}}
        onProjectUpdated={() => {}}
        onProjectsRefresh={vi.fn().mockResolvedValue(undefined)}
        project={{
          id: 1,
          name: "RedWhisk",
          path: "/tmp/redwhisk",
          worktreeLocation: "repo_sibling",
          worktreeSetupCommand: "",
          recentOpenedAt: "2026-06-15T00:00:00.000Z",
          status: "available",
          hasOpenWindow: false,
        }}
        projects={[]}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Terminals" }));

    await waitFor(() => {
      expect(listProjectTerminalsMock).toHaveBeenCalledTimes(1);
    });

    expect(
      screen.getByRole("button", { name: "+ New terminal" }),
    ).toBeInTheDocument();
  });

  it("opens project settings on the labels tab when requested from issues", async () => {
    const user = userEvent.setup();

    render(
      <AppShell
        onCreateProject={() => {}}
        onOpenInCurrentWindow={async () => {}}
        onProjectUpdated={() => {}}
        onProjectsRefresh={vi.fn().mockResolvedValue(undefined)}
        project={{
          id: 1,
          name: "RedWhisk",
          path: "/tmp/redwhisk",
          worktreeLocation: "repo_sibling",
          worktreeSetupCommand: "",
          recentOpenedAt: "2026-06-15T00:00:00.000Z",
          status: "available",
          hasOpenWindow: false,
        }}
        projects={[]}
      />,
    );

    await user.click(
      screen.getByRole("button", { name: "open labels settings" }),
    );

    expect(
      await screen.findByText("project settings activity labels"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Project Settings" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("opens the selected agent session from a desktop monitor request", async () => {
    render(
      <AppShell
        onCreateProject={() => {}}
        onOpenInCurrentWindow={async () => {}}
        onProjectUpdated={() => {}}
        onProjectsRefresh={vi.fn().mockResolvedValue(undefined)}
        project={{
          id: 1,
          name: "RedWhisk",
          path: "/tmp/redwhisk",
          worktreeLocation: "repo_sibling",
          worktreeSetupCommand: "",
          recentOpenedAt: "2026-06-15T00:00:00.000Z",
          status: "available",
          hasOpenWindow: false,
        }}
        projects={[]}
        openAgentSessionRequest={{
          projectId: 1,
          requestId: 1,
          sessionId: 7,
        }}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("agents activity 7")).toBeInTheDocument();
    });

    expect(screen.getByRole("button", { name: "Agents" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("increments the issues return signal when the Issues icon is clicked while already on Issues", async () => {
    const user = userEvent.setup();
    render(
      <AppShell
        onCreateProject={() => {}}
        onOpenInCurrentWindow={async () => {}}
        onProjectUpdated={() => {}}
        onProjectsRefresh={vi.fn().mockResolvedValue(undefined)}
        project={{
          id: 1,
          name: "RedWhisk",
          path: "/tmp/redwhisk",
          worktreeLocation: "repo_sibling",
          worktreeSetupCommand: "",
          recentOpenedAt: "2026-06-15T00:00:00.000Z",
          status: "available",
          hasOpenWindow: false,
        }}
        projects={[]}
      />,
    );

    expect(screen.getByText("issues signal:0")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Issues" }));

    expect(screen.getByText("issues signal:1")).toBeInTheDocument();
  });

  it("opens the independent Code activity between Agents and Terminals", async () => {
    const user = userEvent.setup();
    render(
      <AppShell
        onCreateProject={() => {}}
        onOpenInCurrentWindow={async () => {}}
        onProjectUpdated={() => {}}
        onProjectsRefresh={vi.fn().mockResolvedValue(undefined)}
        project={{
          id: 1,
          name: "RedWhisk",
          path: "/tmp/redwhisk",
          worktreeLocation: "repo_sibling",
          worktreeSetupCommand: "",
          recentOpenedAt: "2026-06-15T00:00:00.000Z",
          status: "available",
          hasOpenWindow: false,
        }}
        projects={[]}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Code" }));

    expect(await screen.findByText("code activity 1")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Code" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(
      within(screen.getByRole("navigation", { name: "Activity Bar" }))
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual([
      "Issues",
      "Agents",
      "Code",
      "Changes",
      "Terminals",
      "Project Settings",
      "Global Settings",
    ]);
  });

  it("opens the independent Changes activity between Code and Terminals", async () => {
    const user = userEvent.setup();
    render(
      <AppShell
        onCreateProject={() => {}}
        onOpenInCurrentWindow={async () => {}}
        onProjectUpdated={() => {}}
        onProjectsRefresh={vi.fn().mockResolvedValue(undefined)}
        project={{
          id: 1,
          name: "RedWhisk",
          path: "/tmp/redwhisk",
          worktreeLocation: "repo_sibling",
          worktreeSetupCommand: "",
          recentOpenedAt: "2026-06-15T00:00:00.000Z",
          status: "available",
          hasOpenWindow: false,
        }}
        projects={[]}
      />,
    );

    const changesButton = screen.getByRole("button", { name: "Changes" });
    const codeButton = screen.getByRole("button", { name: "Code" });
    const terminalsButton = screen.getByRole("button", { name: "Terminals" });

    const navButtons = within(
      screen.getByRole("navigation", { name: "Activity Bar" }),
    ).getAllByRole("button");
    const codeIndex = navButtons.indexOf(codeButton);
    const changesIndex = navButtons.indexOf(changesButton);
    const terminalsIndex = navButtons.indexOf(terminalsButton);
    expect(codeIndex).toBeLessThan(changesIndex);
    expect(changesIndex).toBeLessThan(terminalsIndex);

    await user.click(changesButton);

    expect(await screen.findByText("changes activity 1")).toBeInTheDocument();
    expect(changesButton).toHaveAttribute("aria-pressed", "true");
  });

  it("switches to code and delivers the changed source file request", async () => {
    const user = userEvent.setup();
    render(
      <AppShell
        onCreateProject={() => {}}
        onOpenInCurrentWindow={async () => {}}
        onProjectUpdated={() => {}}
        onProjectsRefresh={vi.fn().mockResolvedValue(undefined)}
        project={{
          id: 1,
          name: "RedWhisk",
          path: "/tmp/redwhisk",
          worktreeLocation: "repo_sibling",
          worktreeSetupCommand: "",
          recentOpenedAt: "2026-06-15T00:00:00.000Z",
          status: "available",
          hasOpenWindow: false,
        }}
        projects={[]}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Changes" }));
    await user.click(
      await screen.findByRole("button", { name: "Open changed source" }),
    );

    expect(
      await screen.findByText("source 1 /tmp/repo.wt/issue-1 src/app.ts"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Code" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.queryByText("changes activity 1")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Changes" }));
    await user.click(
      await screen.findByRole("button", { name: "Open changed source" }),
    );

    expect(
      await screen.findByText("source 2 /tmp/repo.wt/issue-1 src/app.ts"),
    ).toBeInTheDocument();
  });

  it("keeps AgentsActivity mounted with hidden host across activity switches and global settings", async () => {
    const user = userEvent.setup();
    render(
      <AppShell
        onCreateProject={() => {}}
        onOpenInCurrentWindow={async () => {}}
        onProjectUpdated={() => {}}
        onProjectsRefresh={vi.fn().mockResolvedValue(undefined)}
        project={{
          id: 1,
          name: "RedWhisk",
          path: "/tmp/redwhisk",
          worktreeLocation: "repo_sibling",
          worktreeSetupCommand: "",
          recentOpenedAt: "2026-06-15T00:00:00.000Z",
          status: "available",
          hasOpenWindow: false,
        }}
        projects={[]}
      />,
    );

    expect(
      screen.queryByTestId("mock-agents-activity"),
    ).not.toBeInTheDocument();
    expect(agentsActivityMocks.mountCount).toBe(0);

    await user.click(screen.getByRole("button", { name: "Agents" }));
    const agentsNode = await screen.findByTestId("mock-agents-activity");
    const keepAliveHost = agentsNode.closest(".activity-keep-alive-host");
    expect(keepAliveHost).not.toBeNull();
    expect(keepAliveHost).not.toHaveAttribute("hidden");
    expect(agentsNode).toHaveAttribute("data-visible", "true");
    expect(agentsActivityMocks.mountCount).toBe(1);
    expect(agentsActivityMocks.unmountCount).toBe(0);

    await user.click(screen.getByRole("button", { name: "Issues" }));
    expect(screen.getByText("issues activity")).toBeInTheDocument();
    expect(keepAliveHost).toHaveAttribute("hidden");
    expect(agentsNode).toHaveAttribute("data-visible", "false");
    expect(agentsActivityMocks.mountCount).toBe(1);
    expect(agentsActivityMocks.unmountCount).toBe(0);

    await user.click(screen.getByRole("button", { name: "Agents" }));
    expect(keepAliveHost).not.toHaveAttribute("hidden");
    expect(agentsNode).toHaveAttribute("data-visible", "true");
    expect(agentsActivityMocks.mountCount).toBe(1);
    expect(agentsActivityMocks.unmountCount).toBe(0);

    await user.click(screen.getByRole("button", { name: "Global Settings" }));
    expect(
      await screen.findByText("global settings activity"),
    ).toBeInTheDocument();
    expect(keepAliveHost).toHaveAttribute("hidden");
    expect(agentsNode).toHaveAttribute("data-visible", "false");
    expect(agentsActivityMocks.mountCount).toBe(1);
    expect(agentsActivityMocks.unmountCount).toBe(0);

    await user.click(screen.getByRole("button", { name: "Agents" }));
    expect(
      screen.queryByText("global settings activity"),
    ).not.toBeInTheDocument();
    expect(keepAliveHost).not.toHaveAttribute("hidden");
    expect(agentsNode).toHaveAttribute("data-visible", "true");
    expect(agentsActivityMocks.mountCount).toBe(1);
    expect(agentsActivityMocks.unmountCount).toBe(0);
  });

  it("ActivityRouter defaults isHidden to false when omitted", async () => {
    const baseProps = {
      activeActivity: "agents" as const,
      activeAgentSessionId: null,
      activeProjectSettingsMenu: "general" as const,
      onOpenAgentsActivity: vi.fn(),
      onOpenIssue: vi.fn(),
      onOpenProjectSettingsLabels: vi.fn(),
      onOpenProjectSettings: vi.fn(),
      onProjectSettingsMenuChange: vi.fn(),
      onProjectUpdated: vi.fn(),
      onOpenChangedSourceFile: vi.fn(),
      onProjectTerminalsStateChange: vi.fn(),
      onSelectAgentSession: vi.fn(),
      projectId: 1,
      projectCodeWorkspaces: [],
      projectName: "RedWhisk",
      projectPath: "/tmp/redwhisk",
      projectWorktreeLocation: "repo_sibling" as const,
      projectWorktreeSetupCommand: "",
      projectTerminalsState: getDefaultProjectTerminalsActivityState(),
      requestedIssue: null,
      sourceFileOpenRequest: null,
    };

    const { rerender } = render(<ActivityRouter {...baseProps} />);

    const agentsNode = await screen.findByTestId("mock-agents-activity");
    expect(agentsNode).toHaveAttribute("data-visible", "true");
    expect(agentsNode.closest(".activity-keep-alive-host")).not.toHaveAttribute(
      "hidden",
    );

    rerender(<ActivityRouter {...baseProps} isHidden />);
    expect(agentsNode).toHaveAttribute("data-visible", "false");
    expect(agentsNode.closest(".activity-keep-alive-host")).toHaveAttribute(
      "hidden",
    );
  });

  it("unmounts IssuesActivity when Global Settings opens and restores it on switch back", async () => {
    const user = userEvent.setup();
    render(
      <AppShell
        onCreateProject={() => {}}
        onOpenInCurrentWindow={async () => {}}
        onProjectUpdated={() => {}}
        onProjectsRefresh={vi.fn().mockResolvedValue(undefined)}
        project={{
          id: 1,
          name: "RedWhisk",
          path: "/tmp/redwhisk",
          worktreeLocation: "repo_sibling",
          worktreeSetupCommand: "",
          recentOpenedAt: "2026-06-15T00:00:00.000Z",
          status: "available",
          hasOpenWindow: false,
        }}
        projects={[]}
      />,
    );

    expect(screen.getByText("issues activity")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Global Settings" }));
    expect(
      await screen.findByText("global settings activity"),
    ).toBeInTheDocument();
    expect(screen.queryByText("issues activity")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Issues" }));
    expect(
      screen.queryByText("global settings activity"),
    ).not.toBeInTheDocument();
    expect(screen.getByText("issues activity")).toBeInTheDocument();
  });

  it("keeps ProjectTerminalsActivity mounted with hidden host when Global Settings opens and restores visibility on switch back", async () => {
    const user = userEvent.setup();
    listProjectTerminalsMock.mockResolvedValue({
      terminals: [
        {
          configId: 101,
          sessionId: -1,
          name: "local-dev-web",
          workingDir: "/tmp/redwhisk",
          launchCommand: "/bin/zsh",
        },
      ],
    });

    render(
      <AppShell
        onCreateProject={() => {}}
        onOpenInCurrentWindow={async () => {}}
        onProjectUpdated={() => {}}
        onProjectsRefresh={vi.fn().mockResolvedValue(undefined)}
        project={{
          id: 1,
          name: "RedWhisk",
          path: "/tmp/redwhisk",
          worktreeLocation: "repo_sibling",
          worktreeSetupCommand: "",
          recentOpenedAt: "2026-06-15T00:00:00.000Z",
          status: "available",
          hasOpenWindow: false,
        }}
        projects={[]}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Terminals" }));
    const terminalNode = await screen.findByTestId(
      "project-terminal:1:-1",
      {},
      { timeout: 3000 },
    );
    const keepAliveHost = terminalNode.closest(".activity-keep-alive-host");
    expect(keepAliveHost).not.toBeNull();
    expect(keepAliveHost).not.toHaveAttribute("hidden");

    await user.click(screen.getByRole("button", { name: "Global Settings" }));
    expect(
      await screen.findByText("global settings activity"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("project-terminal:1:-1")).toBeInTheDocument();
    expect(keepAliveHost).toHaveAttribute("hidden");

    await user.click(screen.getByRole("button", { name: "Terminals" }));
    expect(
      screen.queryByText("global settings activity"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("project-terminal:1:-1")).toBeInTheDocument();
    expect(keepAliveHost).not.toHaveAttribute("hidden");
  });
});
