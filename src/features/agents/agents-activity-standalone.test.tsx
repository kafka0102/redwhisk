import { createElement } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentsActivity } from "./agents-activity";
import { defaultAgentsActivityIssues } from "./agents-activity-test-support";
import {
  deleteAgentSession,
  listAgentSessions,
  readAgentSessionTerminal,
  updateAgentSessionTitle,
} from "./agent-session-commands";
import { clearSessionReturnState } from "./session-pane/session-return-cache";
import { clearSessionWorkspaceCacheForTest } from "./session-workspace/use-session-workspace-cache";
import { clearSessionToolTabsCacheForTest } from "./use-session-tool-tabs";
import { makeAgentSession } from "../../test/agent-session-fixture";
import { resetActiveFileRefreshStateForTests } from "../../shared/workspace/use-active-file-refresh";

const issueCommandMocks = vi.hoisted(() => ({
  completeIssueClean: vi.fn(),
  completeIssueFlow: vi.fn(),
  completeIssueManual: vi.fn(),
  detectAgentCommitCompletion: vi.fn(),
  listIssues: vi.fn(),
  markIssueReview: vi.fn(),
  updateIssue: vi.fn(),
}));

const terminalCommandMocks = vi.hoisted(() => ({
  closeProjectTerminal: vi.fn(),
  createTemporaryProjectTerminal: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => undefined),
}));

vi.mock("./session-pane/agent-session-view", () => ({
  AgentSessionView: ({
    isActive,
    sessionId,
  }: {
    isActive?: boolean;
    sessionId: number;
  }) =>
    createElement("div", {
      "aria-label": "Agent session message stream",
      "data-active": String(isActive),
      "data-session-id": String(sessionId),
      "data-testid": "agent-session-view",
    }),
}));

vi.mock("./session-pane/agent-tui-session-view", () => ({
  AgentTuiSessionView: ({
    agentType,
    isActive,
    sessionId,
  }: {
    agentType?: string;
    isActive?: boolean;
    sessionId: number;
  }) =>
    createElement("div", {
      "aria-label": "Agent TUI session view",
      "data-active": String(isActive),
      "data-agent-type": agentType ?? "",
      "data-session-id": String(sessionId),
      "data-testid": "agent-tui-session-view",
    }),
}));

vi.mock("./agent-session-commands", () => ({
  deleteAgentSession: vi.fn(),
  injectAgentSessionPrompt: vi.fn(),
  listAgentSessions: vi.fn(),
  openOriginalAgentSession: vi.fn(),
  readAgentSessionTerminal: vi.fn(),
  resumeAgentSession: vi.fn(),
  setAgentSessionAttention: vi.fn(),
  updateAgentSessionTitle: vi.fn(),
  sendAgentMessage: vi.fn(),
}));

vi.mock("./session-workspace/session-workspace-commands", () => ({
  COMMIT_HISTORY_PAGE_SIZE: 50,
  getProjectWorktreeChanges: vi
    .fn()
    .mockResolvedValue({ signature: "changes", files: [] }),
  getProjectWorktreeCommitHistory: vi.fn().mockResolvedValue({
    signature: "commits",
    commits: [],
    isWorktree: false,
    hasMore: false,
  }),
  getProjectWorktreeFileTree: vi
    .fn()
    .mockResolvedValue({ signature: "tree", nodes: [] }),
  listCodeWorkspaceRoots: vi.fn().mockResolvedValue({ roots: [] }),
  readProjectWorktreeDiff: vi.fn(),
  readProjectWorktreeFile: vi.fn(),
}));

vi.mock("../issues/issue-commands", () => issueCommandMocks);
vi.mock("../terminals/project-terminal-commands", () => terminalCommandMocks);

const listAgentSessionsMock = vi.mocked(listAgentSessions);
const readAgentSessionTerminalMock = vi.mocked(readAgentSessionTerminal);
const deleteAgentSessionMock = vi.mocked(deleteAgentSession);
const updateAgentSessionTitleMock = vi.mocked(updateAgentSessionTitle);

