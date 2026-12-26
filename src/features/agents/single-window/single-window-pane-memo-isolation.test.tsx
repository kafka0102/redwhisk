import { act, render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useI18n, I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import type { AgentSessionListItem } from "../agent-session-commands";
import type { AgentsSessionPane } from "../session-pane/agents-session-pane";
import type { ExecutionRightDock } from "../session-side-panel/execution-right-dock";
import {
  clearSessionWorkspaceCacheForTest,
  useSessionWorkspaceCache,
} from "../session-workspace/use-session-workspace-cache";
import { clearSessionToolTabsCacheForTest } from "../use-session-tool-tabs";
import { SingleWindowSessionsPane } from "./single-window-sessions-pane";
import type { TeamCollabWorkspaceActions } from "./single-window-sessions-pane-props";
import { useSingleWindowSessionActions } from "./use-single-window-session-actions";
import { useSingleWindowSessionsPaneCallbacks } from "./use-single-window-sessions-pane-callbacks";
import { switchAgentSessionDisplayMode } from "../agent-session-commands";

const spies = vi.hoisted(() => ({
  agentsPaneMemoType: undefined as unknown,
  dockMemoType: undefined as unknown,
  lastAgentsPaneProps: null as ComponentProps<typeof AgentsSessionPane> | null,
  lastDockProps: null as ComponentProps<typeof ExecutionRightDock> | null,
  titlebarRenders: 0,
  railRenders: 0,
  lastTeamCollabActions: null as TeamCollabWorkspaceActions | null,
  renderTeamCollabCalls: 0,
}));

vi.mock("../session-pane/execution-titlebar", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../session-pane/execution-titlebar")>();
  return {
    ...actual,
    ExecutionTitlebar: function SpyExecutionTitlebar(
      props: ComponentProps<typeof actual.ExecutionTitlebar>,
    ) {
      spies.titlebarRenders += 1;
      return <actual.ExecutionTitlebar {...props} />;
    },
  };
});

vi.mock(
  "../session-side-panel/execution-right-rail",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../session-side-panel/execution-right-rail")
      >();
    return {
      ...actual,
      ExecutionRightRail: function SpyExecutionRightRail(
        props: ComponentProps<typeof actual.ExecutionRightRail>,
      ) {
        spies.railRenders += 1;
        return <actual.ExecutionRightRail {...props} />;
      },
    };
  },
);

vi.mock("../session-pane/agents-session-pane", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../session-pane/agents-session-pane")
    >();
  spies.agentsPaneMemoType = (
    actual.AgentsSessionPane as unknown as { $$typeof?: unknown }
  ).$$typeof;
  return {
    ...actual,
    AgentsSessionPane: function SpyAgentsSessionPane(
      props: ComponentProps<typeof actual.AgentsSessionPane>,
    ) {
      spies.lastAgentsPaneProps = props;
      return <actual.AgentsSessionPane {...props} />;
    },
  };
});

vi.mock(
  "../session-side-panel/execution-right-dock",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../session-side-panel/execution-right-dock")
      >();
    spies.dockMemoType = (
      actual.ExecutionRightDock as unknown as { $$typeof?: unknown }
    ).$$typeof;
    return {
      ...actual,
      ExecutionRightDock: function SpyExecutionRightDock(
        props: ComponentProps<typeof actual.ExecutionRightDock>,
      ) {
        spies.lastDockProps = props;
        return <actual.ExecutionRightDock {...props} />;
      },
    };
  },
);

vi.mock("../session-pane/session-workspace-pane", () => ({
  SessionWorkspacePane: function MockSessionWorkspacePane({
    teamCollabContent,
    workspace,
  }: {
    teamCollabContent?: React.ReactNode;
    workspace: { sessionId: number };
  }) {
    return (
      <div data-testid={`memo-pane-${workspace.sessionId}`}>
        {teamCollabContent}
      </div>
    );
  },
}));

vi.mock("../../../shared/window/use-window-focus", () => ({
  useWindowFocus: () => true,
  useWindowFocusState: () => ({ isFocused: true, isNativeSupported: true }),
}));

