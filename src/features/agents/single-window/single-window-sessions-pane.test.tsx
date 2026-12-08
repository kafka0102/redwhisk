import { useEffect, useState, type ReactNode } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import { isTauriDragRegionTarget } from "../../../test/tauri-drag-region";
import {
  deleteAgentSession,
  injectAgentSessionPrompt,
  listAgentSessions,
  setAgentSessionAttention,
  switchAgentSessionDisplayMode,
  updateAgentSessionTitle,
  type AgentSessionListItem,
} from "../agent-session-commands";
import { deleteIssue } from "../../../shared/issues/issue-delete-command";
import {
  completeStandaloneAgentSession,
  detectStandaloneAgentCommitCompletion,
} from "../standalone-session-complete-commands";
import { clearSessionWorkspaceCacheForTest } from "../session-workspace/use-session-workspace-cache";
import { clearSessionToolTabsCacheForTest } from "../use-session-tool-tabs";
import { SingleWindowSessionsPane } from "./single-window-sessions-pane";

const workspacePaneSpies = vi.hoisted(() => ({
  mountedSessionIds: new Set<number>(),
  unmountedSessionIds: [] as number[],
  openFileCalls: [] as Array<{ sessionId: number; filePath: string }>,
}));

const terminalCommandMocks = vi.hoisted(() => ({
  createTemporaryProjectTerminal: vi.fn(),
  closeProjectTerminal: vi.fn(),
}));

const workspaceCommandMocks = vi.hoisted(() => ({
  getProjectWorktreeChanges: vi.fn(),
  getProjectWorktreeCommitHistory: vi.fn(),
  getProjectWorktreeFileTree: vi.fn(),
  readProjectWorktreeDiff: vi.fn(),
  readProjectWorktreeFile: vi.fn(),
}));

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

vi.mock("../standalone-session-complete-commands", () => ({
  completeStandaloneAgentSession: vi.fn(),
  detectStandaloneAgentCommitCompletion: vi.fn(),
}));

vi.mock("../session-pane/session-workspace-pane", () => ({
  SessionWorkspacePane: ({
    isCurrent,
    singleRowTopbar,
    topbarRightActions,
    projectId,
    workspace,
    onCreateTerminalTab,
    onOpenFilePath,
    onOpenSubagentTab,
    onSessionSubagentsChange,
    onAcknowledgeSessionAttention,
  }: {
    isCurrent: boolean;
    singleRowTopbar?: boolean;
    topbarRightActions?: ReactNode;
    projectId: number;
    workspace: {
      sessionId: number;
      issueId?: number | null;
      agentType?: AgentSessionListItem["agentType"];
      displayMode?: "json" | "tui";
      issueStatus?: NonNullable<AgentSessionListItem["issueStatus"]> | null;
      sessionStatus?: AgentSessionListItem["status"];
      activeWorkspaceTab?: string;
      changeTab?: {
        mode: "file" | "multi";
        filePath?: string;
        commitHash?: string | null;
      } | null;
      openSubagentIds?: string[];
    };
    onCreateTerminalTab: (sessionId: number) => void;
    onOpenFilePath: (sessionId: number, filePath: string) => void;
    onOpenSubagentTab?: (sessionId: number, subagentId: string) => void;
    onSessionSubagentsChange?: (
      sessionId: number,
      subagents: Array<{
        subagentId: string;
        title: string;
        status: "running";
        isRunning: boolean;
        latestSummary: string | null;
        lastActivityOrder: number;
        endedOrder: number | null;
        startedAtMs: number | null;
        endedAtMs: number | null;
        ordinal: number;
      }>,
    ) => void;
    onAcknowledgeSessionAttention: (sessionId: number) => void;
  }) => {
    workspacePaneSpies.mountedSessionIds.add(workspace.sessionId);
    return (
      <div
        data-testid={`mock-workspace-pane-${workspace.sessionId}`}
        data-project-id={String(projectId)}
        data-issue-id={
          workspace.issueId === undefined
            ? "undefined"
            : String(workspace.issueId)
        }
        data-current={String(isCurrent)}
        data-single-row-topbar={String(Boolean(singleRowTopbar))}
        data-active-workspace-tab={workspace.activeWorkspaceTab ?? "session"}
        data-change-file-path={
          workspace.changeTab?.mode === "file"
            ? workspace.changeTab.filePath
            : ""
        }
        data-open-subagent-ids={(workspace.openSubagentIds ?? []).join(",")}
        hidden={!isCurrent}
        onMouseDown={() => onAcknowledgeSessionAttention(workspace.sessionId)}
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
        <span>{`workspace:${projectId}:${workspace.sessionId}`}</span>
        <button
          type="button"
          onClick={() => onCreateTerminalTab(workspace.sessionId)}
        >
          {`new-terminal-${workspace.sessionId}`}
        </button>
        <button
          type="button"
          onClick={() => onOpenFilePath(workspace.sessionId, "README.md")}
        >
          {`open-file-${workspace.sessionId}`}
        </button>
        <button
          type="button"
          onClick={() =>
            onSessionSubagentsChange?.(workspace.sessionId, [
              {
                subagentId: "sub-1",
                title: "Explorer",
                status: "running",
                isRunning: true,
                latestSummary: null,
                lastActivityOrder: 1,
                endedOrder: null,
                startedAtMs: 1_000,
                endedAtMs: null,
                ordinal: 1,
              },
            ])
          }
        >
          {`emit-subagents-${workspace.sessionId}`}
        </button>
        <button
          type="button"
          onClick={() => onOpenSubagentTab?.(workspace.sessionId, "sub-1")}
        >
          {`open-subagent-${workspace.sessionId}`}
        </button>
      </div>
    );
  },
}));

