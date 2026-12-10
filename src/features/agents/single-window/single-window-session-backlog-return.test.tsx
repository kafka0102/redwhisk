import { useState, type ReactNode } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import {
  deleteIssueWorktree,
  getIssueWorktreeStatus,
  returnIssueToBacklog,
} from "../../../shared/issues/issue-backlog-commands";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import {
  listAgentSessions,
  type AgentSessionListItem,
} from "../agent-session-commands";
import { SingleWindowSessionsPane } from "./single-window-sessions-pane";

vi.mock("../agent-session-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../agent-session-commands")>();
  return {
    ...actual,
    deleteAgentSession: vi.fn(),
    injectAgentSessionPrompt: vi.fn(),
    listAgentSessions: vi.fn(),
    setAgentSessionAttention: vi.fn(),
    switchAgentSessionDisplayMode: vi.fn(),
    updateAgentSessionTitle: vi.fn(),
  };
});

vi.mock("../../../shared/issues/issue-delete-command", () => ({
  deleteIssue: vi.fn(),
}));

vi.mock(
  "../../../shared/issues/issue-backlog-commands",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../shared/issues/issue-backlog-commands")
      >();
    return {
      ...actual,
      getIssueWorktreeStatus: vi.fn(),
      returnIssueToBacklog: vi.fn(),
      deleteIssueWorktree: vi.fn(),
    };
  },
);

vi.mock("../standalone-session-complete-commands", () => ({
  completeStandaloneAgentSession: vi.fn(),
  detectStandaloneAgentCommitCompletion: vi.fn(),
}));