vi.mock("../agent-session-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../agent-session-commands")>();
  return {
    ...actual,
    listAgentSessions: vi.fn().mockResolvedValue({ sessions: [] }),
    setAgentSessionAttention: vi.fn().mockResolvedValue(undefined),
    switchAgentSessionDisplayMode: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock(
  "../../../shared/workspace/workspace-commands",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../shared/workspace/workspace-commands")
      >();
    return {
      ...actual,
      getProjectWorktreeChanges: vi.fn().mockResolvedValue({
        signature: "changes-empty",
        files: [],
      }),
      getProjectWorktreeCommitHistory: vi.fn().mockResolvedValue({
        signature: "commits-empty",
        commits: [],
        isWorktree: false,
        hasMore: false,
      }),
      getProjectWorktreeFileTree: vi.fn().mockResolvedValue({
        directory: "",
        entries: [],
      }),
      readProjectWorktreeDiff: vi.fn(),
      readProjectWorktreeFile: vi.fn(),
    };
  },
);

const REACT_MEMO_TYPE = Symbol.for("react.memo");

describe("SingleWindowSessionsPane / AgentsSessionPane / ExecutionRightDock React.memo 与引用稳定性", () => {
  beforeEach(() => {
    spies.lastAgentsPaneProps = null;
    spies.lastDockProps = null;
    spies.titlebarRenders = 0;
    spies.railRenders = 0;
    spies.lastTeamCollabActions = null;
    spies.renderTeamCollabCalls = 0;
    clearSessionWorkspaceCacheForTest();
    clearSessionToolTabsCacheForTest();
  });

  it("三个面板组件均包裹 React.memo，父组件无关重渲染时零级联重渲染", async () => {
    const user = userEvent.setup();
    expect(
      (SingleWindowSessionsPane as unknown as { $$typeof?: unknown }).$$typeof,
    ).toBe(REACT_MEMO_TYPE);
    expect(spies.agentsPaneMemoType).toBe(REACT_MEMO_TYPE);
    expect(spies.dockMemoType).toBe(REACT_MEMO_TYPE);

    const session = makeAgentSession({
      sessionId: 10,
      projectId: 1,
      status: "running",
      title: "会话 10",
    });
    const sessions = [session];
    const refreshSessions = vi.fn().mockResolvedValue(sessions);
    const setAllSessions = vi.fn();

    function ParentHarness() {
      const [unrelatedTick, setUnrelatedTick] = useState(0);
      return (
        <I18nProvider fixedLocale="zh">
          <button type="button" onClick={() => setUnrelatedTick((v) => v + 1)}>
            tick-{unrelatedTick}
          </button>
          <SingleWindowSessionsPane
            allSessions={sessions}
            refreshSessions={refreshSessions}
            selectedSession={session}
            setAllSessions={setAllSessions}
          />
        </I18nProvider>
      );
    }

    render(<ParentHarness />);
    await act(async () => {
      await Promise.resolve();
    });
    const titlebarBefore = spies.titlebarRenders;
    const railBefore = spies.railRenders;
    expect(titlebarBefore).toBeGreaterThan(0);
    expect(railBefore).toBeGreaterThan(0);

    await user.click(screen.getByRole("button", { name: "tick-0" }));
    expect(screen.getByRole("button", { name: "tick-1" })).toBeInTheDocument();
    expect(spies.titlebarRenders).toBe(titlebarBefore);
    expect(spies.railRenders).toBe(railBefore);
  });

  it("useSessionWorkspaceCache 在状态与回调引用未变时返回 === 对象引用", () => {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <I18nProvider fixedLocale="zh">{children}</I18nProvider>
    );
    const { result, rerender } = renderHook(
      ({ tick: _tick }: { tick: number }) =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: null,
          isSidePanelOpen: false,
          isWorkspaceVisible: false,
        }),
      { initialProps: { tick: 0 }, wrapper },
    );

    const first = result.current;
    rerender({ tick: 1 });
    expect(result.current).toBe(first);
  });

  it("稳定化 teamCollabActions、teamCollabContent、9 个 AgentsSessionPane 回调与 onOpenIssue / onToggleActiveMemberTabDisplayMode / onClose", async () => {
    const user = userEvent.setup();
    const host = makeAgentSession({
      sessionId: -50,
      projectId: 7,
      status: "running",
      title: "协作宿主",
      issueId: 42,
      issueNumber: 42,
      issueTitle: "性能治理",
      issueStatus: "running",
    });
    const member = makeAgentSession({
      sessionId: 501,
      projectId: 7,
      status: "running",
      agentType: "codex",
      displayMode: "json",
      title: "开发成员",
    });
    const allSessions: AgentSessionListItem[] = [host, member];
    const memberTabsBySessionId = {
      [-50]: [
        {
          id: "member:501" as const,
          sessionId: 501,
          label: "开发",
          status: "running" as const,
          content: null,
        },
      ],
    };
    const refreshSessions = vi.fn().mockResolvedValue(allSessions);
    const setAllSessions = vi.fn();
    const onOpenIssue = vi.fn();
    const onPromoteToWorkflow = vi.fn();
    const onApproveTeamGate = vi.fn();
    const onRerunTeamUpstream = vi.fn();
    const onRerunReviewWorkflow = vi.fn();
    const onToggleActiveMemberTabDisplayMode = vi.fn();
    const renderTeamCollabContent = vi.fn(
      (actions: TeamCollabWorkspaceActions) => {
        spies.renderTeamCollabCalls += 1;
        spies.lastTeamCollabActions = actions;
        return <div data-testid="team-collab-node" />;
      },
    );

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={allSessions}
          emptyStateMessage="a"
          memberTabsBySessionId={memberTabsBySessionId}
          refreshSessions={refreshSessions}
          renderTeamCollabContent={renderTeamCollabContent}
          selectedSession={host}
          setAllSessions={setAllSessions}
          onApproveTeamGate={onApproveTeamGate}
          onOpenIssue={onOpenIssue}
          onPromoteToWorkflow={onPromoteToWorkflow}
          onRerunReviewWorkflow={onRerunReviewWorkflow}
          onRerunTeamUpstream={onRerunTeamUpstream}
          onToggleActiveMemberTabDisplayMode={
            onToggleActiveMemberTabDisplayMode
          }
        />
      </I18nProvider>,
    );

    expect(spies.renderTeamCollabCalls).toBe(1);
    const firstActions = spies.lastTeamCollabActions;
    const firstPaneProps = spies.lastAgentsPaneProps;
    const firstDockProps = spies.lastDockProps;
    expect(firstActions).not.toBeNull();
    expect(firstPaneProps).not.toBeNull();
    expect(firstDockProps).not.toBeNull();

    // 传入新 selectedSession 对象（同 sessionId/projectId/issue 字段，仅 lastActiveAt 变化）与无关 emptyStateMessage
    const hostUpdated = { ...host, lastActiveAt: host.lastActiveAt + 5 };
    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={[hostUpdated, member]}
          emptyStateMessage="b"
          memberTabsBySessionId={memberTabsBySessionId}
          refreshSessions={refreshSessions}
          renderTeamCollabContent={renderTeamCollabContent}
          selectedSession={hostUpdated}
          setAllSessions={setAllSessions}
          onApproveTeamGate={onApproveTeamGate}
          onOpenIssue={onOpenIssue}
          onPromoteToWorkflow={onPromoteToWorkflow}
          onRerunReviewWorkflow={onRerunReviewWorkflow}
          onRerunTeamUpstream={onRerunTeamUpstream}
          onToggleActiveMemberTabDisplayMode={
            onToggleActiveMemberTabDisplayMode
          }
        />
      </I18nProvider>,
    );

    const secondPaneProps = spies.lastAgentsPaneProps;
    const secondDockProps = spies.lastDockProps;
    expect(spies.renderTeamCollabCalls).toBe(1);
    expect(spies.lastTeamCollabActions?.onOpenFilePath).toBe(
      firstActions?.onOpenFilePath,
    );
    expect(spies.lastTeamCollabActions?.onOpenDiffPath).toBe(
      firstActions?.onOpenDiffPath,
    );
    expect(spies.lastTeamCollabActions?.onOpenChangesDrawer).toBe(
      firstActions?.onOpenChangesDrawer,
    );

    expect(secondPaneProps?.onPromoteToWorkflow).toBe(
      firstPaneProps?.onPromoteToWorkflow,
    );
    expect(secondPaneProps?.onApproveTeamGate).toBe(
      firstPaneProps?.onApproveTeamGate,
    );
    expect(secondPaneProps?.onRerunTeamUpstream).toBe(
      firstPaneProps?.onRerunTeamUpstream,
    );
    expect(secondPaneProps?.onRerunReviewWorkflow).toBe(
      firstPaneProps?.onRerunReviewWorkflow,
    );
    expect(secondPaneProps?.onToggleSidePanel).toBe(
      firstPaneProps?.onToggleSidePanel,
    );
    expect(secondPaneProps?.onCloseTransitionMenu).toBe(
      firstPaneProps?.onCloseTransitionMenu,
    );
    expect(secondPaneProps?.onToggleTransitionMenu).toBe(
      firstPaneProps?.onToggleTransitionMenu,
    );
    expect(secondPaneProps?.onTransitionAction).toBe(
      firstPaneProps?.onTransitionAction,
    );
    expect(secondPaneProps?.onTransitionMainAction).toBe(
      firstPaneProps?.onTransitionMainAction,
    );
    expect(secondPaneProps?.onOpenIssue).toBe(firstPaneProps?.onOpenIssue);
    expect(secondPaneProps?.linkedIssue).toBe(firstPaneProps?.linkedIssue);
    expect(secondDockProps?.onClose).toBe(firstDockProps?.onClose);
    expect(secondDockProps?.onOpenIssue).toBe(firstDockProps?.onOpenIssue);
    expect(secondDockProps?.onPromoteToWorkflow).toBeTypeOf("function");
    expect(secondDockProps?.onPromoteToWorkflow).toBe(
      firstDockProps?.onPromoteToWorkflow,
    );
    secondDockProps?.onPromoteToWorkflow?.();
    expect(onPromoteToWorkflow).toHaveBeenCalledTimes(1);
    expect(onPromoteToWorkflow).toHaveBeenLastCalledWith(-50);
    onPromoteToWorkflow.mockClear();
    expect(secondDockProps?.workspaceCache).toBe(
      firstDockProps?.workspaceCache,
    );
    expect(secondPaneProps?.onToggleActiveMemberTabDisplayMode).toBe(
      firstPaneProps?.onToggleActiveMemberTabDisplayMode,
    );

    // 验证回调执行语义与负 sessionId 提前返回
    act(() => {
      secondPaneProps?.onPromoteToWorkflow?.();
      secondPaneProps?.onApproveTeamGate?.();
      secondPaneProps?.onRerunTeamUpstream?.();
      secondPaneProps?.onRerunReviewWorkflow?.();
      secondPaneProps?.onOpenIssue?.(42);
      secondPaneProps?.onToggleSidePanel();
      secondPaneProps?.onToggleTransitionMenu?.();
      secondPaneProps?.onCloseTransitionMenu?.();
      firstActions?.onOpenChangesDrawer();
    });
    expect(onPromoteToWorkflow).toHaveBeenCalledWith(-50);
    expect(onApproveTeamGate).toHaveBeenCalledWith(-50);
    expect(onRerunTeamUpstream).toHaveBeenCalledWith(-50);
    expect(onRerunReviewWorkflow).toHaveBeenCalledWith(-50);
    expect(onOpenIssue).toHaveBeenCalledWith({
      issueId: 42,
      projectId: 7,
      sessionId: -50,
      restoreSidePanel: false,
      sidePanelTab: "changes",
    });

    // 关闭右侧栏，验证 onClose 回调有效
    act(() => {
      secondDockProps?.onClose?.();
    });
    expect(spies.lastDockProps?.isOpen).toBe(false);

    // 切到 member:501 tab 后，显式 toggle 回调保持 === 且正确传入 501
    act(() => {
      spies.lastAgentsPaneProps?.onSelectWorkspaceTab(-50, "member:501");
    });
    const memberToggleFirst =
      spies.lastAgentsPaneProps?.onToggleActiveMemberTabDisplayMode;
    expect(memberToggleFirst).toBeTypeOf("function");
    expect(spies.lastTeamCollabActions?.isActive).toBe(false);

    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={[hostUpdated, member]}
          emptyStateMessage="c"
          memberTabsBySessionId={memberTabsBySessionId}
          refreshSessions={refreshSessions}
          renderTeamCollabContent={renderTeamCollabContent}
          selectedSession={hostUpdated}
          setAllSessions={setAllSessions}
          onApproveTeamGate={onApproveTeamGate}
          onOpenIssue={onOpenIssue}
          onPromoteToWorkflow={onPromoteToWorkflow}
          onRerunReviewWorkflow={onRerunReviewWorkflow}
          onRerunTeamUpstream={onRerunTeamUpstream}
          onToggleActiveMemberTabDisplayMode={
            onToggleActiveMemberTabDisplayMode
          }
        />
      </I18nProvider>,
    );
    expect(spies.lastAgentsPaneProps?.onToggleActiveMemberTabDisplayMode).toBe(
      memberToggleFirst,
    );
    act(() => {
      memberToggleFirst?.();
    });
    expect(onToggleActiveMemberTabDisplayMode).toHaveBeenCalledWith(501);

    // 切回 session Tab 且选中真实 sessionId > 0，验证 onOpenChangesDrawer 切到 changes 并打开抽屉
    const realSession = makeAgentSession({
      sessionId: 88,
      projectId: 7,
      status: "running",
      title: "真实会话",
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={[realSession]}
          refreshSessions={refreshSessions}
          renderTeamCollabContent={renderTeamCollabContent}
          selectedSession={realSession}
          setAllSessions={setAllSessions}
        />
      </I18nProvider>,
    );
    expect(spies.lastAgentsPaneProps?.onPromoteToWorkflow).toBeUndefined();
    expect(spies.lastAgentsPaneProps?.onApproveTeamGate).toBeUndefined();
    expect(spies.lastAgentsPaneProps?.onRerunTeamUpstream).toBeUndefined();
    expect(spies.lastAgentsPaneProps?.onRerunReviewWorkflow).toBeUndefined();
    expect(spies.lastAgentsPaneProps?.onOpenIssue).toBeUndefined();
    expect(
      spies.lastAgentsPaneProps?.onToggleActiveMemberTabDisplayMode,
    ).toBeUndefined();

    act(() => {
      spies.lastTeamCollabActions?.onOpenChangesDrawer();
    });
    expect(spies.lastDockProps?.isOpen).toBe(true);
    expect(spies.lastDockProps?.effectiveSidePanelTab).toBe("changes");

    // 验证 onOpenFilePath / onOpenDiffPath 分别切换到 file 与 changes tab，且 selectedSession === null 时不调用 renderTeamCollabContent
    act(() => {
      spies.lastTeamCollabActions?.onOpenFilePath("src/a.ts", 501);
    });
    expect(spies.lastDockProps?.workspaceCache.activeWorkspaceTab).toBe("file");
    act(() => {
      spies.lastTeamCollabActions?.onOpenDiffPath("src/b.ts", null);
    });
    expect(spies.lastDockProps?.workspaceCache.activeWorkspaceTab).toBe(
      "changes",
    );

    // linkedIssue 复合门控隔离：issueId=null 但有 title；issueId 非空但 title=null
    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={[realSession]}
          refreshSessions={refreshSessions}
          renderTeamCollabContent={renderTeamCollabContent}
          selectedSession={makeAgentSession({
            sessionId: 91,
            projectId: 7,
            issueId: null,
            issueTitle: "孤立标题",
          })}
          setAllSessions={setAllSessions}
        />
      </I18nProvider>,
    );
    expect(spies.lastAgentsPaneProps?.linkedIssue).toBeNull();

    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={[realSession]}
          refreshSessions={refreshSessions}
          renderTeamCollabContent={renderTeamCollabContent}
          selectedSession={makeAgentSession({
            sessionId: 92,
            projectId: 7,
            issueId: 42,
            issueTitle: null,
          })}
          setAllSessions={setAllSessions}
        />
      </I18nProvider>,
    );
    expect(spies.lastAgentsPaneProps?.linkedIssue).toBeNull();

    const callsBeforeNull = spies.renderTeamCollabCalls;
    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={[realSession]}
          refreshSessions={refreshSessions}
          renderTeamCollabContent={renderTeamCollabContent}
          selectedSession={null}
          setAllSessions={setAllSessions}
        />
      </I18nProvider>,
    );
    expect(spies.renderTeamCollabCalls).toBe(callsBeforeNull);
    void user;
  });

  it("useSingleWindowSessionActions 在会话变更时零 render 期二次执行并保持未变条目 === 引用", () => {
    const s1 = makeAgentSession({
      sessionId: 1,
      projectId: 10,
      status: "running",
      isTurnRunning: false,
    });
    const s2 = makeAgentSession({
      sessionId: 2,
      projectId: 10,
      status: "running",
      isTurnRunning: false,
    });
    const emptyTabState = {
      activeWorkspaceTab: "session" as const,
      changeTab: null,
      fileTab: null,
      openSubagentIds: [] as string[],
    };
    const emptyRecord = {};
    let renderCount = 0;

    const { result, rerender } = renderHook(
      ({
        sessionsById,
        selectedSession,
      }: {
        sessionsById: ReadonlyMap<number, AgentSessionListItem>;
        selectedSession: AgentSessionListItem;
      }) => {
        renderCount += 1;
        const { messages } = useI18n();
        return useSingleWindowSessionActions({
          sessionsById,
          selectedSession,
          setAllSessions: vi.fn(),
          refreshSessions: vi.fn(async () => []),
          setIsTransitionMenuOpen: vi.fn(),
          showCommandErrorAlert: vi.fn(),
          messages,
          workspaceCacheVersion: 1,
          getWorkspaceTabState: () => emptyTabState,
          terminalPanelStateBySessionId: emptyRecord,
          browserTabsBySessionId: emptyRecord,
          clearToolTabsForSession: vi.fn(),
          clearSubagentsForSession: vi.fn(),
        });
      },
      {
        initialProps: {
          sessionsById: new Map([
            [1, s1],
            [2, s2],
          ]),
          selectedSession: s1,
        },
        wrapper: ({ children }) => (
          <I18nProvider fixedLocale="zh">{children}</I18nProvider>
        ),
      },
    );

    const rendersAfterMount = renderCount;
    expect(rendersAfterMount).toBe(2);

    const s1Updated = { ...s1, isTurnRunning: true };
    const beforeWs2 = result.current.sessionWorkspaces.find(
      (item) => item.sessionId === 2,
    );
    rerender({
      sessionsById: new Map([
        [1, s1Updated],
        [2, s2],
      ]),
      selectedSession: s1Updated,
    });
    expect(renderCount).toBe(rendersAfterMount + 1);
    expect(
      result.current.sessionWorkspaces.find((item) => item.sessionId === 2),
    ).toBe(beforeWs2);
  });

  it("useSingleWindowSessionActions 覆盖 projectId/terminals/browserLabel 变化重建与非 running 态 isTurnRunning 归一化", () => {
    const baseSession = makeAgentSession({
      sessionId: 1,
      projectId: 10,
      status: "running",
      isTurnRunning: false,
    });
    const emptyTabState = {
      activeWorkspaceTab: "session" as const,
      changeTab: null,
      fileTab: null,
      openSubagentIds: [] as string[],
    };
    const term1 = {
      terminalSessionId: 11,
      name: "term-a",
      workingDir: "/ws",
      launchCommand: "zsh",
    };
    const term2 = {
      terminalSessionId: 12,
      name: "term-b",
      workingDir: "/ws",
      launchCommand: "zsh",
    };
    const sharedBrowserTabs = { 1: [{ id: 1 }, { id: 2 }] };
    const sharedTerminals1 = {
      1: {
        activeTerminalSessionId: 11,
        closingTerminalSessionIds: [],
        errorMessage: null,
        height: 200,
        isCreating: false,
        isMaximized: false,
        terminals: [term1],
      },
    };
    const sharedTerminals2 = {
      1: {
        ...sharedTerminals1[1],
        activeTerminalSessionId: 12,
        terminals: [term2],
      },
    };
    const makeMessages = (browserLabel: string) =>
      ({
        agentsFeature: {
          browserTool: browserLabel,
          browserToolWithIndex: (index: number) => `${browserLabel} ${index}`,
        },
        toast: { deleteSuccess: "ok", deleteFailed: "fail" },
      }) as never;
    const messagesZh = makeMessages("浏览器");
    const messagesEn = makeMessages("Browser");

    const { result, rerender } = renderHook(
      ({
        session,
        terminals,
        messages,
      }: {
        session: AgentSessionListItem;
        terminals: typeof sharedTerminals1;
        messages: ReturnType<typeof makeMessages>;
      }) =>
        useSingleWindowSessionActions({
          sessionsById: new Map([[1, session]]),
          selectedSession: session,
          setAllSessions: vi.fn(),
          refreshSessions: vi.fn(async () => []),
          setIsTransitionMenuOpen: vi.fn(),
          showCommandErrorAlert: vi.fn(),
          messages,
          workspaceCacheVersion: 1,
          getWorkspaceTabState: () => emptyTabState,
          terminalPanelStateBySessionId: terminals,
          browserTabsBySessionId: sharedBrowserTabs,
          clearToolTabsForSession: vi.fn(),
          clearSubagentsForSession: vi.fn(),
        }),
      {
        initialProps: {
          session: baseSession,
          terminals: sharedTerminals1,
          messages: messagesZh,
        },
        wrapper: ({ children }) => (
          <I18nProvider fixedLocale="zh">{children}</I18nProvider>
        ),
      },
    );

    const initialToolTabs = result.current.sessionWorkspaces[0].toolTabs;
    expect(initialToolTabs[0]?.label).toBe("term-a");
    expect(initialToolTabs[1]?.label).toBe("浏览器");

    // 1. projectId 改变 -> toolTabs 必须重建
    rerender({
      session: { ...baseSession, projectId: 20 },
      terminals: sharedTerminals1,
      messages: messagesZh,
    });
    const afterProjectTabs = result.current.sessionWorkspaces[0].toolTabs;
    expect(afterProjectTabs).not.toBe(initialToolTabs);

    // 2. terminals 改变 -> toolTabs 必须重建
    rerender({
      session: { ...baseSession, projectId: 20 },
      terminals: sharedTerminals2,
      messages: messagesZh,
    });
    const afterTerminalTabs = result.current.sessionWorkspaces[0].toolTabs;
    expect(afterTerminalTabs).not.toBe(afterProjectTabs);
    expect(afterTerminalTabs[0]?.label).toBe("term-b");

    // 3. browserTabs 引用不变但 label 文案改变 -> toolTabs 必须重建
    rerender({
      session: { ...baseSession, projectId: 20 },
      terminals: sharedTerminals2,
      messages: messagesEn,
    });
    const afterLabelTabs = result.current.sessionWorkspaces[0].toolTabs;
    expect(afterLabelTabs).not.toBe(afterTerminalTabs);
    expect(afterLabelTabs[1]?.label).toBe("Browser");
    expect(afterLabelTabs[2]?.label).toBe("Browser 2");

    // 4. 非 running 态但 isTurnRunning=true -> 归一化为 false
    rerender({
      session: {
        ...baseSession,
        projectId: 20,
        status: "closed",
        isTurnRunning: true,
      },
      terminals: sharedTerminals2,
      messages: messagesEn,
    });
    expect(result.current.sessionWorkspaces[0].isTurnRunning).toBe(false);
  });

  it("useSingleWindowSessionsPaneCallbacks 覆盖删除确认、自动切换成员模式、transition ref 最新闭包与成员 Tab 关闭分支", async () => {
    const switchMock = vi.mocked(switchAgentSessionDisplayMode);
    switchMock.mockClear();
    const targetSession = makeAgentSession({
      sessionId: 501,
      projectId: 7,
      status: "running",
    });
    const setDeleteTargetSession = vi.fn();
    const executeDeleteSession = vi.fn().mockResolvedValue(undefined);
    const closeTab = vi.fn();
    const onCloseMemberTab = vi.fn();
    const refreshSessions = vi.fn().mockResolvedValue([]);
    const showCommandErrorAlert = vi.fn();
    const transitionA = vi.fn().mockResolvedValue(undefined);
    const transitionB = vi.fn().mockResolvedValue(undefined);
    const mainA = vi.fn().mockResolvedValue(undefined);
    const mainB = vi.fn().mockResolvedValue(undefined);

    const capturedActions: TeamCollabWorkspaceActions[] = [];
    const renderTeamCollabContent = vi.fn(
      (actions: TeamCollabWorkspaceActions) => {
        capturedActions.push(actions);
        return <div data-testid="tc-node" />;
      },
    );
    const onOpenIssue = vi.fn();

    const { result, rerender } = renderHook(
      ({
        currentSessionId,
        deleteTarget,
        onTransition,
        onTransitionMain,
        targetMember,
        isActivityVisible,
        activeWorkspaceTab,
      }: {
        currentSessionId: number | null;
        deleteTarget: AgentSessionListItem | null;
        onTransition: typeof transitionA;
        onTransitionMain: typeof mainA;
        targetMember: AgentSessionListItem | null;
        isActivityVisible: boolean;
        activeWorkspaceTab: "session" | "changes";
      }) =>
        useSingleWindowSessionsPaneCallbacks({
          hasSelectedSession: true,
          activeProjectId: 7,
          currentSessionId,
          isActivityVisible,
          activeWorkspaceTab,
          isSessionSidePanelOpen: false,
          effectiveSidePanelTab: "changes",
          setIsSidePanelOpen: vi.fn(),
          setIsTransitionMenuOpen: vi.fn(),
          openFilePathForSession: vi.fn(),
          openChangePathForSession: vi.fn(),
          setSidePanelTab: vi.fn(),
          handleTransitionAction: onTransition,
          handleTransitionMainAction: onTransitionMain,
          rawTeamCollabContent: <div data-testid="raw-tc" />,
          renderTeamCollabContent,
          onOpenIssue,
          activeMemberId: null,
          targetMember,
          closeTab,
          onCloseMemberTab,
          refreshSessions,
          showCommandErrorAlert,
          deleteTargetSession: deleteTarget,
          setDeleteTargetSession,
          executeDeleteSession,
        }),
      {
        initialProps: {
          currentSessionId: null as number | null,
          deleteTarget: null as AgentSessionListItem | null,
          onTransition: transitionA,
          onTransitionMain: mainA,
          targetMember: makeAgentSession({ sessionId: -1, projectId: 7 }),
          isActivityVisible: false,
          activeWorkspaceTab: "session" as "session" | "changes",
        },
      },
    );

    // currentSessionId === null 时即使传入 onOpenIssue 仍返回 undefined；isActivityVisible=false 时 isActive=false
    expect(result.current.handleOpenIssueForSelectedSession).toBeUndefined();
    expect(capturedActions[capturedActions.length - 1]?.isActive).toBe(false);

    const firstTransition = result.current.paneCallbacks.onTransitionAction;
    const firstMain = result.current.paneCallbacks.onTransitionMainAction;

    // deleteTargetSession 为 null 与 openChange(true/false)
    act(() => {
      result.current.handleDeleteStandaloneOpenChange(true);
    });
    expect(setDeleteTargetSession).not.toHaveBeenCalled();
    act(() => {
      result.current.handleDeleteStandaloneOpenChange(false);
    });
    expect(setDeleteTargetSession).toHaveBeenCalledWith(null);
    act(() => {
      result.current.handleConfirmDeleteStandalone(true);
    });
    expect(executeDeleteSession).not.toHaveBeenCalled();

    // closeTab: 非 member 与 member 分支
    act(() => {
      result.current.handleClosePaneWorkspaceTab(10, "changes");
      result.current.handleClosePaneWorkspaceTab(10, "member:501");
    });
    expect(onCloseMemberTab).toHaveBeenCalledTimes(1);
    expect(onCloseMemberTab).toHaveBeenCalledWith(10, 501);

    // 负数 member sessionId 提前返回
    await act(async () => {
      result.current.handleToggleActiveMemberTabDisplayMode?.();
      await Promise.resolve();
    });
    expect(switchMock).not.toHaveBeenCalled();

    // 切换为真实 targetMember 与新 deleteTarget / 新 transition 闭包
    rerender({
      currentSessionId: 10,
      deleteTarget: targetSession,
      onTransition: transitionB,
      onTransitionMain: mainB,
      targetMember: targetSession,
      isActivityVisible: true,
      activeWorkspaceTab: "changes",
    });
    expect(result.current.handleOpenIssueForSelectedSession).toBeTypeOf(
      "function",
    );
    expect(capturedActions[capturedActions.length - 1]?.isActive).toBe(false);
    expect(result.current.paneCallbacks.onTransitionAction).toBe(
      firstTransition,
    );
    expect(result.current.paneCallbacks.onTransitionMainAction).toBe(firstMain);

    act(() => {
      result.current.paneCallbacks.onTransitionAction("review");
      result.current.paneCallbacks.onTransitionMainAction("done");
    });
    expect(transitionA).not.toHaveBeenCalled();
    expect(transitionB).toHaveBeenCalledWith("review");
    expect(mainA).not.toHaveBeenCalled();
    expect(mainB).toHaveBeenCalledWith("done");

    act(() => {
      result.current.handleConfirmDeleteStandalone(false);
    });
    expect(executeDeleteSession).toHaveBeenCalledWith(targetSession, false);

    // 并发防重入与失败提示分支
    let resolveSwitch!: (
      value: Awaited<ReturnType<typeof switchAgentSessionDisplayMode>>,
    ) => void;
    switchMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSwitch = resolve;
        }),
    );
    act(() => {
      result.current.handleToggleActiveMemberTabDisplayMode?.();
      result.current.handleToggleActiveMemberTabDisplayMode?.();
    });
    expect(switchMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveSwitch(
        undefined as unknown as Awaited<
          ReturnType<typeof switchAgentSessionDisplayMode>
        >,
      );
      await Promise.resolve();
    });
    expect(refreshSessions).toHaveBeenCalledTimes(1);

    switchMock.mockRejectedValueOnce(new Error("switch boom"));
    await act(async () => {
      result.current.handleToggleActiveMemberTabDisplayMode?.();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(showCommandErrorAlert).toHaveBeenCalledTimes(1);
  });
});
