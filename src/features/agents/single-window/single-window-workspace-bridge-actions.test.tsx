import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  listWorkflowRuns,
  type WorkflowRunDetail,
  type WorkflowRunNodeRecord,
} from "../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import {
  readProjectWorktreeDiff,
  readProjectWorktreeFile,
  type WorkspaceDiffContent,
  type WorkspaceFileContent,
} from "../session-workspace/session-workspace-commands";
import type { SessionWorkspaceMemberTab } from "../session-workspace/session-workspace-tabs";
import { clearSessionWorkspaceCacheForTest } from "../session-workspace/use-session-workspace-cache";
import { clearSessionToolTabsCacheForTest } from "../use-session-tool-tabs";
import type { TeamCollabOverviewPanelProps } from "../workflow-run/team-collab-overview-panel";
import { useSingleWindowWorkflowBridge } from "../workflow-run/use-single-window-workflow-bridge";
import {
  SingleWindowSessionsPane,
  type TeamCollabWorkspaceActions,
} from "./single-window-sessions-pane";

const captured = vi.hoisted(() => ({
  collabProps: null as TeamCollabOverviewPanelProps | null,
  memberHostProps: null as Record<string, unknown> | null,
  paneTabsByHost: new Map<number, SessionWorkspaceMemberTab[]>(),
  paneActiveTabByHost: new Map<number, string>(),
  paneFileTabByHost: new Map<number, unknown>(),
  paneChangeTabByHost: new Map<number, unknown>(),
  rightDockProps: null as Record<string, unknown> | null,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => undefined)),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: vi.fn().mockResolvedValue(true),
    onFocusChanged: () => Promise.resolve(() => undefined),
  }),
}));
vi.mock("../../../shared/agent-skills/managed-skill-commands", () => ({
  listSessionSkillReceipts: vi.fn().mockResolvedValue({ receipts: [] }),
}));
vi.mock("../../../shared/commands/workflow-run-commands", async (o) => ({
  ...(await o<
    typeof import("../../../shared/commands/workflow-run-commands")
  >()),
  listWorkflowRuns: vi.fn().mockResolvedValue({ runs: [] }),
}));
vi.mock("../../../shared/commands/workflow-commands", () => ({
  listWorkflowDefinitions: vi.fn().mockResolvedValue({ workflows: [] }),
}));
vi.mock("../../../shared/commands/agent-team-commands", () => ({
  listAgentTeams: vi.fn().mockResolvedValue({ teams: [] }),
}));
vi.mock("../session-workspace/session-workspace-commands", () => ({
  CODE_WORKSPACE_ROOTS_UPDATED_EVENT: "code-workspace-roots-updated",
  COMMIT_HISTORY_PAGE_SIZE: 50,
  getProjectWorktreeChanges: vi.fn().mockResolvedValue({
    signature: "empty",
    files: [],
  }),
  getProjectWorktreeCommitHistory: vi.fn().mockResolvedValue({
    signature: "empty",
    commits: [],
    isWorktree: false,
    hasMore: false,
  }),
  getProjectWorktreeFileTree: vi.fn().mockResolvedValue({
    signature: "empty",
    nodes: [],
  }),
  listCodeWorkspaceRoots: vi.fn().mockResolvedValue({ roots: [] }),
  readProjectWorktreeDiff: vi.fn(),
  readProjectWorktreeFile: vi.fn(),
}));
vi.mock("../session-pane/session-workspace-pane", () => ({
  SessionWorkspacePane: ({
    workspace,
    teamCollabContent,
    memberTabs = [],
    onSelectWorkspaceTab,
  }: {
    workspace: {
      sessionId: number;
      activeWorkspaceTab: string;
      fileTab: unknown;
      changeTab: unknown;
    };
    teamCollabContent?: ReactNode;
    memberTabs?: SessionWorkspaceMemberTab[];
    onSelectWorkspaceTab: (sessionId: number, tab: string) => void;
  }) => {
    captured.paneTabsByHost.set(workspace.sessionId, memberTabs);
    captured.paneActiveTabByHost.set(
      workspace.sessionId,
      workspace.activeWorkspaceTab,
    );
    captured.paneFileTabByHost.set(workspace.sessionId, workspace.fileTab);
    captured.paneChangeTabByHost.set(workspace.sessionId, workspace.changeTab);
    return (
      <div
        data-active-tab={workspace.activeWorkspaceTab}
        data-testid={`mock-workspace-${workspace.sessionId}`}
      >
        <div data-testid="team-collab-slot">{teamCollabContent}</div>
        {memberTabs.map((tab) => (
          <div key={tab.id} data-testid={`member-slot-${tab.sessionId}`}>
            <button
              type="button"
              onClick={() => onSelectWorkspaceTab(workspace.sessionId, tab.id)}
            >
              {`select-${tab.id}`}
            </button>
            {tab.content}
          </div>
        ))}
      </div>
    );
  },
}));
vi.mock("../session-side-panel/execution-right-dock", () => ({
  ExecutionRightDock: (props: Record<string, unknown>) => {
    captured.rightDockProps = props;
    const wc = props.workspaceCache as { sidePanelTab: string };
    return (
      <div
        data-is-open={String(props.isOpen)}
        data-side-tab={wc.sidePanelTab}
        data-testid="mock-right-dock"
      />
    );
  },
}));
vi.mock("../workflow-run/team-collab-overview-panel", () => ({
  TeamCollabOverviewPanel: (props: TeamCollabOverviewPanelProps) => {
    captured.collabProps = props;
    return <div data-testid="mock-collab-panel" />;
  },
}));
vi.mock("../workflow-run/workflow-member-tab-host", () => ({
  WorkflowMemberTabHost: (props: Record<string, unknown>) => {
    captured.memberHostProps = props;
    return <div data-testid="mock-member-host" />;
  },
}));