describe("AgentsActivity standalone session AC-21~AC-23", () => {
  beforeEach(() => {
    listAgentSessionsMock.mockReset();
    readAgentSessionTerminalMock.mockReset();
    readAgentSessionTerminalMock.mockResolvedValue({
      sessionId: 806,
      snapshot: "独立会话归档正文",
      isActive: false,
    });
    deleteAgentSessionMock.mockReset();
    updateAgentSessionTitleMock.mockReset();
    issueCommandMocks.listIssues.mockReset();
    issueCommandMocks.listIssues.mockResolvedValue({
      issues: defaultAgentsActivityIssues(),
    });
    deleteAgentSessionMock.mockResolvedValue({ sessionId: 804 });
    updateAgentSessionTitleMock.mockResolvedValue({
      sessionId: 803,
      title: "Renamed Directly",
    });
  });

  afterEach(() => {
    clearSessionToolTabsCacheForTest();
    clearSessionWorkspaceCacheForTest();
    resetActiveFileRefreshStateForTests();
  });

  it("opens standalone session side panel on Session tab without calling listIssues and resets to Session tab on switch", async () => {
    clearSessionReturnState(1);
    const user = userEvent.setup();
    listAgentSessionsMock.mockResolvedValue({
      sessions: [
        makeAgentSession({
          sessionId: 801,
          number: 1,
          issueId: null,
          issueNumber: null,
          issueTitle: null,
          issueStatus: null,
          title: "Standalone One",
          lastActiveAt: 1_780_638_600_000,
          startedAt: 1_780_638_500_000,
          agentProfileId: 1,
          agentProfileName: "Codex Profile",
          logPath: "/tmp/session-801.log",
          startupModel: "gpt-5",
        }),
        makeAgentSession({
          sessionId: 802,
          number: 2,
          issueId: null,
          issueNumber: null,
          issueTitle: null,
          issueStatus: null,
          title: "Standalone Two",
          agentType: "opencode",
          lastActiveAt: 1_780_638_550_000,
          startedAt: 1_780_638_450_000,
          agentProfileId: 2,
          agentProfileName: "OpenCode Profile",
          workspaceMode: "worktree",
          workspacePath: "/tmp/repo/.worktrees/session-2",
          workspaceBranch: "session-2-repo",
          logPath: "/tmp/session-802.log",
          startupModel: "opencode/big-pickle",
        }),
      ],
    });

    render(<AgentsActivity activeSessionId={801} projectId={1} />);

    await screen.findByRole("heading", { level: 3, name: "Standalone One" });
    await user.click(
      screen.getByRole("button", { name: "Open session side panel" }),
    );

    const panel = await screen.findByRole("complementary", {
      name: "Session side panel",
    });
    const tabs = within(panel).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      "Session",
      "Changes",
      "Files",
    ]);
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    expect(issueCommandMocks.listIssues).not.toHaveBeenCalled();
    expect(
      within(panel).queryByRole("heading", { name: "Issue info" }),
    ).not.toBeInTheDocument();
    expect(
      within(panel).getByRole("heading", { name: "Run parameters" }),
    ).toBeInTheDocument();
    expect(
      within(panel).getByRole("heading", { name: "Session info" }),
    ).toBeInTheDocument();

    await user.click(within(panel).getByRole("tab", { name: "Changes" }));
    expect(within(panel).getByRole("tab", { name: "Changes" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    await user.click(screen.getByRole("button", { name: /Standalone Two/ }));
    expect(within(panel).getByRole("tab", { name: "Session" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("edits standalone session title inline by clicking header title directly", async () => {
    clearSessionReturnState(1);
    const user = userEvent.setup();
    const base803 = {
      sessionId: 803,
      number: 3,
      issueId: null,
      issueNumber: null,
      issueTitle: null,
      issueStatus: null,
      startedAt: 1_780_638_500_000,
      agentProfileId: 1,
      agentProfileName: "Codex Profile",
      originBranch: null,
      workspaceBranch: null,
      logPath: "/tmp/session-803.log",
      startupModel: null,
    };
    listAgentSessionsMock
      .mockResolvedValueOnce({
        sessions: [
          makeAgentSession({
            ...base803,
            title: "Click To Rename",
            lastActiveAt: 1_780_638_600_000,
          }),
        ],
      })
      .mockResolvedValue({
        sessions: [
          makeAgentSession({
            ...base803,
            title: "Renamed Directly",
            lastActiveAt: 1_780_638_700_000,
          }),
        ],
      });

    render(<AgentsActivity activeSessionId={803} projectId={1} />);

    const editButton = await screen.findByRole("button", {
      name: "Edit session title",
    });
    await user.click(editButton);

    const input = screen.getByRole("textbox", { name: "Session title" });
    await user.clear(input);
    await user.type(input, "Renamed Directly{Enter}");

    await waitFor(() => {
      expect(updateAgentSessionTitleMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 803,
        title: "Renamed Directly",
      });
    });
    expect(
      await screen.findByRole("heading", {
        level: 3,
        name: "Renamed Directly",
      }),
    ).toBeInTheDocument();
  });

  it("shows default-checked worktree cleanup checkbox for managed worktree delete and respects unchecked / external", async () => {
    clearSessionReturnState(1);
    const user = userEvent.setup();
    const worktreeSession = makeAgentSession({
      sessionId: 804,
      number: 4,
      issueId: null,
      issueNumber: null,
      issueTitle: null,
      issueStatus: null,
      title: "Managed Worktree",
      lastActiveAt: 1_780_638_600_000,
      startedAt: 1_780_638_500_000,
      agentProfileId: 1,
      agentProfileName: "Codex Profile",
      workspaceMode: "worktree",
      workspacePath: "/tmp/repo/.worktrees/session-4-repo",
      workspaceBranch: "session-4-repo",
      logPath: "/tmp/session-804.log",
      startupModel: null,
    });
    const externalWorktreeSession = {
      ...worktreeSession,
      sessionId: 805,
      number: 5,
      title: "External Worktree",
      worktreeOwner: "external" as const,
    };

    listAgentSessionsMock
      .mockResolvedValueOnce({
        sessions: [worktreeSession, externalWorktreeSession],
      })
      .mockResolvedValueOnce({
        sessions: [worktreeSession, externalWorktreeSession],
      })
      .mockResolvedValue({
        sessions: [externalWorktreeSession],
      });

    render(<AgentsActivity activeSessionId={804} projectId={1} />);

    // 1. 取消勾选后确认 → deleteWorktree: false
    await user.click(
      await screen.findByRole("button", { name: "More session actions" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "Delete session" }),
    );
    const checkbox = screen.getByRole("checkbox", {
      name: "Also delete associated worktree and working branch",
    });
    expect(checkbox).toBeChecked();
    await user.click(checkbox);
    expect(checkbox).not.toBeChecked();
    await user.click(screen.getByRole("button", { name: "Confirm" }));

    await waitFor(() => {
      expect(deleteAgentSessionMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 804,
        deleteWorktree: false,
      });
    });

    // 2. 再次打开删除确认框 → 默认重新勾选 → 直接确认传 deleteWorktree: true
    deleteAgentSessionMock.mockClear();
    await user.click(
      await screen.findByRole("button", { name: "More session actions" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "Delete session" }),
    );
    const checkboxAgain = screen.getByRole("checkbox", {
      name: "Also delete associated worktree and working branch",
    });
    expect(checkboxAgain).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Confirm" }));

    await waitFor(() => {
      expect(deleteAgentSessionMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 804,
        deleteWorktree: true,
      });
    });

    // 3. external worktree 不显示复选框，确认传 deleteWorktree: false
    deleteAgentSessionMock.mockClear();
    await screen.findByRole("heading", {
      level: 3,
      name: "External Worktree",
    });
    await user.click(
      screen.getByRole("button", { name: "More session actions" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "Delete session" }),
    );
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() => {
      expect(deleteAgentSessionMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 805,
        deleteWorktree: false,
      });
    });
  });

  it("AgentsActivity 向 SessionWorkspaceEntry 写入 issueId，使已归档关闭的独立会话进入只读归档视图", async () => {
    clearSessionReturnState(1);
    listAgentSessionsMock.mockResolvedValue({
      sessions: [
        makeAgentSession({
          sessionId: 806,
          number: 6,
          issueId: null,
          issueNumber: null,
          issueTitle: null,
          issueStatus: null,
          status: "closed",
          title: "Archived Standalone",
          displayMode: "json",
          logPath:
            "/tmp/data/session-logs/archive/project-1/archive-project-1-standalone-session-806.log",
        }),
      ],
    });

    const { container } = render(
      <AgentsActivity activeSessionId={806} projectId={1} />,
    );

    expect(
      await screen.findByLabelText("Completed issue archive"),
    ).toBeInTheDocument();
    expect(
      container.querySelector(".completed-session-review__surface"),
    ).not.toBeNull();
    expect(screen.queryByTestId("agent-session-view")).not.toBeInTheDocument();
  });
});