vi.mock("../session-side-panel/session-side-panel", () => ({
  SessionSidePanel: ({
    activeTab,
    activeSubagentId,
    dragRegion,
    expandedCommitHashes,
    fileTreeOpenFolders,
    projectId,
    session,
    subagents = [],
    onActiveTabChange,
    onFileTreeOpenFoldersChange,
    onOpenChangedFile,
    onOpenIssue,
    onOpenSubagentTab,
    onToggleCommit,
  }: {
    activeTab: "issue" | "changes" | "files" | "subagent";
    activeSubagentId?: string | null;
    dragRegion?: boolean;
    expandedCommitHashes?: ReadonlySet<string>;
    fileTreeOpenFolders?: Record<string, boolean>;
    projectId: number;
    session: AgentSessionListItem | null;
    subagents?: Array<{ subagentId: string }>;
    onActiveTabChange: (
      tab: "issue" | "changes" | "files" | "subagent",
    ) => void;
    onFileTreeOpenFoldersChange?: (
      openFolders: Record<string, boolean>,
    ) => void;
    onOpenChangedFile?: (file: {
      fileName: string;
      filePath: string;
      oldPath: string | null;
      kind: "modified";
      status: string;
      additions: number;
      deletions: number;
      isBinary: boolean;
      contentHash: string;
      metadataSignature: string;
    }) => void;
    onOpenIssue: (issueId: number) => void;
    onOpenSubagentTab?: (subagentId: string) => void;
    onToggleCommit?: (hash: string) => void;
  }) => (
    <aside
      data-testid="mock-session-side-panel"
      data-active-tab={activeTab}
      data-active-subagent-id={activeSubagentId ?? ""}
      data-drag-region={String(Boolean(dragRegion))}
      data-expanded-commit-hashes={[...(expandedCommitHashes ?? [])].join(",")}
      data-file-tree-open-folders={JSON.stringify(fileTreeOpenFolders ?? {})}
      data-has-on-toggle-commit={String(typeof onToggleCommit === "function")}
      data-has-on-file-tree-open-folders-change={String(
        typeof onFileTreeOpenFoldersChange === "function",
      )}
      data-project-id={String(projectId)}
      data-session-id={String(session?.sessionId ?? "")}
      data-subagents-count={String(subagents.length)}
    >
      <span>{`side-panel:${projectId}:${session?.sessionId ?? "none"}`}</span>
      <button type="button" onClick={() => onActiveTabChange("changes")}>
        side-panel-tab-changes
      </button>
      <button type="button" onClick={() => onActiveTabChange("subagent")}>
        side-panel-tab-subagent
      </button>
      <button type="button" onClick={() => onOpenSubagentTab?.("sub-1")}>
        side-panel-open-subagent
      </button>
      <button
        type="button"
        onClick={() =>
          onOpenChangedFile?.({
            fileName: "app.ts",
            filePath: "src/app.ts",
            oldPath: null,
            kind: "modified",
            status: "M",
            additions: 1,
            deletions: 0,
            isBinary: false,
            contentHash: "hash-1",
            metadataSignature: "sig-1",
          })
        }
      >
        side-panel-open-changed-file
      </button>
      <button type="button" onClick={() => onToggleCommit?.("commit-123")}>
        side-panel-toggle-commit
      </button>
      <button
        type="button"
        onClick={() => onFileTreeOpenFoldersChange?.({ src: true })}
      >
        side-panel-open-tree-folder
      </button>
      {session?.issueId != null ? (
        <button type="button" onClick={() => onOpenIssue(session.issueId!)}>
          open-linked-issue
        </button>
      ) : null}
    </aside>
  ),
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
      ...workspaceCommandMocks,
    };
  },
);

vi.mock(
  "../../terminals/project-terminal-commands",
  () => terminalCommandMocks,
);

const deleteSessionMock = vi.mocked(deleteAgentSession);
const deleteIssueMock = vi.mocked(deleteIssue);
const completeStandaloneMock = vi.mocked(completeStandaloneAgentSession);
const detectStandaloneCommitMock = vi.mocked(
  detectStandaloneAgentCommitCompletion,
);
const injectPromptMock = vi.mocked(injectAgentSessionPrompt);
const listSessionsMock = vi.mocked(listAgentSessions);
const setAttentionMock = vi.mocked(setAgentSessionAttention);
const switchDisplayModeMock = vi.mocked(switchAgentSessionDisplayMode);
const updateTitleMock = vi.mocked(updateAgentSessionTitle);

function ControlledPaneHarness({
  initialSessions,
  initialSelectedSessionId,
  refreshSessions,
  isActivityVisible,
  onSelectSession,
  onOpenIssue,
  onLinkedIssueDeleted,
  renderCompletionPrompts,
  onHarnessReady,
}: {
  initialSessions: AgentSessionListItem[];
  initialSelectedSessionId: number | null;
  refreshSessions: () => Promise<AgentSessionListItem[]>;
  isActivityVisible?: boolean;
  onSelectSession?: (sessionId: number | null) => void;
  onOpenIssue?: (req: { issueId: number; projectId: number }) => void;
  onLinkedIssueDeleted?: (projectId: number, issueId: number) => void;
  renderCompletionPrompts?: React.ComponentProps<
    typeof SingleWindowSessionsPane
  >["renderCompletionPrompts"];
  onHarnessReady?: (controls: {
    setSessions: (nextSessions: AgentSessionListItem[]) => void;
  }) => void;
}) {
  const [sessions, setSessions] =
    useState<AgentSessionListItem[]>(initialSessions);
  const [selectedId, setSelectedId] = useState<number | null>(
    initialSelectedSessionId,
  );
  const selectedSession =
    sessions.find((session) => session.sessionId === selectedId) ?? null;

  useEffect(() => {
    onHarnessReady?.({
      setSessions,
    });
  }, [onHarnessReady]);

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
          {...(isActivityVisible !== undefined ? { isActivityVisible } : {})}
          refreshSessions={refreshSessions}
          onSelectSession={(nextId) => {
            setSelectedId(nextId);
            onSelectSession?.(nextId);
          }}
          onOpenIssue={onOpenIssue}
          {...(onLinkedIssueDeleted ? { onLinkedIssueDeleted } : {})}
          {...(renderCompletionPrompts ? { renderCompletionPrompts } : {})}
        />
      </div>
    </I18nProvider>
  );
}

