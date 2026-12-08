import { createElement } from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSessionListChangedEvent } from "./agent-session-events";

import { AgentsActivity } from "./agents-activity";
import { defaultAgentsActivityIssues } from "./agents-activity-test-support";
import {
  deleteAgentSession,
  injectAgentSessionPrompt,
  listAgentSessions,
  readAgentSessionTerminal,
  switchAgentSessionDisplayMode,
  updateAgentSessionTitle,
} from "./agent-session-commands";
import { completeStandaloneAgentSession } from "./standalone-session-complete-commands";
import { deleteIssue } from "../../shared/issues/issue-delete-command";
import { clearSessionReturnState } from "./session-pane/session-return-cache";
import { clearSessionWorkspaceCacheForTest } from "./session-workspace/use-session-workspace-cache";
import { clearSessionToolTabsCacheForTest } from "./use-session-tool-tabs";
import { makeAgentSession } from "../../test/agent-session-fixture";
import { resetActiveFileRefreshStateForTests } from "../../shared/workspace/use-active-file-refresh";

const eventMocks = vi.hoisted(() => ({
  listeners: [] as Array<{
    eventName: string;
    callback: (event: { payload: AgentSessionListChangedEvent }) => void;
  }>,
  unlisten: vi.fn(),
}));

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
  listen: vi.fn(
    (
      eventName: string,
      callback: (event: { payload: AgentSessionListChangedEvent }) => void,
    ) => {
      eventMocks.listeners.push({ eventName, callback });
      return Promise.resolve(eventMocks.unlisten);
    },
  ),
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
  switchAgentSessionDisplayMode: vi.fn(),
  updateAgentSessionTitle: vi.fn(),
  sendAgentMessage: vi.fn(),
}));

vi.mock("../../shared/issues/issue-delete-command", () => ({
  deleteIssue: vi.fn(),
}));