const readFileMock = vi.mocked(readProjectWorktreeFile);
const readDiffMock = vi.mocked(readProjectWorktreeDiff);
const listRunsMock = vi.mocked(listWorkflowRuns);

function makeFileContent(filePath: string): WorkspaceFileContent {
  return {
    filePath,
    language: "typescript",
    content: "const x = 1;",
    modifiedAt: 100,
    sizeBytes: 12,
    isBinary: false,
    isTooLarge: false,
    previewKind: null,
    previewBytesBase64: "",
  };
}

function makeDiffContent(filePath: string): WorkspaceDiffContent {
  return {
    filePath,
    oldPath: null,
    kind: "modified",
    language: "typescript",
    originalContent: "a",
    modifiedContent: "b",
    isBinary: false,
    isTooLarge: false,
    previewKind: null,
    originalPreviewBytesBase64: "",
    modifiedPreviewBytesBase64: "",
  };
}

function makeBaseMemberTab(
  sessionId: number,
  label: string,
): SessionWorkspaceMemberTab {
  return {
    id: `member:${sessionId}`,
    sessionId,
    label,
    status: "running",
    content: <div data-testid={`fallback-member-${sessionId}`} />,
  };
}

describe("SingleWindowSessionsPane 工作区回调桥与成员 Tab 修复", () => {
  beforeEach(() => {
    clearSessionWorkspaceCacheForTest();
    clearSessionToolTabsCacheForTest();
    captured.collabProps = null;
    captured.paneTabsByHost.clear();
    captured.paneActiveTabByHost.clear();
    captured.paneFileTabByHost.clear();
    captured.paneChangeTabByHost.clear();
    captured.rightDockProps = null;
    readFileMock.mockReset();
    readDiffMock.mockReset();
    listRunsMock.mockReset().mockResolvedValue({ runs: [] });
  });

  it("renderTeamCollabContent 注入三类工作区回调：写宿主缓存桶但按正数 sourceSessionId 读盘，并拦截合成负 ID", async () => {
    const user = userEvent.setup();
    readFileMock.mockImplementation(async (input) =>
      makeFileContent(input.filePath),
    );
    readDiffMock.mockImplementation(async (input) =>
      makeDiffContent(input.filePath),
    );

    const syntheticHost = makeAgentSession({
      sessionId: -30,
      projectId: 7,
      issueId: 40,
      status: "running",
    });
    const member501 = makeAgentSession({
      sessionId: 501,
      projectId: 9,
      status: "running",
    });
    let latestActions: TeamCollabWorkspaceActions | null = null;

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={[syntheticHost, member501]}
          executionMetaBySessionId={{
            [-30]: { kind: "team", teamName: "核心小队" },
          }}
          refreshSessions={vi
            .fn()
            .mockResolvedValue([syntheticHost, member501])}
          renderTeamCollabContent={(actions) => {
            latestActions = actions;
            return (
              <div>
                <button
                  type="button"
                  onClick={() => actions.onOpenFilePath("src/mem.ts", 501)}
                >
                  open-member-file
                </button>
                <button
                  type="button"
                  onClick={() => actions.onOpenDiffPath("src/diff.ts", 501)}
                >
                  open-member-diff
                </button>
                <button
                  type="button"
                  onClick={() => actions.onOpenFilePath("src/no-src.ts")}
                >
                  open-no-source
                </button>
                <button
                  type="button"
                  onClick={() => actions.onOpenDiffPath("src/zero-src.ts", 0)}
                >
                  open-zero-source
                </button>
                <button type="button" onClick={actions.onOpenChangesDrawer}>
                  open-drawer
                </button>
              </div>
            );
          }}
          selectedSession={syntheticHost}
          setAllSessions={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(latestActions).not.toBeNull();

    // 合成宿主下缺省 sourceSessionId 与 sourceSessionId=0 均零 IPC
    await user.click(screen.getByRole("button", { name: "open-no-source" }));
    await user.click(screen.getByRole("button", { name: "open-zero-source" }));
    expect(readFileMock).not.toHaveBeenCalled();
    expect(readDiffMock).not.toHaveBeenCalled();

    // 合成宿主下调 onOpenChangesDrawer 不开抽屉
    await user.click(screen.getByRole("button", { name: "open-drawer" }));
    expect(screen.getByTestId("mock-right-dock")).toHaveAttribute(
      "data-is-open",
      "false",
    );

    // 合成宿主 + 正数 sourceSessionId=501：写 -30 缓存桶，按 501 跨项目(9)读盘
    await user.click(screen.getByRole("button", { name: "open-member-file" }));
    await waitFor(() =>
      expect(readFileMock).toHaveBeenCalledWith({
        projectId: 9,
        sessionId: 501,
        filePath: "src/mem.ts",
      }),
    );
    expect(captured.paneActiveTabByHost.get(-30)).toBe("file");
    expect(captured.paneFileTabByHost.get(-30)).toMatchObject({
      filePath: "src/mem.ts",
      isLoading: false,
    });

    await user.click(screen.getByRole("button", { name: "open-member-diff" }));
    await waitFor(() =>
      expect(readDiffMock).toHaveBeenCalledWith({
        projectId: 9,
        sessionId: 501,
        filePath: "src/diff.ts",
      }),
    );
    expect(captured.paneActiveTabByHost.get(-30)).toBe("changes");
    expect(captured.paneChangeTabByHost.get(-30)).toMatchObject({
      mode: "file",
      filePath: "src/diff.ts",
      isLoading: false,
    });

    // 正数宿主 100：缺省 sourceSessionId 与 sourceSessionId=0 均回退 100；onOpenChangesDrawer 切 tab 并展开
    const realHost = makeAgentSession({
      sessionId: 100,
      projectId: 7,
      status: "running",
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={[realHost, member501]}
          executionMetaBySessionId={{
            100: { kind: "team", teamName: "核心小队" },
          }}
          refreshSessions={vi.fn().mockResolvedValue([realHost, member501])}
          renderTeamCollabContent={(actions) => (
            <div>
              <button
                type="button"
                onClick={() => actions.onOpenFilePath("src/host-omit.ts")}
              >
                host-omit
              </button>
              <button
                type="button"
                onClick={() => actions.onOpenDiffPath("src/host-zero.ts", 0)}
              >
                host-zero
              </button>
              <button type="button" onClick={actions.onOpenChangesDrawer}>
                host-drawer
              </button>
            </div>
          )}
          selectedSession={realHost}
          setAllSessions={vi.fn()}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "host-omit" }));
    await user.click(screen.getByRole("button", { name: "host-zero" }));
    await waitFor(() => {
      expect(readFileMock).toHaveBeenLastCalledWith({
        projectId: 7,
        sessionId: 100,
        filePath: "src/host-omit.ts",
      });
      expect(readDiffMock).toHaveBeenLastCalledWith({
        projectId: 7,
        sessionId: 100,
        filePath: "src/host-zero.ts",
      });
    });

    await user.click(screen.getByRole("button", { name: "host-drawer" }));
    expect(screen.getByTestId("mock-right-dock")).toHaveAttribute(
      "data-is-open",
      "true",
    );
    expect(screen.getByTestId("mock-right-dock")).toHaveAttribute(
      "data-side-tab",
      "changes",
    );
  });

  it("renderMemberTabContent 实时注入 isActive（受 isActivityVisible 与 activeMemberSessionId 双重门控）及宿主写读分离的 onOpenFilePath", async () => {
    const user = userEvent.setup();
    readFileMock.mockImplementation(async (input) =>
      makeFileContent(input.filePath),
    );
    const host = makeAgentSession({
      sessionId: -30,
      projectId: 7,
      status: "running",
    });
    const m501 = makeAgentSession({
      sessionId: 501,
      projectId: 12,
      status: "running",
    });
    const memberTabs = {
      [-30]: [makeBaseMemberTab(501, "开发"), makeBaseMemberTab(0, "占位")],
    };

    const renderMember = (
      memberId: number,
      ctx: {
        isActive: boolean;
        onOpenFilePath: (sid: number, path: string) => void;
      },
    ) => (
      <div
        data-active={String(ctx.isActive)}
        data-testid={`rendered-member-${memberId}`}
      >
        <button
          type="button"
          onClick={() => ctx.onOpenFilePath(memberId, "src/from-member.ts")}
        >
          {`member-open-${memberId}`}
        </button>
      </div>
    );

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={[host, m501]}
          isActivityVisible={true}
          memberTabsBySessionId={memberTabs}
          refreshSessions={vi.fn().mockResolvedValue([host, m501])}
          renderMemberTabContent={renderMember}
          selectedSession={host}
          setAllSessions={vi.fn()}
        />
      </I18nProvider>,
    );

    // 初始在主 Tab，成员 501 isActive=false
    expect(screen.getByTestId("rendered-member-501")).toHaveAttribute(
      "data-active",
      "false",
    );

    // 切到 member:501 → isActive=true
    await user.click(screen.getByRole("button", { name: "select-member:501" }));
    expect(screen.getByTestId("rendered-member-501")).toHaveAttribute(
      "data-active",
      "true",
    );

    // isActivityVisible=false 时即使选中 member:501 也变为 false
    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={[host, m501]}
          isActivityVisible={false}
          memberTabsBySessionId={memberTabs}
          refreshSessions={vi.fn().mockResolvedValue([host, m501])}
          renderMemberTabContent={renderMember}
          selectedSession={host}
          setAllSessions={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByTestId("rendered-member-501")).toHaveAttribute(
      "data-active",
      "false",
    );

    // 切回 isActivityVisible=true，点击成员 0 链接零 IPC，点击成员 501 打开宿主 -30 的 file Tab 并按 501 读盘
    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={[host, m501]}
          isActivityVisible={true}
          memberTabsBySessionId={memberTabs}
          refreshSessions={vi.fn().mockResolvedValue([host, m501])}
          renderMemberTabContent={renderMember}
          selectedSession={host}
          setAllSessions={vi.fn()}
        />
      </I18nProvider>,
    );
    await user.click(screen.getByRole("button", { name: "member-open-0" }));
    expect(readFileMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "member-open-501" }));
    await waitFor(() =>
      expect(readFileMock).toHaveBeenCalledWith({
        projectId: 12,
        sessionId: 501,
        filePath: "src/from-member.ts",
      }),
    );
    expect(captured.paneActiveTabByHost.get(-30)).toBe("file");
    expect(captured.paneFileTabByHost.get(-30)).toMatchObject({
      filePath: "src/from-member.ts",
    });
  });

  it("useSingleWindowWorkflowBridge 将工作区回调透传给 TeamCollabOverviewPanel 并为 WorkflowMemberTabHost 传入 isActive 与 onOpenFilePath", async () => {
    const m501 = makeAgentSession({
      sessionId: 501,
      projectId: 1,
      displayMode: "json",
      status: "running",
    });
    const runDetail = {
      run: {
        id: 30,
        projectId: 1,
        issueId: 40,
        workflowNameSnapshot: "交付流",
        teamNameSnapshot: "小队",
        snapshot: {
          execution: { workflow: {}, team: {}, members: [] },
          overrides: [],
          skippedNodeIds: [],
          workspaceMode: "worktree",
          targetBranch: "main",
        },
        status: "running",
        revision: 1,
        activeNodeId: "n1",
        anchorSessionId: null,
        workspaceMode: "worktree",
        workspacePath: "/tmp/wt",
        targetBranch: "main",
        startedAt: 1000,
        updatedAt: 2000,
      },
      nodes: [
        {
          id: 1,
          runId: 30,
          nodeId: "n1",
          nodeOrder: 0,
          name: "开发",
          nodeType: "agent",
          status: "running",
          attempt: 1,
          reworkCount: 0,
          maxReworks: 1,
          memberNameSnapshot: "开发",
          agentTypeSnapshot: "claude",
          sessionId: 501,
          waitingReason: null,
          startedAt: 1000,
          finishedAt: null,
          updatedAt: 2000,
        } as unknown as WorkflowRunNodeRecord,
      ],
    } as unknown as WorkflowRunDetail;

    listRunsMock.mockResolvedValue({ runs: [runDetail] });

    const wrapper = ({ children }: { children: ReactNode }) => (
      <I18nProvider fixedLocale="zh">{children}</I18nProvider>
    );

    const projects = [{ id: 1 }];
    const allSessions = [m501];
    const unreadAttentionSessionIds = new Set<number>();
    const bridgeOptions = {
      projects,
      allSessions,
      selectedSessionId: -30,
      activeView: "sessions",
      isDraftActive: false,
      projectScope: "all" as const,
      unreadAttentionSessionIds,
      attentionBadgeCount: 0,
      setSelectedSessionId: vi.fn(),
      onSelectRealSession: vi.fn(),
      onOpenRealSessionById: vi.fn().mockResolvedValue(undefined),
      onActivateSessionsView: vi.fn(),
      onTouchProjectMru: vi.fn(),
      refreshSessions: vi.fn().mockResolvedValue(allSessions),
      loadLocalIssues: vi.fn().mockResolvedValue([]),
      onNoticeError: vi.fn(),
    };

    const { result } = renderHook(
      () => useSingleWindowWorkflowBridge(bridgeOptions),
      { wrapper },
    );

    await waitFor(() =>
      expect(
        result.current.sessionsPaneProps.renderTeamCollabContent,
      ).toBeDefined(),
    );

    const actions: TeamCollabWorkspaceActions = {
      onOpenFilePath: vi.fn(),
      onOpenDiffPath: vi.fn(),
      onOpenChangesDrawer: vi.fn(),
    };
    const collabNode =
      result.current.sessionsPaneProps.renderTeamCollabContent!(actions);
    render(<I18nProvider fixedLocale="zh">{collabNode}</I18nProvider>);
    expect(await screen.findByTestId("mock-collab-panel")).toBeInTheDocument();
    expect(captured.collabProps?.onOpenFilePath).toBe(actions.onOpenFilePath);
    expect(captured.collabProps?.onOpenDiffPath).toBe(actions.onOpenDiffPath);
    expect(captured.collabProps?.onOpenChangesDrawer).toBe(
      actions.onOpenChangesDrawer,
    );

    const onMemberOpen = vi.fn();
    captured.memberHostProps = null;
    const memberNode = result.current.sessionsPaneProps.renderMemberTabContent!(
      501,
      { isActive: false, onOpenFilePath: onMemberOpen },
    );
    const memberRender = render(
      <I18nProvider fixedLocale="zh">{memberNode}</I18nProvider>,
    );
    expect(await screen.findByTestId("mock-member-host")).toBeInTheDocument();
    expect(captured.memberHostProps).toMatchObject({
      isActive: false,
      session: m501,
      onOpenFilePath: onMemberOpen,
    });
    memberRender.unmount();

    captured.memberHostProps = null;
    const missingMemberNode = result.current.sessionsPaneProps
      .renderMemberTabContent!(999, {
      isActive: true,
      onOpenFilePath: onMemberOpen,
    });
    const missingRender = render(
      <I18nProvider fixedLocale="zh">{missingMemberNode}</I18nProvider>,
    );
    expect(await screen.findByTestId("mock-member-host")).toBeInTheDocument();
    expect(captured.memberHostProps).toMatchObject({
      isActive: true,
      session: null,
      onOpenFilePath: onMemberOpen,
    });
    missingRender.unmount();

    act(() => {
      result.current.sessionsPaneProps.onOpenMemberTab(-30, 501);
    });
    expect(
      result.current.sessionsPaneProps.memberTabsBySessionId[-30],
    ).toHaveLength(1);
  });
});