vi.mock("../session-pane/session-workspace-pane", () => ({
  SessionWorkspacePane: ({
    isCurrent,
    singleRowTopbar,
    topbarRightActions,
    workspace,
  }: {
    isCurrent: boolean;
    singleRowTopbar?: boolean;
    topbarRightActions?: ReactNode;
    workspace: { sessionId: number };
  }) => (
    <div
      data-testid={`mock-workspace-pane-${workspace.sessionId}`}
      hidden={!isCurrent}
    >
      {singleRowTopbar ? (
        <div className="session-workspace-tabs session-workspace-tabs--single-row">
          <div className="session-workspace-tabs__topbar">
            <div className="session-workspace-tabs__list" role="tablist" />
            <div className="session-workspace-tabs__right-actions">
              {topbarRightActions}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  ),
}));

vi.mock("../session-side-panel/session-side-panel", () => ({
  SessionSidePanel: () => <aside data-testid="mock-session-side-panel" />,
}));

vi.mock(
  "../session-workspace/session-workspace-commands",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../session-workspace/session-workspace-commands")
      >();
    return {
      ...actual,
      getProjectWorktreeChanges: vi.fn(),
      getProjectWorktreeCommitHistory: vi.fn(),
      getProjectWorktreeFileTree: vi.fn(),
      readProjectWorktreeDiff: vi.fn(),
      readProjectWorktreeFile: vi.fn(),
    };
  },
);

vi.mock("../../terminals/project-terminal-commands", () => ({
  createTemporaryProjectTerminal: vi.fn(),
  closeProjectTerminal: vi.fn(),
}));

const listSessionsMock = vi.mocked(listAgentSessions);
const getWorktreeStatusMock = vi.mocked(getIssueWorktreeStatus);
const returnIssueToBacklogMock = vi.mocked(returnIssueToBacklog);
const deleteIssueWorktreeMock = vi.mocked(deleteIssueWorktree);

function PaneHarness({
  initialSessions,
  initialSelectedSessionId,
  refreshSessions,
  onSelectSession,
  onLinkedIssueReturnedToBacklog,
}: {
  initialSessions: AgentSessionListItem[];
  initialSelectedSessionId: number | null;
  refreshSessions: () => Promise<AgentSessionListItem[]>;
  onSelectSession?: (sessionId: number | null) => void;
  onLinkedIssueReturnedToBacklog?: (
    projectId: number,
    issueId: number,
    errorMessage?: string | null,
  ) => void;
}) {
  const [sessions, setSessions] =
    useState<AgentSessionListItem[]>(initialSessions);
  const [selectedId, setSelectedId] = useState<number | null>(
    initialSelectedSessionId,
  );
  const selectedSession =
    sessions.find((session) => session.sessionId === selectedId) ?? null;

  return (
    <I18nProvider fixedLocale="zh">
      <div>
        {sessions.map((session) => (
          <button
            key={session.sessionId}
            type="button"
            onClick={() => setSelectedId(session.sessionId)}
          >
            {`switch-to-${session.sessionId}`}
          </button>
        ))}
        <SingleWindowSessionsPane
          allSessions={sessions}
          setAllSessions={setSessions}
          selectedSession={selectedSession}
          refreshSessions={refreshSessions}
          onSelectSession={(nextId) => {
            setSelectedId(nextId);
            onSelectSession?.(nextId);
          }}
          {...(onLinkedIssueReturnedToBacklog
            ? { onLinkedIssueReturnedToBacklog }
            : {})}
        />
      </div>
    </I18nProvider>
  );
}

describe("SingleWindowSessionsPane 右上角状态菜单退回待办集成", () => {
  beforeEach(() => {
    listSessionsMock.mockReset().mockResolvedValue({ sessions: [] });
    getWorktreeStatusMock.mockReset();
    returnIssueToBacklogMock.mockReset();
    deleteIssueWorktreeMock.mockReset();

    getWorktreeStatusMock.mockResolvedValue({
      exists: false,
      canDelete: false,
      workspacePath: null,
      workspaceBranch: null,
    });
    returnIssueToBacklogMock.mockResolvedValue({
      id: 88,
      status: "backlog",
      updatedAt: 2_000,
    });
    deleteIssueWorktreeMock.mockResolvedValue({
      issueId: 88,
      deleted: true,
      workspacePath: "/tmp/wt-88",
    });
  });

  it("running 与 review 菜单顶部分别渲染「待办」且主按钮保持不变，completed 菜单仅含删除", async () => {
    const user = userEvent.setup();
    const runningLinked = makeAgentSession({
      sessionId: 101,
      projectId: 10,
      issueId: 88,
      issueNumber: 88,
      issueTitle: "Running Issue",
      issueStatus: "running",
      status: "running",
      agentType: "codex",
      displayMode: "json",
    });
    const reviewLinked = makeAgentSession({
      sessionId: 102,
      projectId: 10,
      issueId: 89,
      issueNumber: 89,
      issueTitle: "Review Issue",
      issueStatus: "review",
      status: "stopped",
      agentType: "codex",
      displayMode: "json",
    });
    const completedLinked = makeAgentSession({
      sessionId: 103,
      projectId: 10,
      issueId: 90,
      issueNumber: 90,
      issueTitle: "Completed Issue",
      issueStatus: "completed",
      status: "closed",
      agentType: "codex",
      displayMode: "json",
    });
    const sessions = [runningLinked, reviewLinked, completedLinked];

    render(
      <PaneHarness
        initialSessions={sessions}
        initialSelectedSessionId={101}
        refreshSessions={vi.fn().mockResolvedValue(sessions)}
      />,
    );

    // 1. running：主按钮仍为 移至 Review，菜单项顺序为 待办 / 待验收 / 已完成 / 切换到 TUI / 删除
    expect(
      screen.getByRole("button", { name: "移至 Review" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    expect(screen.getAllByRole("menuitem").map((el) => el.textContent)).toEqual(
      ["待办", "待验收", "已完成", "切换到 TUI", "删除"],
    );

    // 2. review：主按钮仍为 标记完成，菜单项顶部新增 待办
    await user.click(screen.getByRole("button", { name: "switch-to-102" }));
    expect(
      screen.getByRole("button", { name: "标记完成" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    expect(screen.getAllByRole("menuitem").map((el) => el.textContent)).toEqual(
      ["待办", "切换到 TUI", "删除"],
    );

    // 3. completed：⋯ 菜单仅含 删除，不含 待办
    await user.click(screen.getByRole("button", { name: "switch-to-103" }));
    await user.click(screen.getByRole("button", { name: "更多会话操作" }));
    expect(screen.getAllByRole("menuitem").map((el) => el.textContent)).toEqual(
      ["删除"],
    );
  });

  it("running 点击「待办」弹出终止并退回与残留 worktree 删除两步真实弹窗，确认后删除 worktree 并回调跳转", async () => {
    const user = userEvent.setup();
    const onSelectSession = vi.fn();
    const onLinkedIssueReturnedToBacklog = vi.fn();
    const runningLinked = makeAgentSession({
      sessionId: 101,
      projectId: 10,
      issueId: 88,
      issueNumber: 88,
      issueTitle: "Running Issue",
      issueStatus: "running",
      status: "running",
    });
    getWorktreeStatusMock.mockResolvedValueOnce({
      exists: true,
      canDelete: true,
      workspacePath: "/tmp/wt-88",
      workspaceBranch: "issue-88",
    });

    render(
      <PaneHarness
        initialSessions={[runningLinked]}
        initialSelectedSessionId={101}
        refreshSessions={vi.fn().mockResolvedValue([])}
        onSelectSession={onSelectSession}
        onLinkedIssueReturnedToBacklog={onLinkedIssueReturnedToBacklog}
      />,
    );

    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(screen.getByRole("menuitem", { name: "待办" }));

    const firstDialog = await screen.findByRole("dialog");
    expect(
      within(firstDialog).getByText(
        "当前 issue 正在执行，是否终止并退回至待办？",
      ),
    ).toBeInTheDocument();
    await user.click(within(firstDialog).getByRole("button", { name: "确认" }));

    const secondDialog = await screen.findByRole("dialog", {
      name: "存在同名 worktree",
    });
    expect(
      within(secondDialog).getByText(
        "存在上次运行残留的同名 worktree，是否在退回待办前删除？",
      ),
    ).toBeInTheDocument();
    await user.click(
      within(secondDialog).getByRole("button", { name: "删除 worktree" }),
    );

    await waitFor(() => {
      expect(returnIssueToBacklogMock).toHaveBeenCalledWith({
        projectId: 10,
        issueId: 88,
      });
    });
    expect(deleteIssueWorktreeMock).toHaveBeenCalledWith({
      projectId: 10,
      issueId: 88,
    });
    expect(onSelectSession).toHaveBeenCalledWith(null);
    expect(onLinkedIssueReturnedToBacklog).toHaveBeenCalledWith(10, 88, null);
  });

  it("review 点击「待办」确认退回并在 worktree 弹窗选保留时不删除 worktree", async () => {
    const user = userEvent.setup();
    const onSelectSession = vi.fn();
    const onLinkedIssueReturnedToBacklog = vi.fn();
    const reviewLinked = makeAgentSession({
      sessionId: 102,
      projectId: 10,
      issueId: 89,
      issueNumber: 89,
      issueTitle: "Review Issue",
      issueStatus: "review",
      status: "stopped",
    });
    getWorktreeStatusMock.mockResolvedValueOnce({
      exists: true,
      canDelete: true,
      workspacePath: "/tmp/wt-89",
      workspaceBranch: "issue-89",
    });
    returnIssueToBacklogMock.mockResolvedValueOnce({
      id: 89,
      status: "backlog",
      updatedAt: 3_000,
    });

    render(
      <PaneHarness
        initialSessions={[reviewLinked]}
        initialSelectedSessionId={102}
        refreshSessions={vi.fn().mockResolvedValue([])}
        onSelectSession={onSelectSession}
        onLinkedIssueReturnedToBacklog={onLinkedIssueReturnedToBacklog}
      />,
    );

    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(screen.getByRole("menuitem", { name: "待办" }));

    const firstDialog = await screen.findByRole("dialog");
    expect(
      within(firstDialog).getByText("确定要退回至待办阶段吗？"),
    ).toBeInTheDocument();
    await user.click(within(firstDialog).getByRole("button", { name: "确认" }));

    const secondDialog = await screen.findByRole("dialog", {
      name: "存在同名 worktree",
    });
    await user.click(
      within(secondDialog).getByRole("button", { name: "保留" }),
    );

    await waitFor(() => {
      expect(returnIssueToBacklogMock).toHaveBeenCalledWith({
        projectId: 10,
        issueId: 89,
      });
    });
    expect(deleteIssueWorktreeMock).not.toHaveBeenCalled();
    expect(onSelectSession).toHaveBeenCalledWith(null);
    expect(onLinkedIssueReturnedToBacklog).toHaveBeenCalledWith(10, 89, null);
  });
});