vi.mock("./standalone-session-complete-commands", () => ({
  completeStandaloneAgentSession: vi.fn(),
  detectStandaloneAgentCommitCompletion: vi.fn(),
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
const injectAgentSessionPromptMock = vi.mocked(injectAgentSessionPrompt);
const switchAgentSessionDisplayModeMock = vi.mocked(
  switchAgentSessionDisplayMode,
);
const deleteIssueMock = vi.mocked(deleteIssue);
const completeStandaloneSessionMock = vi.mocked(completeStandaloneAgentSession);

describe("AgentsActivity standalone session AC-21~AC-23", () => {
  beforeEach(() => {
    eventMocks.listeners = [];
    eventMocks.unlisten.mockReset();
    listAgentSessionsMock.mockReset();
    readAgentSessionTerminalMock.mockReset();
    readAgentSessionTerminalMock.mockResolvedValue({
      sessionId: 806,
      snapshot: "独立会话归档正文",
      isActive: false,
    });
    deleteAgentSessionMock.mockReset();
    updateAgentSessionTitleMock.mockReset();
    injectAgentSessionPromptMock.mockReset();
    switchAgentSessionDisplayModeMock.mockReset();
    deleteIssueMock.mockReset();
    completeStandaloneSessionMock.mockReset();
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
      await screen.findByRole("button", { name: "Open status options" }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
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
      await screen.findByRole("button", { name: "Open status options" }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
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
      screen.getByRole("button", { name: "Open status options" }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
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

  it("AgentsActivity 关联 Issue 菜单删除支持远程默认勾选与已完成态 ⋯，触发 onLinkedIssueDeleted 且省略回调不报错", async () => {
    clearSessionReturnState(1);
    const user = userEvent.setup();
    const onLinkedIssueDeleted = vi.fn();
    const remoteLinked = makeAgentSession({
      sessionId: 811,
      number: 11,
      issueId: 88,
      issueNumber: 88,
      issueTitle: "Remote Issue 88",
      issueStatus: "review",
      issueSource: "remote",
      issueExternalProvider: "github",
      status: "stopped",
      title: "Linked Review Session",
    });
    const completedLocal = makeAgentSession({
      sessionId: 812,
      number: 12,
      issueId: 89,
      issueNumber: 89,
      issueTitle: "Completed Issue 89",
      issueStatus: "completed",
      issueSource: "local",
      status: "closed",
      title: "Linked Done Session",
    });

    listAgentSessionsMock
      .mockResolvedValueOnce({ sessions: [remoteLinked, completedLocal] })
      .mockResolvedValue({ sessions: [completedLocal] });
    deleteIssueMock
      .mockResolvedValueOnce({ issueId: 88, linkedSessionId: 811 })
      .mockResolvedValueOnce({ issueId: 89, linkedSessionId: 812 });

    const { rerender } = render(
      <AgentsActivity
        activeSessionId={811}
        projectId={1}
        onLinkedIssueDeleted={onLinkedIssueDeleted}
      />,
    );

    await user.click(
      await screen.findByRole("button", { name: "Open status options" }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));

    const dialog = await screen.findByRole("dialog", {
      name: "Delete linked Issue",
    });
    const syncCheckbox = within(dialog).getByRole("checkbox", {
      name: "Also delete the Issue on GitHub",
    });
    expect(syncCheckbox).toBeChecked();
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));

    await waitFor(() => {
      expect(deleteIssueMock).toHaveBeenCalledWith({
        projectId: 1,
        issueId: 88,
        syncDeleteHost: true,
      });
    });
    expect(onLinkedIssueDeleted).toHaveBeenCalledWith(1, 88);

    // 省略 onLinkedIssueDeleted 时在已完成关联 Issue (⋯) 删除同样安全工作
    rerender(
      <AgentsActivity key="no-cb" activeSessionId={812} projectId={1} />,
    );
    await user.click(
      await screen.findByRole("button", { name: "More session actions" }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));

    const localDialog = await screen.findByRole("dialog", {
      name: "Delete linked Issue",
    });
    expect(within(localDialog).queryByRole("checkbox")).not.toBeInTheDocument();
    await user.click(
      within(localDialog).getByRole("button", { name: "Delete" }),
    );

    await waitFor(() => {
      expect(deleteIssueMock).toHaveBeenCalledWith({
        projectId: 1,
        issueId: 89,
        syncDeleteHost: false,
      });
    });
  });

  it("AgentsActivity 独立完成流：无 worktree 直接归档且保留改名，有 worktree 走确认/Dirty/冲突合并", async () => {
    clearSessionReturnState(1);
    const user = userEvent.setup();
    const archivePath =
      "/tmp/data/session-logs/archive/project-1/archive-project-1-standalone-session-821.log";
    const branchStandalone = makeAgentSession({
      sessionId: 821,
      number: 21,
      issueId: null,
      issueNumber: null,
      issueTitle: null,
      issueStatus: null,
      status: "stopped",
      workspaceMode: "current_branch",
      title: "Direct Standalone",
    });
    const worktreeStandalone = makeAgentSession({
      sessionId: 822,
      number: 22,
      issueId: null,
      issueNumber: null,
      issueTitle: null,
      issueStatus: null,
      status: "stopped",
      workspaceMode: "worktree",
      worktreeOwner: "redwhisk",
      workspaceBranch: "standalone-822",
      targetBranch: "main",
      title: "Worktree Standalone",
    });
    const archivedStandalone = {
      ...branchStandalone,
      status: "closed" as const,
      logPath: archivePath,
    };

    completeStandaloneSessionMock.mockResolvedValueOnce({
      action: "completed",
      sessionId: 821,
      message: "ok",
      mergeBlockReason: null,
      targetBranch: null,
      workspaceBranch: null,
      workspacePath: null,
      actualPath: null,
      drifted: false,
      headBefore: null,
      archiveLogPath: archivePath,
      worktreeCleaned: false,
      ignoreDirty: false,
    });
    listAgentSessionsMock
      .mockResolvedValueOnce({
        sessions: [branchStandalone, worktreeStandalone],
      })
      .mockResolvedValue({
        sessions: [archivedStandalone, worktreeStandalone],
      });

    render(<AgentsActivity activeSessionId={821} projectId={1} />);

    await user.click(await screen.findByRole("button", { name: "Mark done" }));
    await waitFor(() => {
      expect(completeStandaloneSessionMock).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: 1, sessionId: 821 }),
      );
    });

    expect(
      await screen.findByRole("button", { name: "More session actions" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByLabelText("Completed issue archive"),
    ).toBeInTheDocument();
    // 传统双行已完成独立 Session 仍保留内联标题编辑按钮
    expect(
      screen.getByRole("button", { name: "Edit session title" }),
    ).toBeInTheDocument();

    // 切到有 worktree 的独立会话：确认窗取消 -> 重开确认 -> Dirty -> MergeConflict -> Auto-merge
    await user.click(screen.getByText("Worktree Standalone"));
    await user.click(await screen.findByRole("button", { name: "Mark done" }));

    const confirmDialog = await screen.findByRole("dialog", {
      name: "Complete standalone session",
    });
    await user.click(
      within(confirmDialog).getByRole("button", { name: "Cancel" }),
    );
    expect(completeStandaloneSessionMock).toHaveBeenCalledTimes(1);

    completeStandaloneSessionMock
      .mockResolvedValueOnce({
        action: "prompt_dirty_decision",
        sessionId: 822,
        message: "dirty",
        mergeBlockReason: null,
        targetBranch: "main",
        workspaceBranch: "standalone-822",
        workspacePath: "/tmp/wt-822",
        actualPath: "/tmp/wt-822",
        drifted: false,
        headBefore: "deadbeef",
        archiveLogPath: null,
        worktreeCleaned: false,
        ignoreDirty: false,
      })
      .mockResolvedValueOnce({
        action: "blocked",
        sessionId: 822,
        message: "conflict",
        mergeBlockReason: "merge_conflict",
        targetBranch: "main",
        workspaceBranch: "standalone-822",
        workspacePath: "/tmp/wt-822",
        actualPath: "/tmp/wt-822",
        drifted: false,
        headBefore: null,
        archiveLogPath: null,
        worktreeCleaned: false,
        ignoreDirty: false,
      });
    injectAgentSessionPromptMock.mockResolvedValueOnce({
      sessionId: 822,
      providerSessionId: null,
    });

    await user.click(screen.getByRole("button", { name: "Mark done" }));
    await user.click(
      await screen.findByRole("button", {
        name: "Merge into base and complete",
      }),
    );
    await user.click(
      await screen.findByRole("button", {
        name: "Discard & complete without commit",
      }),
    );

    expect(
      await screen.findByRole("dialog", {
        name: "Let the agent auto-merge the current branch into the base branch?",
      }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Auto-merge" }));

    await waitFor(() => {
      expect(injectAgentSessionPromptMock).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: 1,
          sessionId: 822,
          kind: "follow_up",
        }),
      );
    });
  });

  it("AgentsActivity 运行中切换展示形式先弹确认，失败时弹出错误提示，切换会话重置菜单", async () => {
    clearSessionReturnState(1);
    const user = userEvent.setup();
    const runningSession = makeAgentSession({
      sessionId: 831,
      number: 31,
      issueId: null,
      issueNumber: null,
      issueTitle: null,
      issueStatus: null,
      status: "running",
      agentType: "codex",
      displayMode: "json",
      title: "Running Standalone",
    });
    const idleSession = makeAgentSession({
      sessionId: 832,
      number: 32,
      issueId: null,
      issueNumber: null,
      issueTitle: null,
      issueStatus: null,
      status: "stopped",
      agentType: "codex",
      displayMode: "json",
      title: "Idle Standalone",
    });
    listAgentSessionsMock.mockResolvedValue({
      sessions: [runningSession, idleSession],
    });
    switchAgentSessionDisplayModeMock.mockRejectedValueOnce(
      new Error("双行切换模式失败"),
    );

    render(<AgentsActivity activeSessionId={831} projectId={1} />);

    // 先打开菜单不点击，直接切换会话，确认新会话下菜单已关闭
    await user.click(
      await screen.findByRole("button", { name: "Open status options" }),
    );
    expect(screen.getByRole("menu")).toBeInTheDocument();
    await user.click(screen.getByText("Idle Standalone"));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    // 切回运行中会话，点 Switch to TUI -> 弹出确认 -> 确认后调用并展示错误
    await user.click(screen.getByText("Running Standalone"));
    await user.click(
      await screen.findByRole("button", { name: "Open status options" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "Switch to TUI" }),
    );

    expect(
      await screen.findByRole("dialog", { name: "Switch display mode" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Stop and switch" }));

    await waitFor(() => {
      expect(switchAgentSessionDisplayModeMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 831,
      });
    });
    const errorDialog = await screen.findByRole("dialog");
    expect(errorDialog).toHaveTextContent("双行切换模式失败");
  });

  it("AgentsActivity 同 sessionId 经异步刷新变为已完成态后，原本打开的下拉菜单自动关闭且切换为 ⋯", async () => {
    clearSessionReturnState(1);
    const user = userEvent.setup();
    const archivePath =
      "/tmp/data/session-logs/archive/project-1/archive-project-1-standalone-session-841.log";
    const runningStandalone = makeAgentSession({
      sessionId: 841,
      number: 41,
      issueId: null,
      issueNumber: null,
      issueTitle: null,
      issueStatus: null,
      status: "running",
      title: "Async Completing Standalone",
    });
    const archivedStandalone = {
      ...runningStandalone,
      status: "closed" as const,
      logPath: archivePath,
    };
    const runningLinked = makeAgentSession({
      sessionId: 842,
      number: 42,
      issueId: 91,
      issueNumber: 91,
      issueTitle: "Async Completing Linked",
      issueStatus: "running",
      status: "running",
      title: "Async Completing Linked",
    });
    const completedLinked = {
      ...runningLinked,
      issueStatus: "completed" as const,
      status: "closed" as const,
    };

    listAgentSessionsMock
      .mockResolvedValueOnce({ sessions: [runningStandalone, runningLinked] })
      .mockResolvedValueOnce({ sessions: [archivedStandalone, runningLinked] })
      .mockResolvedValue({ sessions: [archivedStandalone, completedLinked] });

    render(<AgentsActivity activeSessionId={841} projectId={1} />);

    // 1. 独立 Session 打开下拉菜单后，同 sessionId 异步刷新变为已完成归档
    await user.click(
      await screen.findByRole("button", { name: "Open status options" }),
    );
    expect(screen.getByRole("menu")).toBeInTheDocument();

    act(() => {
      for (const listener of eventMocks.listeners) {
        if (listener.eventName === "agent-session-list-changed") {
          listener.callback({
            payload: {
              projectId: 1,
              sessionId: 841,
              reason: "session_closed",
            },
          });
        }
      }
    });

    await waitFor(
      () => {
        expect(
          screen.getByRole("button", { name: "More session actions" }),
        ).toBeInTheDocument();
      },
      { timeout: 2_500 },
    );
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Mark done" }),
    ).not.toBeInTheDocument();

    // 2. 切到关联 Issue 会话打开下拉菜单后，同 sessionId 异步刷新变为 completed
    await user.click(screen.getByText("Async Completing Linked"));
    await user.click(
      await screen.findByRole("button", { name: "Open status options" }),
    );
    expect(screen.getByRole("menu")).toBeInTheDocument();

    act(() => {
      for (const listener of eventMocks.listeners) {
        if (listener.eventName === "agent-session-list-changed") {
          listener.callback({
            payload: {
              projectId: 1,
              sessionId: 842,
              reason: "session_closed",
            },
          });
        }
      }
    });

    await waitFor(
      () => {
        expect(
          screen.getByRole("button", { name: "More session actions" }),
        ).toBeInTheDocument();
      },
      { timeout: 2_500 },
    );
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Mark review" }),
    ).not.toBeInTheDocument();
  });
});