describe("SingleWindowSessionsPane", () => {
  beforeEach(() => {
    clearSessionWorkspaceCacheForTest();
    clearSessionToolTabsCacheForTest();
    workspacePaneSpies.mountedSessionIds.clear();
    workspacePaneSpies.unmountedSessionIds.length = 0;

    deleteSessionMock.mockReset();
    deleteIssueMock.mockReset();
    completeStandaloneMock.mockReset();
    detectStandaloneCommitMock.mockReset();
    injectPromptMock.mockReset();
    listSessionsMock.mockReset();
    setAttentionMock.mockReset();
    switchDisplayModeMock.mockReset();
    updateTitleMock.mockReset();
    terminalCommandMocks.createTemporaryProjectTerminal.mockReset();
    terminalCommandMocks.closeProjectTerminal.mockReset();
    workspaceCommandMocks.getProjectWorktreeChanges.mockReset();
    workspaceCommandMocks.getProjectWorktreeCommitHistory.mockReset();
    workspaceCommandMocks.getProjectWorktreeFileTree.mockReset();
    workspaceCommandMocks.readProjectWorktreeDiff.mockReset();
    workspaceCommandMocks.readProjectWorktreeFile.mockReset();

    deleteSessionMock.mockResolvedValue({ sessionId: 101 });
    setAttentionMock.mockResolvedValue({ sessionId: 101, attention: "none" });
    switchDisplayModeMock.mockResolvedValue({
      sessionId: 101,
      displayMode: "tui",
      providerSessionId: "provider-101",
    });
    updateTitleMock.mockResolvedValue({
      sessionId: 101,
      title: "新的独立会话标题",
    });
    terminalCommandMocks.createTemporaryProjectTerminal.mockResolvedValue({
      sessionId: 9001,
      name: "Terminal 1",
      workingDir: "/tmp/repo",
      launchCommand: "/bin/zsh",
    });
    workspaceCommandMocks.getProjectWorktreeChanges.mockResolvedValue({
      signature: "changes-empty",
      files: [],
    });
    workspaceCommandMocks.getProjectWorktreeCommitHistory.mockResolvedValue({
      signature: "commits-empty",
      commits: [],
      isWorktree: false,
      hasMore: false,
    });
    workspaceCommandMocks.readProjectWorktreeFile.mockResolvedValue({
      content: "# Hello",
      isBinary: false,
      isTooLarge: false,
      exists: true,
    });
  });

  it("跨项目切换保留项目 1 的 running session 在 LRU 池中，且各自按 session.projectId 渲染并路由命令", async () => {
    const user = userEvent.setup();
    const sessionA = makeAgentSession({
      sessionId: 101,
      projectId: 10,
      projectName: "Alpha",
      issueId: null,
      issueStatus: null,
      status: "running",
      title: "Alpha Task",
    });
    const sessionB = makeAgentSession({
      sessionId: 202,
      projectId: 20,
      projectName: "Beta",
      issueId: null,
      issueStatus: null,
      status: "closed",
      title: "Beta Task",
    });
    const refreshSessions = vi.fn().mockResolvedValue([sessionA, sessionB]);

    render(
      <ControlledPaneHarness
        initialSessions={[sessionA, sessionB]}
        initialSelectedSessionId={101}
        refreshSessions={refreshSessions}
      />,
    );

    const paneA = screen.getByTestId("mock-workspace-pane-101");
    expect(paneA).toHaveAttribute("data-project-id", "10");
    expect(paneA).toHaveAttribute("data-current", "true");
    expect(paneA).toBeVisible();

    // 在项目 10 的会话里创建终端和打开文件
    await user.click(screen.getByRole("button", { name: "new-terminal-101" }));
    await user.click(screen.getByRole("button", { name: "open-file-101" }));
    await waitFor(() => {
      expect(
        terminalCommandMocks.createTemporaryProjectTerminal,
      ).toHaveBeenCalledWith({
        projectId: 10,
        agentSessionId: 101,
      });
    });
    expect(workspaceCommandMocks.readProjectWorktreeFile).toHaveBeenCalledWith({
      projectId: 10,
      sessionId: 101,
      filePath: "README.md",
    });

    // 切到项目 20 的会话
    await user.click(screen.getByRole("button", { name: "switch-to-202" }));

    const paneB = screen.getByTestId("mock-workspace-pane-202");
    expect(paneB).toHaveAttribute("data-project-id", "20");
    expect(paneB).toHaveAttribute("data-current", "true");
    expect(paneB).toBeVisible();

    // 项目 10 的 running session 保留在 DOM 缓存池中且保持 projectId=10
    const retainedPaneA = screen.getByTestId("mock-workspace-pane-101");
    expect(retainedPaneA).toBeInTheDocument();
    expect(retainedPaneA).toHaveAttribute("data-project-id", "10");
    expect(retainedPaneA).toHaveAttribute("data-current", "false");
    expect(retainedPaneA).not.toBeVisible();

    // 在项目 20 的会话里触发终端和文件命令应带 projectId=20
    await user.click(screen.getByRole("button", { name: "new-terminal-202" }));
    await user.click(screen.getByRole("button", { name: "open-file-202" }));
    await waitFor(() => {
      expect(
        terminalCommandMocks.createTemporaryProjectTerminal,
      ).toHaveBeenCalledWith({
        projectId: 20,
        agentSessionId: 202,
      });
    });
    expect(workspaceCommandMocks.readProjectWorktreeFile).toHaveBeenCalledWith({
      projectId: 20,
      sessionId: 202,
      filePath: "README.md",
    });
  });

  it("独立会话顶栏 ⋯ 弹窗改名携带 session.projectId 并通知刷新", async () => {
    const user = userEvent.setup();
    const standalone = makeAgentSession({
      sessionId: 101,
      projectId: 33,
      projectName: "Gamma",
      issueId: null,
      issueStatus: null,
      status: "running",
      title: "旧标题",
    });
    const refreshSessions = vi.fn().mockResolvedValue([
      {
        ...standalone,
        title: "新的独立会话标题",
      },
    ]);

    render(
      <ControlledPaneHarness
        initialSessions={[standalone]}
        initialSelectedSessionId={101}
        refreshSessions={refreshSessions}
      />,
    );

    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(screen.getByRole("menuitem", { name: "修改会话名称" }));
    const titleInput = await screen.findByRole("textbox", { name: "会话标题" });
    await user.clear(titleInput);
    await user.type(titleInput, "新的独立会话标题");
    await user.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(updateTitleMock).toHaveBeenCalledWith({
        projectId: 33,
        sessionId: 101,
        title: "新的独立会话标题",
      });
    });
    expect(refreshSessions).toHaveBeenCalledTimes(1);
  });

  it("独立会话删除弹出确认框默认勾选清理托管 Worktree，确认后按 session.projectId 调用 deleteAgentSession", async () => {
    const user = userEvent.setup();
    const onSelectSession = vi.fn();
    const standalone = makeAgentSession({
      sessionId: 101,
      projectId: 44,
      projectName: "Delta",
      issueId: null,
      issueStatus: null,
      status: "closed",
      workspaceMode: "worktree",
      worktreeOwner: "redwhisk",
      title: "待删除会话",
    });
    const refreshSessions = vi.fn().mockResolvedValue([]);

    render(
      <ControlledPaneHarness
        initialSessions={[standalone]}
        initialSelectedSessionId={101}
        refreshSessions={refreshSessions}
        onSelectSession={onSelectSession}
      />,
    );

    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(screen.getByRole("menuitem", { name: "删除" }));

    const checkbox = await screen.findByRole("checkbox");
    expect(checkbox).toBeChecked();

    await user.click(screen.getByRole("button", { name: "确认" }));

    await waitFor(() => {
      expect(deleteSessionMock).toHaveBeenCalledWith({
        projectId: 44,
        sessionId: 101,
        deleteWorktree: true,
      });
    });
    expect(refreshSessions).toHaveBeenCalledTimes(1);
    expect(onSelectSession).toHaveBeenCalledWith(null);
  });

  it("独立会话删除被拒绝（如 running 保护）时展示错误弹窗并刷新列表", async () => {
    const user = userEvent.setup();
    const standalone = makeAgentSession({
      sessionId: 101,
      projectId: 44,
      projectName: "Delta",
      issueId: null,
      issueStatus: null,
      status: "running",
      title: "运行中会话",
    });
    const refreshSessions = vi.fn().mockResolvedValue([standalone]);
    deleteSessionMock.mockRejectedValueOnce(new Error("运行中会话禁止删除"));

    render(
      <ControlledPaneHarness
        initialSessions={[standalone]}
        initialSelectedSessionId={101}
        refreshSessions={refreshSessions}
      />,
    );

    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(screen.getByRole("menuitem", { name: "删除" }));
    await user.click(await screen.findByRole("button", { name: "确认" }));

    expect(await screen.findByText("运行中会话禁止删除")).toBeInTheDocument();
    expect(refreshSessions).toHaveBeenCalledTimes(1);
  });

  it("右侧抽屉展开/收起正常并透传当前 session.projectId 与 onOpenIssue", async () => {
    const user = userEvent.setup();
    const onOpenIssue = vi.fn();
    const sessionA = makeAgentSession({
      sessionId: 101,
      projectId: 10,
      issueId: 88,
      issueNumber: 88,
      issueTitle: "Alpha Issue",
      issueStatus: "running",
      status: "running",
    });
    const sessionB = makeAgentSession({
      sessionId: 202,
      projectId: 20,
      issueId: 99,
      issueNumber: 99,
      issueTitle: "Beta Issue",
      issueStatus: "review",
      status: "running",
    });
    const refreshSessions = vi.fn().mockResolvedValue([sessionA, sessionB]);

    render(
      <ControlledPaneHarness
        initialSessions={[sessionA, sessionB]}
        initialSelectedSessionId={101}
        refreshSessions={refreshSessions}
        onOpenIssue={onOpenIssue}
      />,
    );

    expect(
      screen.queryByTestId("mock-session-side-panel"),
    ).not.toBeInTheDocument();

    const toggleButton = screen.getByRole("button", { name: "打开会话侧边栏" });
    await user.click(toggleButton);

    const sidePanel = screen.getByTestId("mock-session-side-panel");
    expect(sidePanel).toHaveAttribute("data-project-id", "10");
    expect(sidePanel).toHaveAttribute("data-session-id", "101");

    await user.click(screen.getByRole("button", { name: "open-linked-issue" }));
    expect(onOpenIssue).toHaveBeenCalledWith(
      expect.objectContaining({
        issueId: 88,
        projectId: 10,
        sessionId: 101,
      }),
    );

    // 切到项目 20 后侧栏同步切换 projectId
    await user.click(screen.getByRole("button", { name: "switch-to-202" }));
    expect(screen.getByTestId("mock-session-side-panel")).toHaveAttribute(
      "data-project-id",
      "20",
    );

    // 再次点击收起
    await user.click(screen.getByRole("button", { name: "打开会话侧边栏" }));
    expect(
      screen.queryByTestId("mock-session-side-panel"),
    ).not.toBeInTheDocument();
  });

  it("确认 attention 时按 session.projectId 提交并经 refreshSessions 刷新全量列表", async () => {
    const user = userEvent.setup();
    const sessionA = makeAgentSession({
      sessionId: 101,
      projectId: 77,
      issueId: null,
      issueStatus: null,
      status: "running",
      attention: "requested",
      title: "需要确认",
    });
    const refreshSessions = vi.fn().mockResolvedValue([
      {
        ...sessionA,
        attention: "none" as const,
      },
    ]);

    render(
      <ControlledPaneHarness
        initialSessions={[sessionA]}
        initialSelectedSessionId={101}
        refreshSessions={refreshSessions}
      />,
    );

    await user.pointer({
      keys: "[MouseLeft>]",
      target: screen.getByTestId("mock-workspace-pane-101"),
    });

    await waitFor(() => {
      expect(setAttentionMock).toHaveBeenCalledWith({
        projectId: 77,
        sessionId: 101,
        attention: "none",
      });
    });
    expect(refreshSessions).toHaveBeenCalledTimes(1);
    expect(listSessionsMock).not.toHaveBeenCalled();
  });

  it("无选中会话时渲染清晰空态且不崩溃", () => {
    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={[]}
          setAllSessions={vi.fn()}
          selectedSession={null}
          refreshSessions={vi.fn().mockResolvedValue([])}
        />
      </I18nProvider>,
    );

    expect(
      screen.getByText("选择左侧会话，或新建一条会话开始工作。"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "打开会话侧边栏" }),
    ).not.toBeInTheDocument();
  });

  it("跨项目切换超过 5 条缓存上限时，最早的 running 会话免疫淘汰且非 running 旧会话被卸载", async () => {
    const user = userEvent.setup();
    const sessions: AgentSessionListItem[] = [
      makeAgentSession({
        sessionId: 101,
        projectId: 10,
        projectName: "P10",
        status: "running",
        issueId: null,
        issueStatus: null,
        title: "Running #1",
      }),
      makeAgentSession({
        sessionId: 102,
        projectId: 20,
        projectName: "P20",
        status: "closed",
        issueId: null,
        issueStatus: null,
        title: "Closed #2",
      }),
      makeAgentSession({
        sessionId: 103,
        projectId: 30,
        projectName: "P30",
        status: "closed",
        issueId: null,
        issueStatus: null,
        title: "Closed #3",
      }),
      makeAgentSession({
        sessionId: 104,
        projectId: 40,
        projectName: "P40",
        status: "closed",
        issueId: null,
        issueStatus: null,
        title: "Closed #4",
      }),
      makeAgentSession({
        sessionId: 105,
        projectId: 50,
        projectName: "P50",
        status: "closed",
        issueId: null,
        issueStatus: null,
        title: "Closed #5",
      }),
      makeAgentSession({
        sessionId: 106,
        projectId: 60,
        projectName: "P60",
        status: "closed",
        issueId: null,
        issueStatus: null,
        title: "Closed #6",
      }),
      makeAgentSession({
        sessionId: 107,
        projectId: 70,
        projectName: "P70",
        status: "closed",
        issueId: null,
        issueStatus: null,
        title: "Closed #7",
      }),
    ];

    render(
      <ControlledPaneHarness
        initialSessions={sessions}
        initialSelectedSessionId={101}
        refreshSessions={vi.fn().mockResolvedValue(sessions)}
      />,
    );

    for (const nextId of [102, 103, 104, 105, 106, 107]) {
      await user.click(
        screen.getByRole("button", { name: `switch-to-${nextId}` }),
      );
    }

    // 第 1 条 running 会话免疫 LRU 淘汰，仍保留在 DOM 缓存池中
    const retainedRunning = screen.getByTestId("mock-workspace-pane-101");
    expect(retainedRunning).toBeInTheDocument();
    expect(retainedRunning).toHaveAttribute("data-project-id", "10");
    expect(retainedRunning).toHaveAttribute("data-current", "false");

    // 最旧的两条非 running 会话（102、103）超出 5 上限已被淘汰
    expect(
      screen.queryByTestId("mock-workspace-pane-102"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("mock-workspace-pane-103"),
    ).not.toBeInTheDocument();

    // 最近访问的 104~107 保留在池中，且 107 为当前激活会话
    expect(screen.getByTestId("mock-workspace-pane-104")).toBeInTheDocument();
    expect(screen.getByTestId("mock-workspace-pane-105")).toBeInTheDocument();
    expect(screen.getByTestId("mock-workspace-pane-106")).toBeInTheDocument();
    expect(screen.getByTestId("mock-workspace-pane-107")).toHaveAttribute(
      "data-current",
      "true",
    );
  });

  it("已访问 5 条 running 会话后切到 review 状态的 stopped 会话，当前会话面板保持挂载可见且不空白", async () => {
    const user = userEvent.setup();
    const sessions: AgentSessionListItem[] = [
      makeAgentSession({
        sessionId: 201,
        projectId: 10,
        projectName: "P10",
        status: "running",
        issueStatus: "running",
        title: "Running #1",
      }),
      makeAgentSession({
        sessionId: 202,
        projectId: 20,
        projectName: "P20",
        status: "running",
        issueStatus: "running",
        title: "Running #2",
      }),
      makeAgentSession({
        sessionId: 203,
        projectId: 30,
        projectName: "P30",
        status: "running",
        issueStatus: "running",
        title: "Running #3",
      }),
      makeAgentSession({
        sessionId: 204,
        projectId: 40,
        projectName: "P40",
        status: "running",
        issueStatus: "running",
        title: "Running #4",
      }),
      makeAgentSession({
        sessionId: 205,
        projectId: 50,
        projectName: "P50",
        status: "running",
        issueStatus: "running",
        title: "Running #5",
      }),
      makeAgentSession({
        sessionId: 206,
        projectId: 29,
        projectName: "rumengling",
        status: "stopped",
        issueStatus: "review",
        title: "Review Stopped #6",
      }),
      makeAgentSession({
        sessionId: 207,
        projectId: 60,
        projectName: "P60",
        status: "closed",
        issueStatus: "completed",
        title: "Completed Closed #7",
      }),
    ];

    render(
      <ControlledPaneHarness
        initialSessions={sessions}
        initialSelectedSessionId={201}
        refreshSessions={vi.fn().mockResolvedValue(sessions)}
      />,
    );

    for (const nextId of [202, 203, 204, 205]) {
      await user.click(
        screen.getByRole("button", { name: `switch-to-${nextId}` }),
      );
    }

    await user.click(screen.getByRole("button", { name: "switch-to-206" }));

    expect(screen.getByTestId("mock-workspace-pane-206")).toBeInTheDocument();
    expect(screen.getByTestId("mock-workspace-pane-206")).toHaveAttribute(
      "data-current",
      "true",
    );
    for (const runningId of [201, 202, 203, 204, 205]) {
      expect(
        screen.getByTestId(`mock-workspace-pane-${runningId}`),
      ).toBeInTheDocument();
      expect(
        screen.getByTestId(`mock-workspace-pane-${runningId}`),
      ).toHaveAttribute("data-current", "false");
    }

    // 切到下一条非 running 会话 207：前一条非 running 会话 206 被淘汰，207 正常挂载可见。
    await user.click(screen.getByRole("button", { name: "switch-to-207" }));
    expect(
      screen.queryByTestId("mock-workspace-pane-206"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("mock-workspace-pane-207")).toBeInTheDocument();
    expect(screen.getByTestId("mock-workspace-pane-207")).toHaveAttribute(
      "data-current",
      "true",
    );
    for (const runningId of [201, 202, 203, 204, 205]) {
      expect(
        screen.getByTestId(`mock-workspace-pane-${runningId}`),
      ).toBeInTheDocument();
    }
  });

  it("isActivityVisible 默认 true 激活工作区与侧栏轮询，传入 false 时失活且停止拉取侧栏变更", async () => {
    const user = userEvent.setup();
    const sessionA = makeAgentSession({
      sessionId: 101,
      projectId: 10,
      issueId: null,
      issueStatus: null,
      status: "running",
      title: "Alpha",
    });
    const refreshSessions = vi.fn().mockResolvedValue([sessionA]);

    const { rerender } = render(
      <ControlledPaneHarness
        initialSessions={[sessionA]}
        initialSelectedSessionId={101}
        isActivityVisible={false}
        refreshSessions={refreshSessions}
      />,
    );

    const pane = screen.getByTestId("mock-workspace-pane-101");
    expect(pane).toHaveAttribute("data-current", "false");
    expect(pane).toHaveAttribute("hidden");

    // 即使打开侧栏并切到 changes tab，isActivityVisible=false 下也不应触发变更拉取
    await user.click(
      screen.getByRole("button", { name: "打开会话侧边栏", hidden: true }),
    );
    await user.click(
      screen.getByRole("button", { name: "side-panel-tab-changes" }),
    );
    expect(
      workspaceCommandMocks.getProjectWorktreeChanges,
    ).not.toHaveBeenCalled();

    // 省略 isActivityVisible（默认 true）后，工作区恢复激活并立即拉取侧栏变更
    rerender(
      <ControlledPaneHarness
        initialSessions={[sessionA]}
        initialSelectedSessionId={101}
        refreshSessions={refreshSessions}
      />,
    );

    expect(pane).toHaveAttribute("data-current", "true");
    expect(pane).not.toHaveAttribute("hidden");
    await waitFor(() => {
      expect(
        workspaceCommandMocks.getProjectWorktreeChanges,
      ).toHaveBeenCalledWith({
        projectId: 10,
        sessionId: 101,
      });
    });
  });

  it("无选中会话且传入自定义 emptyStateMessage 时渲染自定义空态文案", () => {
    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={[]}
          setAllSessions={vi.fn()}
          selectedSession={null}
          refreshSessions={vi.fn().mockResolvedValue([])}
          emptyStateMessage="自定义空态提示文案"
        />
      </I18nProvider>,
    );

    expect(screen.getByText("自定义空态提示文案")).toBeInTheDocument();
    expect(
      screen.queryByText("选择左侧会话，或新建一条会话开始工作。"),
    ).not.toBeInTheDocument();
  });

  it("同步 Subagent 列表、打开中区 Subagent Tab，并在切到无 Subagent 会话时将 sidePanelTab 从 subagent 回退到 issue", async () => {
    const user = userEvent.setup();
    const sessionA = makeAgentSession({
      sessionId: 101,
      projectId: 10,
      status: "running",
      title: "Alpha",
    });
    const sessionB = makeAgentSession({
      sessionId: 202,
      projectId: 10,
      status: "running",
      title: "Beta",
    });
    const refreshSessions = vi.fn().mockResolvedValue([sessionA, sessionB]);

    render(
      <ControlledPaneHarness
        initialSessions={[sessionA, sessionB]}
        initialSelectedSessionId={101}
        refreshSessions={refreshSessions}
      />,
    );

    await user.click(screen.getByRole("button", { name: "打开会话侧边栏" }));
    await user.click(
      screen.getByRole("button", { name: "emit-subagents-101" }),
    );

    const sidePanel = screen.getByTestId("mock-session-side-panel");
    expect(sidePanel).toHaveAttribute("data-subagents-count", "1");

    await user.click(
      screen.getByRole("button", { name: "side-panel-tab-subagent" }),
    );
    expect(sidePanel).toHaveAttribute("data-active-tab", "subagent");

    await user.click(
      screen.getByRole("button", { name: "side-panel-open-subagent" }),
    );

    const paneA = screen.getByTestId("mock-workspace-pane-101");
    expect(paneA).toHaveAttribute(
      "data-active-workspace-tab",
      "subagent:sub-1",
    );
    expect(paneA).toHaveAttribute("data-open-subagent-ids", "sub-1");
    expect(sidePanel).toHaveAttribute("data-active-subagent-id", "sub-1");

    // 切换到无 Subagent 的会话 B 时，activeSubagentId 清空，若侧栏置为 subagent 应自动回退到 issue
    await user.click(screen.getByRole("button", { name: "switch-to-202" }));
    const updatedSidePanel = screen.getByTestId("mock-session-side-panel");
    expect(updatedSidePanel).toHaveAttribute("data-session-id", "202");
    expect(updatedSidePanel).toHaveAttribute("data-subagents-count", "0");
    expect(updatedSidePanel).toHaveAttribute("data-active-subagent-id", "");

    await user.click(
      screen.getByRole("button", { name: "side-panel-tab-subagent" }),
    );
    expect(updatedSidePanel).toHaveAttribute("data-active-tab", "issue");
  });

  it("单行融合顶栏移除 .agents-session-toolbar 标题行，并在运行中点击 ArrowLeftRight 弹出确认框", async () => {
    const user = userEvent.setup();
    const runningSession = makeAgentSession({
      sessionId: 101,
      projectId: 10,
      agentType: "codex",
      displayMode: "json",
      issueId: null,
      issueStatus: null,
      status: "running",
      title: "Alpha",
    });

    const { container } = render(
      <ControlledPaneHarness
        initialSessions={[runningSession]}
        initialSelectedSessionId={101}
        refreshSessions={vi.fn().mockResolvedValue([runningSession])}
      />,
    );

    expect(container.querySelector(".agents-session-toolbar")).toBeNull();
    expect(
      container.querySelector(".session-workspace-tabs--single-row"),
    ).not.toBeNull();
    expect(screen.getByTestId("mock-workspace-pane-101")).toHaveAttribute(
      "data-single-row-topbar",
      "true",
    );

    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(screen.getByRole("menuitem", { name: "切换到 TUI" }));
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "同一会话不能同时跑两个任务",
    );
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(switchDisplayModeMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(screen.getByRole("menuitem", { name: "切换到 TUI" }));
    await user.click(screen.getByRole("button", { name: "终止并切换" }));
    expect(switchDisplayModeMock).toHaveBeenCalledWith({
      projectId: 10,
      sessionId: 101,
    });
  });

  it("关联 Issue 在单行顶栏按运行中 移至 Review / Review 标记完成 / 完成态隐藏流转按钮并保留抽屉开关", async () => {
    const user = userEvent.setup();
    const runningIssueSession = makeAgentSession({
      sessionId: 101,
      projectId: 10,
      issueId: 88,
      issueNumber: 88,
      issueTitle: "Running Issue",
      issueStatus: "running",
      status: "running",
    });
    const reviewIssueSession = makeAgentSession({
      sessionId: 102,
      projectId: 10,
      issueId: 89,
      issueNumber: 89,
      issueTitle: "Review Issue",
      issueStatus: "review",
      status: "closed",
    });
    const completedIssueSession = makeAgentSession({
      sessionId: 103,
      projectId: 10,
      issueId: 90,
      issueNumber: 90,
      issueTitle: "Completed Issue",
      issueStatus: "completed",
      status: "closed",
    });
    const sessions = [
      runningIssueSession,
      reviewIssueSession,
      completedIssueSession,
    ];

    render(
      <ControlledPaneHarness
        initialSessions={sessions}
        initialSelectedSessionId={101}
        refreshSessions={vi.fn().mockResolvedValue(sessions)}
      />,
    );

    expect(
      screen.getByRole("button", { name: "移至 Review" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "打开状态选项" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "switch-to-102" }));
    expect(
      screen.getByRole("button", { name: "标记完成" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "打开状态选项" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "switch-to-103" }));
    expect(
      screen.queryByRole("button", { name: "移至 Review" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "标记完成" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "更多会话操作" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "打开会话侧边栏" }),
    ).toBeInTheDocument();
  });

  it("openChange 立即驱动 sessionWorkspaces 更新，且跨 isActivityVisible 切页保持 changeTab 与侧栏展开态", async () => {
    const user = userEvent.setup();
    workspaceCommandMocks.readProjectWorktreeDiff.mockResolvedValue({
      filePath: "src/app.ts",
      oldPath: null,
      kind: "modified",
      language: "typescript",
      originalContent: "const a = 1;",
      modifiedContent: "const a = 2;",
      isBinary: false,
      isTooLarge: false,
      previewKind: null,
      originalPreviewBytesBase64: "",
      modifiedPreviewBytesBase64: "",
    });
    const sessionA = makeAgentSession({
      sessionId: 101,
      projectId: 10,
      issueId: null,
      issueStatus: null,
      status: "running",
      title: "Alpha",
    });
    const refreshSessions = vi.fn().mockResolvedValue([sessionA]);

    const { rerender } = render(
      <ControlledPaneHarness
        initialSessions={[sessionA]}
        initialSelectedSessionId={101}
        isActivityVisible={true}
        refreshSessions={refreshSessions}
      />,
    );

    const pane = screen.getByTestId("mock-workspace-pane-101");
    expect(pane).toHaveAttribute("data-active-workspace-tab", "session");
    expect(pane).toHaveAttribute("data-change-file-path", "");

    // 打开侧栏并验证 4 个展开态 props 透传
    await user.click(screen.getByRole("button", { name: "打开会话侧边栏" }));
    const sidePanel = screen.getByTestId("mock-session-side-panel");
    expect(sidePanel).toHaveAttribute("data-has-on-toggle-commit", "true");
    expect(sidePanel).toHaveAttribute(
      "data-has-on-file-tree-open-folders-change",
      "true",
    );
    expect(sidePanel).toHaveAttribute("data-expanded-commit-hashes", "");
    expect(sidePanel).toHaveAttribute("data-file-tree-open-folders", "{}");

    // 触发 openChange 与侧栏提交/目录展开，不依赖外部重渲染立即反映在 sessionWorkspaces 与侧栏 props
    await user.click(
      screen.getByRole("button", { name: "side-panel-open-changed-file" }),
    );
    await user.click(
      screen.getByRole("button", { name: "side-panel-toggle-commit" }),
    );
    await user.click(
      screen.getByRole("button", { name: "side-panel-open-tree-folder" }),
    );

    await waitFor(() => {
      expect(pane).toHaveAttribute("data-active-workspace-tab", "changes");
      expect(pane).toHaveAttribute("data-change-file-path", "src/app.ts");
    });
    expect(sidePanel).toHaveAttribute(
      "data-expanded-commit-hashes",
      "commit-123",
    );
    expect(sidePanel).toHaveAttribute(
      "data-file-tree-open-folders",
      '{"src":true}',
    );

    // 切走主视图（isActivityVisible=false）再切回（isActivityVisible=true）
    rerender(
      <ControlledPaneHarness
        initialSessions={[sessionA]}
        initialSelectedSessionId={101}
        isActivityVisible={false}
        refreshSessions={refreshSessions}
      />,
    );
    expect(pane).toHaveAttribute("hidden");

    rerender(
      <ControlledPaneHarness
        initialSessions={[sessionA]}
        initialSelectedSessionId={101}
        isActivityVisible={true}
        refreshSessions={refreshSessions}
      />,
    );

    const restoredPane = screen.getByTestId("mock-workspace-pane-101");
    expect(restoredPane).not.toHaveAttribute("hidden");
    expect(restoredPane).toHaveAttribute(
      "data-active-workspace-tab",
      "changes",
    );
    expect(restoredPane).toHaveAttribute("data-change-file-path", "src/app.ts");

    const restoredSidePanel = screen.getByTestId("mock-session-side-panel");
    expect(restoredSidePanel).toHaveAttribute(
      "data-expanded-commit-hashes",
      "commit-123",
    );
    expect(restoredSidePanel).toHaveAttribute(
      "data-file-tree-open-folders",
      '{"src":true}',
    );
  });

  it("空态顶部挂载 sw-window-drag-strip[data-tauri-drag-region='deep']，选中会话打开侧栏时透传 dragRegion", async () => {
    const user = userEvent.setup();
    const { container, unmount } = render(
      <I18nProvider initialLocale="zh">
        <SingleWindowSessionsPane
          allSessions={[]}
          setAllSessions={vi.fn()}
          selectedSession={null}
          refreshSessions={vi.fn().mockResolvedValue([])}
        />
      </I18nProvider>,
    );

    const strip = container.querySelector(".sw-window-drag-strip");
    expect(strip).not.toBeNull();
    expect(strip).toHaveAttribute("data-tauri-drag-region", "deep");
    expect(isTauriDragRegionTarget(strip!)).toBe(true);
    unmount();

    const session = makeAgentSession({
      sessionId: 101,
      projectId: 10,
      issueId: null,
      issueStatus: null,
      status: "running",
      title: "Alpha",
    });
    render(
      <ControlledPaneHarness
        initialSessions={[session]}
        initialSelectedSessionId={101}
        refreshSessions={vi.fn().mockResolvedValue([session])}
      />,
    );

    await user.click(screen.getByRole("button", { name: "打开会话侧边栏" }));
    expect(screen.getByTestId("mock-session-side-panel")).toHaveAttribute(
      "data-drag-region",
      "true",
    );
  });

  it("useSingleWindowSessionActions 向 SessionWorkspaceEntry 显式写入 issueId（独立为 null、关联 Issue 为数值）", async () => {
    const standalone = makeAgentSession({
      sessionId: 101,
      projectId: 10,
      issueId: null,
      issueStatus: null,
      status: "running",
      title: "Standalone",
    });
    const linked = makeAgentSession({
      sessionId: 202,
      projectId: 10,
      issueId: 42,
      issueStatus: "running",
      status: "running",
      title: "Linked",
    });
    const refreshSessions = vi.fn().mockResolvedValue([standalone, linked]);

    render(
      <ControlledPaneHarness
        initialSessions={[standalone, linked]}
        initialSelectedSessionId={101}
        refreshSessions={refreshSessions}
      />,
    );

    expect(screen.getByTestId("mock-workspace-pane-101")).toHaveAttribute(
      "data-issue-id",
      "null",
    );

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "switch-to-202" }));

    expect(screen.getByTestId("mock-workspace-pane-202")).toHaveAttribute(
      "data-issue-id",
      "42",
    );
  });

  it("关联 Issue 菜单删除支持本地与远程默认勾选同步删除，触发 onLinkedIssueDeleted（省略不报错）", async () => {
    const user = userEvent.setup();
    const onLinkedIssueDeleted = vi.fn();
    const onSelectSession = vi.fn();
    deleteIssueMock.mockResolvedValue({
      issueId: 88,
      linkedSessionId: 101,
    });
    const remoteLinked = makeAgentSession({
      sessionId: 101,
      projectId: 10,
      issueId: 88,
      issueNumber: 88,
      issueTitle: "Remote Issue",
      issueStatus: "review",
      issueSource: "remote",
      issueExternalProvider: "github",
      status: "stopped",
    });
    const localLinked = makeAgentSession({
      sessionId: 202,
      projectId: 20,
      issueId: 99,
      issueNumber: 99,
      issueTitle: "Local Issue",
      issueStatus: "completed",
      issueSource: "local",
      status: "closed",
    });

    const { rerender } = render(
      <ControlledPaneHarness
        initialSessions={[remoteLinked, localLinked]}
        initialSelectedSessionId={101}
        refreshSessions={vi.fn().mockResolvedValue([localLinked])}
        onSelectSession={onSelectSession}
        onLinkedIssueDeleted={onLinkedIssueDeleted}
      />,
    );

    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(screen.getByRole("menuitem", { name: "删除" }));

    const syncBox = await screen.findByRole("checkbox", {
      name: "同时删除 GitHub 上的 Issue",
    });
    expect(syncBox).toBeChecked();
    await user.click(screen.getByRole("button", { name: "删除" }));

    await waitFor(() => {
      expect(deleteIssueMock).toHaveBeenCalledWith({
        projectId: 10,
        issueId: 88,
        syncDeleteHost: true,
      });
    });
    expect(onLinkedIssueDeleted).toHaveBeenCalledWith(10, 88);
    expect(onSelectSession).toHaveBeenCalledWith(null);

    // 省略 onLinkedIssueDeleted 仍可正常删除已完成关联 Issue（⋯ 入口）
    deleteIssueMock.mockResolvedValueOnce({
      issueId: 99,
      linkedSessionId: 202,
    });
    rerender(
      <ControlledPaneHarness
        key="local"
        initialSessions={[localLinked]}
        initialSelectedSessionId={202}
        refreshSessions={vi.fn().mockResolvedValue([])}
      />,
    );

    await user.click(screen.getByRole("button", { name: "更多会话操作" }));
    await user.click(screen.getByRole("menuitem", { name: "删除" }));
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "删除" }));

    await waitFor(() => {
      expect(deleteIssueMock).toHaveBeenCalledWith({
        projectId: 20,
        issueId: 99,
        syncDeleteHost: false,
      });
    });
  });

  it("独立 Session 完成流：无 Worktree 直接归档关闭为 ⋯，有 Worktree 经分支确认与 Dirty/冲突弹窗完成", async () => {
    const user = userEvent.setup();
    const archivePath =
      "/tmp/data/session-logs/archive/project-10/archive-project-10-standalone-session-101.log";
    const branchStandalone = makeAgentSession({
      sessionId: 101,
      projectId: 10,
      issueId: null,
      issueStatus: null,
      status: "stopped",
      workspaceMode: "current_branch",
      title: "No Worktree Session",
    });
    const worktreeStandalone = makeAgentSession({
      sessionId: 202,
      projectId: 10,
      issueId: null,
      issueStatus: null,
      status: "stopped",
      workspaceMode: "worktree",
      worktreeOwner: "redwhisk",
      workspaceBranch: "session-202-branch",
      targetBranch: "main",
      title: "Worktree Session",
    });

    completeStandaloneMock.mockResolvedValueOnce({
      action: "completed",
      sessionId: 101,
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

    const refreshSessions = vi
      .fn()
      .mockResolvedValueOnce([
        {
          ...branchStandalone,
          status: "closed",
          logPath: archivePath,
        },
        worktreeStandalone,
      ])
      .mockResolvedValue([
        {
          ...branchStandalone,
          status: "closed",
          logPath: archivePath,
        },
        worktreeStandalone,
      ]);

    render(
      <ControlledPaneHarness
        initialSessions={[branchStandalone, worktreeStandalone]}
        initialSelectedSessionId={101}
        refreshSessions={refreshSessions}
        renderCompletionPrompts={({ dirty, onDirtyDecision }) =>
          dirty ? (
            <div role="dialog" aria-label="Dirty 测试弹窗">
              <button
                type="button"
                onClick={() => onDirtyDecision("skip", dirty.branchName)}
              >
                跳过脏改动并继续
              </button>
            </div>
          ) : null
        }
      />,
    );

    // 1. 无 worktree 直接完成（不弹窗）
    await user.click(screen.getByRole("button", { name: "完成" }));
    await waitFor(() => {
      expect(completeStandaloneMock).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: 10,
          sessionId: 101,
        }),
      );
    });
    expect(
      screen.getByRole("button", { name: "更多会话操作" }),
    ).toBeInTheDocument();

    // 2. 切到有 worktree 的独立 Session -> 弹确认窗（展示工作分支与目标分支）
    await user.click(screen.getByRole("button", { name: "switch-to-202" }));
    await user.click(screen.getByRole("button", { name: "完成" }));

    const confirmDialog = await screen.findByRole("dialog", {
      name: "完成独立会话",
    });
    expect(confirmDialog).toHaveTextContent("session-202-branch");
    expect(confirmDialog).toHaveTextContent("main");

    // 取消后不调用完成命令
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(completeStandaloneMock).toHaveBeenCalledTimes(1);

    // 确认后进入 dirty 三选，再触发 merge conflict 弹窗并注入提示
    completeStandaloneMock
      .mockResolvedValueOnce({
        action: "prompt_dirty_decision",
        sessionId: 202,
        message: "dirty",
        mergeBlockReason: null,
        targetBranch: "main",
        workspaceBranch: "session-202-branch",
        workspacePath: "/tmp/wt",
        actualPath: "/tmp/wt",
        drifted: false,
        headBefore: "abc123",
        archiveLogPath: null,
        worktreeCleaned: false,
        ignoreDirty: false,
      })
      .mockResolvedValueOnce({
        action: "blocked",
        sessionId: 202,
        message: "conflict",
        mergeBlockReason: "merge_conflict",
        targetBranch: "main",
        workspaceBranch: "session-202-branch",
        workspacePath: "/tmp/wt",
        actualPath: "/tmp/wt",
        drifted: false,
        headBefore: null,
        archiveLogPath: null,
        worktreeCleaned: false,
        ignoreDirty: false,
      });
    injectPromptMock.mockResolvedValueOnce({
      sessionId: 202,
      providerSessionId: null,
    });

    await user.click(screen.getByRole("button", { name: "完成" }));
    await user.click(
      await screen.findByRole("button", { name: "合并到 base 并完成" }),
    );
    await user.click(
      await screen.findByRole("button", { name: "跳过脏改动并继续" }),
    );

    expect(
      await screen.findByRole("dialog", {
        name: "是否让智能体自动合并当前分支代码到 base 分支？",
      }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "自动合并" }));

    await waitFor(() => {
      expect(injectPromptMock).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: 10,
          sessionId: 202,
          kind: "follow_up",
        }),
      );
    });
  });

  it("单窗口切换展示形式失败时展示 AlertDialog 错误提示，且切换会话自动关闭未收起的菜单", async () => {
    const user = userEvent.setup();
    switchDisplayModeMock.mockRejectedValueOnce(new Error("单窗口切模式失败"));

    const sessionA = makeAgentSession({
      sessionId: 101,
      projectId: 10,
      issueId: null,
      issueStatus: null,
      status: "stopped",
      title: "Alpha",
    });
    const sessionB = makeAgentSession({
      sessionId: 202,
      projectId: 10,
      issueId: null,
      issueStatus: null,
      status: "stopped",
      title: "Beta",
    });

    render(
      <ControlledPaneHarness
        initialSessions={[sessionA, sessionB]}
        initialSelectedSessionId={101}
        refreshSessions={vi.fn().mockResolvedValue([sessionA, sessionB])}
      />,
    );

    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    expect(screen.getByRole("menu")).toBeInTheDocument();

    // 切换会话自动关闭菜单
    await user.click(screen.getByRole("button", { name: "switch-to-202" }));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    // 切模式报错弹出 AlertDialog
    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(screen.getByRole("menuitem", { name: "切换到 TUI" }));
    expect(await screen.findByText("单窗口切模式失败")).toBeInTheDocument();
  });

  it("同 sessionId 经异步刷新变为已完成态后，原本打开的下拉菜单自动关闭且切换为 ⋯", async () => {
    const user = userEvent.setup();
    const archivePath =
      "/tmp/data/session-logs/archive/project-10/archive-project-10-standalone-session-101.log";
    const activeStandalone = makeAgentSession({
      sessionId: 101,
      projectId: 10,
      issueId: null,
      issueStatus: null,
      status: "running",
      title: "Standalone Active",
    });
    const archivedStandalone: AgentSessionListItem = {
      ...activeStandalone,
      status: "closed",
      logPath: archivePath,
    };
    const runningLinked = makeAgentSession({
      sessionId: 202,
      projectId: 10,
      issueId: 88,
      issueNumber: 88,
      issueTitle: "Linked Running",
      issueStatus: "running",
      status: "running",
    });
    const completedLinked: AgentSessionListItem = {
      ...runningLinked,
      issueStatus: "completed",
      status: "closed",
    };

    const onAsyncRefreshSessions = vi
      .fn<() => Promise<AgentSessionListItem[]>>()
      .mockResolvedValueOnce([archivedStandalone, runningLinked])
      .mockResolvedValueOnce([archivedStandalone, completedLinked]);
    const harnessControlsRef: {
      current: {
        setSessions: (nextSessions: AgentSessionListItem[]) => void;
      } | null;
    } = { current: null };

    async function pushAsyncRefreshedSessions() {
      const nextSessions = await onAsyncRefreshSessions();
      if (!harnessControlsRef.current) {
        throw new Error("ControlledPaneHarness controls not initialized");
      }
      harnessControlsRef.current.setSessions(nextSessions);
    }

    render(
      <ControlledPaneHarness
        initialSessions={[activeStandalone, runningLinked]}
        initialSelectedSessionId={101}
        refreshSessions={vi
          .fn()
          .mockResolvedValue([activeStandalone, runningLinked])}
        onHarnessReady={(controls) => {
          harnessControlsRef.current = controls;
        }}
      />,
    );

    // 1. 独立 Session 打开下拉菜单后，同 sessionId 异步变为已完成归档 -> 菜单自动关闭并切换为 ⋯
    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    expect(screen.getByRole("menu")).toBeInTheDocument();

    // 不经由 DOM 点击或 mousedown，直接模拟异步刷新回写完成态列表
    await act(async () => {
      await pushAsyncRefreshedSessions();
    });
    expect(
      screen.getByRole("button", { name: "更多会话操作" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "完成" }),
    ).not.toBeInTheDocument();

    // 2. 切到关联 Issue 会话并打开下拉菜单后，同 sessionId 异步变为 completed -> 菜单自动关闭并切换为 ⋯
    await user.click(screen.getByRole("button", { name: "switch-to-202" }));
    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    expect(screen.getByRole("menu")).toBeInTheDocument();

    await act(async () => {
      await pushAsyncRefreshedSessions();
    });
    expect(
      screen.getByRole("button", { name: "更多会话操作" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "移至 Review" }),
    ).not.toBeInTheDocument();
  });

  it("取消 LinkedIssueDeleteDialog 不调用 deleteIssue 且关闭确认框", async () => {
    const user = userEvent.setup();
    const linked = makeAgentSession({
      sessionId: 101,
      projectId: 10,
      issueId: 88,
      issueNumber: 88,
      issueTitle: "Cancelable Issue",
      issueStatus: "review",
      status: "stopped",
    });

    render(
      <ControlledPaneHarness
        initialSessions={[linked]}
        initialSelectedSessionId={101}
        refreshSessions={vi.fn().mockResolvedValue([linked])}
      />,
    );

    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(screen.getByRole("menuitem", { name: "删除" }));
    expect(
      await screen.findByRole("dialog", { name: "删除关联 Issue" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(deleteIssueMock).not.toHaveBeenCalled();
  });
});
