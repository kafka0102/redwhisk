import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import * as managedSkillCommands from "../../../shared/agent-skills/managed-skill-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import { createInitialState } from "../message-stream/message-stream-reducer";
import type { MessageStreamState } from "../message-stream/message-stream-types";
import type { SubagentDisplayItem } from "../message-stream/subagent-roster";
import { AgentsSessionPane } from "../session-pane/agents-session-pane";
import { AgentSessionView } from "../session-pane/agent-session-view";
import { JsonSessionWorkspaceHost } from "../session-pane/json-session-workspace-host";
import {
  SessionWorkspacePane,
  type SessionWorkspaceEntry,
} from "../session-pane/session-workspace-pane";
import { useSessionSubagentsState } from "../session-pane/use-session-subagents-state";
import type { TeamMemberCardItem } from "../session-side-panel/session-team-members-panel";
import type { SessionWorkspaceSubagentTab } from "../session-workspace/session-workspace-tabs";
import {
  makeMemberWorkspaceTab,
  makeTeamSubagentKey,
  toSubagentWorkspaceTab,
  type SessionSidePanelTab,
  type SessionWorkspaceTabKind,
} from "../session-workspace/session-workspace-types";
import { clearSessionWorkspaceCacheForTest } from "../session-workspace/use-session-workspace-cache";
import { clearSessionToolTabsCacheForTest } from "../use-session-tool-tabs";
import { TeamCollabFeedRow } from "../workflow-run/team-collab/team-collab-feed-row";
import { TeamCollabLiveSlotBody } from "../workflow-run/team-collab/team-collab-live-slot-body";
import { TeamCollabMemberCard } from "../workflow-run/team-collab/team-collab-member-card";
import type { TeamCollabMemberSlotItem } from "../workflow-run/team-collab/team-collab-types";
import { useWorkflowBridgeActions } from "../workflow-run/use-workflow-bridge-actions";
import { SingleWindowSessionsPane } from "./single-window-sessions-pane";
import type { TeamCollabWorkspaceActions } from "./single-window-sessions-pane-props";
import { useTeamSubagentWorkspace } from "./use-team-subagent-workspace";

const streamStateRef = vi.hoisted(() => ({
  bySessionId: {} as Record<number, MessageStreamState>,
  useStreamSpy: vi.fn(),
}));

vi.mock("../../../shared/paths/use-home-path", () => ({
  useHomePath: () => "/Users/tester",
}));

vi.mock("../message-stream/use-agent-message-stream", () => ({
  useAgentMessageStream: (args: {
    projectId: number;
    sessionId: number;
    readOnly: boolean;
    isActive?: boolean;
  }) => {
    streamStateRef.useStreamSpy(args);
    return {
      state: streamStateRef.bySessionId[args.sessionId] ?? createInitialState(),
      dispatch: vi.fn(),
    };
  },
}));

vi.mock("../message-stream/use-expand-timeline-entry", () => ({
  useExpandTimelineEntry: () => vi.fn(),
}));

vi.mock("../composer/agent-composer", () => ({
  AgentComposer: () => <div data-testid="mock-composer" />,
}));

vi.mock("../message-stream/agent-message-stream", () => ({
  AgentMessageStreamView: ({
    subagents,
  }: {
    subagents?: SubagentDisplayItem[];
  }) => (
    <div
      data-subagent-ids={(subagents ?? []).map((s) => s.subagentId).join(",")}
      data-testid="mock-message-stream"
    />
  ),
}));

vi.mock("../session-pane/agent-tui-session-view", () => ({
  AgentTuiSessionView: () => <div data-testid="mock-tui-view" />,
}));

vi.mock("../session-pane/agent-tui-archive-markdown-view", () => ({
  AgentTuiArchiveMarkdownView: () => <div data-testid="mock-tui-archive" />,
}));

vi.mock("../../issues/issue-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../issues/issue-commands")>();
  return {
    ...actual,
    listIssues: vi.fn().mockResolvedValue({ issues: [] }),
  };
});

const bridgeLazySpy = vi.hoisted(() => ({
  overviewSpy: vi.fn(),
  memberHostSpy: vi.fn(),
}));

vi.mock("../workflow-run/workflow-bridge-lazy-views", () => ({
  TeamCollabOverviewPanel: (props: Record<string, unknown>) => {
    bridgeLazySpy.overviewSpy(props);
    return <div data-testid="mock-bridge-overview" />;
  },
  WorkflowMemberTabHost: (props: Record<string, unknown>) => {
    bridgeLazySpy.memberHostSpy(props);
    return <div data-testid="mock-bridge-member-host" />;
  },
}));

vi.mock("../session-workspace/session-workspace-commands", () => ({
  CODE_WORKSPACE_ROOTS_UPDATED_EVENT: "code-workspace-roots-updated",
  COMMIT_HISTORY_PAGE_SIZE: 50,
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
    signature: "tree-empty",
    entries: [],
  }),
  listCodeWorkspaceRoots: vi.fn().mockResolvedValue({ roots: [] }),
  readProjectWorktreeDiff: vi.fn(),
  readProjectWorktreeFile: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => undefined),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: vi.fn().mockResolvedValue(true),
    onFocusChanged: () => Promise.resolve(() => undefined),
  }),
}));

function makeSubagentItem(
  overrides: Partial<SubagentDisplayItem> = {},
): SubagentDisplayItem {
  return {
    subagentId: "sub-1",
    title: "Codebase Scanner",
    status: "running",
    isRunning: true,
    latestSummary: "扫描中",
    lastActivityOrder: 1,
    endedOrder: null,
    startedAtMs: 1_700_000_000_000,
    endedAtMs: null,
    ordinal: 1,
    ...overrides,
  };
}

function makeWorkspaceEntry(
  overrides: Partial<SessionWorkspaceEntry> = {},
): SessionWorkspaceEntry {
  return {
    sessionId: 100,
    projectId: 7,
    agentType: "claude",
    agentProfileName: "Anchor",
    sessionStatus: "running",
    issueStatus: "running",
    isTurnRunning: false,
    displayMode: "json",
    logPath: "/tmp/runtime/100.log",
    runtimeLogPath: null,
    activeWorkspaceTab: "session",
    changeTab: null,
    fileTab: null,
    openSubagentIds: [],
    toolTabs: [],
    workspacePath: "/repo/wt",
    ...overrides,
  };
}

function makeRunningJsonSlot(
  sessionId: number | null = 501,
): TeamCollabMemberSlotItem {
  return {
    kind: "member_slot",
    id: `slot-${sessionId ?? "none"}`,
    nodeId: "node-1",
    attempt: 1,
    isLatestAttempt: true,
    phase: "streaming",
    sessionId,
    displayMode: "json",
    node: {
      id: 1,
      runId: 10,
      nodeId: "node-1",
      nodeOrder: 0,
      name: "实现阶段",
      nodeType: "agent",
      status: "running",
      attempt: 1,
      sessionId,
    },
    parsedGateResult: {
      artifacts: [],
      findings: [],
      actionRequired: null,
    },
    embeddedSteers: [],
    pendingSteers: [],
  } as unknown as TeamCollabMemberSlotItem;
}

describe("小队模式 Subagent 上报、过滤与跨会话 Tab 集成", () => {
  beforeEach(() => {
    clearSessionWorkspaceCacheForTest();
    clearSessionToolTabsCacheForTest();
    streamStateRef.bySessionId = {};
    streamStateRef.useStreamSpy.mockClear();
    vi.restoreAllMocks();
    vi.spyOn(
      managedSkillCommands,
      "listSessionSkillReceipts",
    ).mockResolvedValue({ receipts: [] });
  });

  it("AgentSessionView 仅在 sessionId > 0 时上报 sortedSubagents", () => {
    const onSessionSubagentsChange = vi.fn();
    const state: MessageStreamState = {
      ...createInitialState(),
      isInitialized: true,
      turnStatus: "running",
      subagents: [
        {
          id: "sub-a",
          title: "Scout",
          prompt: "scan",
          live: true,
          ended: false,
          latestSummary: "working",
          lastActivityOrder: 1,
          startedAtMs: 1000,
          endedAtMs: null,
        },
      ],
    };

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <AgentSessionView
          agentType="claude"
          projectId={1}
          sessionId={501}
          stream={{ state, dispatch: vi.fn() }}
          onSessionSubagentsChange={onSessionSubagentsChange}
        />
      </I18nProvider>,
    );

    expect(onSessionSubagentsChange).toHaveBeenCalledWith(
      501,
      expect.arrayContaining([
        expect.objectContaining({
          subagentId: "sub-a",
          title: "Scout",
          status: "running",
        }),
      ]),
    );

    onSessionSubagentsChange.mockClear();
    rerender(
      <I18nProvider fixedLocale="zh">
        <AgentSessionView
          agentType="claude"
          projectId={1}
          sessionId={0}
          stream={{ state, dispatch: vi.fn() }}
          onSessionSubagentsChange={onSessionSubagentsChange}
        />
      </I18nProvider>,
    );
    expect(onSessionSubagentsChange).not.toHaveBeenCalled();
  });

  it("TeamCollabLiveSlotBody 流式 JSON 上报 sortedSubagents，卸载时不清空缓存且兼容 subagents 缺省", () => {
    const onSessionSubagentsChange = vi.fn();
    streamStateRef.bySessionId[501] = {
      ...createInitialState(),
      isInitialized: true,
      turnStatus: "running",
      subagents: [
        {
          id: "sub-live",
          title: "Planner",
          prompt: "plan",
          live: true,
          ended: false,
          latestSummary: "thinking",
          lastActivityOrder: 2,
          startedAtMs: 2000,
          endedAtMs: null,
        },
      ],
    };

    const { unmount } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabLiveSlotBody
          projectId={1}
          slot={makeRunningJsonSlot(501)}
          onSessionSubagentsChange={onSessionSubagentsChange}
        />
      </I18nProvider>,
    );

    expect(onSessionSubagentsChange).toHaveBeenCalledWith(
      501,
      expect.arrayContaining([
        expect.objectContaining({
          subagentId: "sub-live",
          title: "Planner",
          status: "running",
        }),
      ]),
    );

    onSessionSubagentsChange.mockClear();
    unmount();
    expect(onSessionSubagentsChange).not.toHaveBeenCalled();

    streamStateRef.bySessionId[502] = {
      ...createInitialState(),
      isInitialized: true,
      subagents: undefined as unknown as MessageStreamState["subagents"],
    };
    const onEmptyReport = vi.fn();
    render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabLiveSlotBody
          projectId={1}
          slot={makeRunningJsonSlot(502)}
          onSessionSubagentsChange={onEmptyReport}
        />
      </I18nProvider>,
    );
    expect(onEmptyReport).toHaveBeenCalledWith(502, []);
  });

  it("TeamCollabFeedRow -> TeamCollabMemberCard -> TeamCollabLiveSlotBody 透传 onSessionSubagentsChange", () => {
    const onSessionSubagentsChange = vi.fn();
    const onCardReport = vi.fn();
    streamStateRef.bySessionId[503] = {
      ...createInitialState(),
      isInitialized: true,
      turnStatus: "running",
      subagents: [
        {
          id: "sub-chain",
          title: "Chain Worker",
          prompt: "work",
          live: true,
          ended: false,
          latestSummary: "running",
          lastActivityOrder: 1,
          startedAtMs: 1000,
          endedAtMs: null,
        },
      ],
    };

    render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabMemberCard
          projectId={1}
          slot={makeRunningJsonSlot(503)}
          onSessionSubagentsChange={onCardReport}
        />
        <TeamCollabFeedRow
          isActiveMember={false}
          isExpanded={false}
          isJustSettled={false}
          isSubmittingRevision={false}
          item={makeRunningJsonSlot(503)}
          pendingNodeId={null}
          projectId={1}
          revisionErrorMessage={null}
          onApproveRevision={vi.fn()}
          onLiveActivityChange={vi.fn()}
          onRejectRevision={vi.fn()}
          onRetryFoldTrace={vi.fn()}
          onSessionSubagentsChange={onSessionSubagentsChange}
          onToggleFold={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(onCardReport).toHaveBeenCalledWith(
      503,
      expect.arrayContaining([
        expect.objectContaining({ subagentId: "sub-chain" }),
      ]),
    );
    expect(onSessionSubagentsChange).toHaveBeenCalledWith(
      503,
      expect.arrayContaining([
        expect.objectContaining({ subagentId: "sub-chain" }),
      ]),
    );
  });

  it("useSessionSubagentsState 支持 targetSessionId 覆盖（含 null）并导出 subagentsBySessionId", () => {
    const { result, rerender } = renderHook(
      (props: { targetSessionId?: number | null }) =>
        useSessionSubagentsState({
          currentSessionId: 100,
          targetSessionId: props.targetSessionId,
          activeWorkspaceTab: "session",
          sidePanelTab: "subagent",
          openSubagentTabForSession: vi.fn(),
          hasTeamAgentsPanel: true,
        }),
      { initialProps: { targetSessionId: 501 as number | null | undefined } },
    );

    act(() => {
      result.current.handleSessionSubagentsChange(100, [
        makeSubagentItem({ subagentId: "anchor-sub" }),
      ]);
      result.current.handleSessionSubagentsChange(501, [
        makeSubagentItem({ subagentId: "member-sub" }),
      ]);
    });

    expect(result.current.subagentsBySessionId[501]?.[0]?.subagentId).toBe(
      "member-sub",
    );
    expect(result.current.activeSubagents.map((s) => s.subagentId)).toEqual([
      "member-sub",
    ]);

    rerender({ targetSessionId: null });
    expect(result.current.activeSubagents).toEqual([]);
    expect(result.current.effectiveSidePanelTab).toBe("members");

    rerender({ targetSessionId: undefined });
    expect(result.current.activeSubagents.map((s) => s.subagentId)).toEqual([
      "anchor-sub",
    ]);
  });

  it("JsonSessionWorkspaceHost 过滤跨会话键避免误渲染未找到，并合并 extraSubagentTabs", () => {
    const crossKey = makeTeamSubagentKey(501, "sub-1");
    const extraTab: SessionWorkspaceSubagentTab = {
      id: toSubagentWorkspaceTab(crossKey),
      subagentId: crossKey,
      label: "Member Sub",
      status: "running",
      isRunning: true,
      content: <div data-testid="extra-team-subagent-content" />,
    };

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <JsonSessionWorkspaceHost
          completed={false}
          extraSubagentTabs={[extraTab]}
          isCurrent
          projectId={7}
          workspace={makeWorkspaceEntry({
            openSubagentIds: [crossKey],
            activeWorkspaceTab: toSubagentWorkspaceTab(crossKey),
          })}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      screen.getByTestId("extra-team-subagent-content"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/未找到/)).not.toBeInTheDocument();

    // 同时包含自有 subagent 与跨会话 subagent 时，两者共存
    rerender(
      <I18nProvider fixedLocale="zh">
        <JsonSessionWorkspaceHost
          completed={false}
          extraSubagentTabs={[extraTab]}
          isCurrent
          projectId={7}
          workspace={makeWorkspaceEntry({
            openSubagentIds: ["own-sub", crossKey],
            activeWorkspaceTab: toSubagentWorkspaceTab("own-sub"),
          })}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getByRole("tab", { name: /own-sub/ })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Member Sub/ })).toBeInTheDocument();
  });

  it("SessionWorkspacePane 在合成 -run.id 与 TUI 宿主下透传 extraSubagentTabs", () => {
    const crossKey = makeTeamSubagentKey(501, "sub-1");
    const extraTab: SessionWorkspaceSubagentTab = {
      id: toSubagentWorkspaceTab(crossKey),
      subagentId: crossKey,
      label: "Team Sub",
      status: "running",
      isRunning: true,
      content: <div data-testid="synthetic-or-tui-sub" />,
    };

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <SessionWorkspacePane
          extraSubagentTabs={[extraTab]}
          isCurrent
          projectId={7}
          workspace={makeWorkspaceEntry({
            sessionId: -10,
            activeWorkspaceTab: toSubagentWorkspaceTab(crossKey),
          })}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByTestId("synthetic-or-tui-sub")).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionWorkspacePane
          extraSubagentTabs={[extraTab]}
          isCurrent
          projectId={7}
          workspace={makeWorkspaceEntry({
            sessionId: 100,
            displayMode: "tui",
            activeWorkspaceTab: toSubagentWorkspaceTab(crossKey),
          })}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByTestId("synthetic-or-tui-sub")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Team Sub/ })).toBeInTheDocument();
    // 省略 extraSubagentTabs 时合成与 TUI 分支安全回退空数组
    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionWorkspacePane
          isCurrent
          projectId={7}
          workspace={makeWorkspaceEntry({ sessionId: -10 })}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.queryByTestId("synthetic-or-tui-sub")).toBeNull();

    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionWorkspacePane
          isCurrent
          projectId={7}
          workspace={makeWorkspaceEntry({
            sessionId: 100,
            displayMode: "tui",
          })}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.queryByTestId("synthetic-or-tui-sub")).toBeNull();
  });

  it("SessionWorkspacePane 在 JSON 分支正 sessionId 透传 extraSubagentTabs", () => {
    const crossKey = makeTeamSubagentKey(501, "sub-1");
    const extraTab: SessionWorkspaceSubagentTab = {
      id: toSubagentWorkspaceTab(crossKey),
      subagentId: crossKey,
      label: "Json Team Sub",
      status: "running",
      isRunning: true,
      content: <div data-testid="json-extra-sub" />,
    };

    render(
      <I18nProvider fixedLocale="zh">
        <SessionWorkspacePane
          extraSubagentTabs={[extraTab]}
          isCurrent
          projectId={7}
          workspace={makeWorkspaceEntry({
            sessionId: 501,
            displayMode: "json",
            activeWorkspaceTab: toSubagentWorkspaceTab(crossKey),
          })}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getByTestId("json-extra-sub")).toBeInTheDocument();
    expect(
      screen.getByRole("tab", { name: /Json Team Sub/ }),
    ).toBeInTheDocument();
  });

  it("AgentsSessionPane 多缓存会话下仅向当前会话透传 extraSubagentTabs", () => {
    const crossKey = makeTeamSubagentKey(501, "sub-1");
    const extraTab: SessionWorkspaceSubagentTab = {
      id: toSubagentWorkspaceTab(crossKey),
      subagentId: crossKey,
      label: "Current Only Sub",
      status: "running",
      isRunning: true,
      content: <div data-testid="current-only-extra-sub" />,
    };
    const selectedSession = makeAgentSession({
      sessionId: 501,
      projectId: 7,
      title: "当前会话",
      status: "running",
    });

    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <AgentsSessionPane
          cachedSessionIds={[501, 502]}
          canRenderTransitionButton={false}
          canRenderTransitionMenu={false}
          extraSubagentTabs={[extraTab]}
          isDeletingSession={false}
          isRenamingSessionTitle={false}
          isSidePanelOpen={false}
          isTransitionPending={false}
          linkedIssue={null}
          projectId={7}
          selectedSession={selectedSession}
          sessionWorkspaces={[
            makeWorkspaceEntry({
              sessionId: 501,
              activeWorkspaceTab: toSubagentWorkspaceTab(crossKey),
            }),
            makeWorkspaceEntry({
              sessionId: 502,
              activeWorkspaceTab: toSubagentWorkspaceTab(crossKey),
            }),
          ]}
          transitionButtonLabel={null}
          transitionMenuOptions={[]}
          transitionPhase={null}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onDeleteSession={vi.fn()}
          onOpenFilePath={vi.fn()}
          onRenameSessionTitle={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
          onToggleSidePanel={vi.fn()}
          onTransitionAction={vi.fn()}
          onTransitionMainAction={vi.fn()}
        />
      </I18nProvider>,
    );

    const hosts = container.querySelectorAll<HTMLElement>(
      ".session-workspace-host",
    );
    expect(hosts).toHaveLength(2);
    expect(
      within(hosts[0]).getByTestId("current-only-extra-sub"),
    ).toBeInTheDocument();
    expect(
      within(hosts[0]).getByRole("tab", { name: /Current Only Sub/ }),
    ).toBeInTheDocument();
    expect(within(hosts[1]).queryByTestId("current-only-extra-sub")).toBeNull();
    expect(
      within(hosts[1]).queryByRole("tab", {
        name: /Current Only Sub/,
        hidden: true,
      }),
    ).toBeNull();
  });

  it("JsonSessionWorkspaceHost 在无 extraSubagentTabs 且仅含跨会话键时安全返回空标签列表", () => {
    const crossKey = makeTeamSubagentKey(501, "sub-1");
    render(
      <I18nProvider fixedLocale="zh">
        <JsonSessionWorkspaceHost
          completed={false}
          isCurrent
          projectId={7}
          workspace={makeWorkspaceEntry({
            openSubagentIds: [crossKey],
            activeWorkspaceTab: "session",
          })}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.queryByRole("tab", { name: /sub-1/ })).toBeNull();
    expect(screen.queryByText(/未找到/)).toBeNull();
  });

  it("useTeamSubagentWorkspace 覆盖空会话守卫、非跨会话键过滤、缺失源会话回退及 requestedMemberTab", () => {
    const openSubagentTabForSession = vi.fn();
    const selectWorkspaceTabForSession = vi.fn();
    const openFilePathForSession = vi.fn();
    const onOpenMemberTab = vi.fn();
    const t = ((key: string) => key) as unknown as Parameters<
      typeof useTeamSubagentWorkspace
    >[0]["t"];
    const baseCache: Parameters<
      typeof useTeamSubagentWorkspace
    >[0]["workspaceCache"] = {
      activeWorkspaceTab: "session" as SessionWorkspaceTabKind,
      sidePanelTab: "subagent" as SessionSidePanelTab,
      openSubagentIds: [] as string[],
      openSubagentTabForSession,
      selectWorkspaceTabForSession,
      openFilePathForSession,
    };

    const { result, rerender } = renderHook<
      ReturnType<typeof useTeamSubagentWorkspace>,
      Partial<Parameters<typeof useTeamSubagentWorkspace>[0]>
    >(
      (props) =>
        useTeamSubagentWorkspace({
          isTeamMode: true,
          currentSessionId: null,
          sessionsById: new Map(),
          isActivityVisible: true,
          explicitSwitchLabel: undefined,
          workspaceCache: baseCache,
          t,
          ...props,
        }),
      {
        initialProps: {
          workspaceCache: {
            ...baseCache,
            openSubagentIds: [makeTeamSubagentKey(501, "sub-1")],
          },
        },
      },
    );

    // currentSessionId === null：所有回调均安全早退，extraSubagentTabs 仍为空
    act(() => {
      result.current.handleOpenDrawerSubagentTab("sub-1");
      result.current.handleOpenDockMemberTab({
        nodeId: "n1",
        name: "N1",
        status: "running",
        sessionId: 501,
      });
    });
    expect(openSubagentTabForSession).not.toHaveBeenCalled();
    expect(selectWorkspaceTabForSession).not.toHaveBeenCalled();
    expect(result.current.extraSubagentTabs).toEqual([]);

    // 非小队模式：即使存在跨会话键，也不生成 extraSubagentTabs 或激活 activeSubagentTarget
    let nonTeamActiveSubagent: string | null | undefined;
    rerender({
      isTeamMode: false,
      currentSessionId: 100,
      workspaceCache: {
        ...baseCache,
        activeWorkspaceTab: toSubagentWorkspaceTab(
          makeTeamSubagentKey(501, "sub-1"),
        ),
        openSubagentIds: [makeTeamSubagentKey(501, "sub-1")],
      },
      memberTabsBySessionId: {
        [100]: [
          {
            id: makeMemberWorkspaceTab(501),
            sessionId: 501,
            label: "M501",
            status: "running",
            content: null,
          },
        ],
      },
      renderMemberTabContent: (_sid, ctx) => {
        nonTeamActiveSubagent = ctx.activeSubagentId;
        return null;
      },
    });
    expect(result.current.extraSubagentTabs).toEqual([]);
    expect(nonTeamActiveSubagent).toBeNull();

    // 小队模式停在 member:0（targetSessionId === 0）：handleOpenDrawerSubagentTab 不打开
    rerender({
      isTeamMode: true,
      currentSessionId: -10,
      workspaceCache: {
        ...baseCache,
        activeWorkspaceTab: "member:0",
      },
    });
    act(() => {
      result.current.handleOpenDrawerSubagentTab("sub-1");
    });
    expect(openSubagentTabForSession).not.toHaveBeenCalled();

    // 小队模式无运行中成员（targetSessionId === null）：handleOpenDrawerSubagentTab 不打开
    rerender({
      currentSessionId: -10,
      teamMembers: [
        { nodeId: "n1", name: "N1", status: "succeeded", sessionId: 501 },
      ],
      requestedMemberTab: {
        displaySessionId: -10,
        memberSessionId: 501,
        seq: 1,
      },
      onOpenMemberTab,
    });
    expect(selectWorkspaceTabForSession).toHaveBeenCalledWith(
      -10,
      "member:501",
    );
    act(() => {
      result.current.handleOpenDrawerSubagentTab("sub-1");
      result.current.handleOpenDockMemberTab({
        nodeId: "n2",
        name: "N2",
        status: "pending",
        sessionId: null,
      });
    });
    expect(openSubagentTabForSession).not.toHaveBeenCalled();
    expect(onOpenMemberTab).not.toHaveBeenCalled();

    // handleOpenDockMemberTab 正常打开成员 Tab，且 memberTab context.onOpenSubagentTab 编码跨会话键
    let capturedMemberOpenSub:
      | ((sourceSessionId: number, subagentId: string) => void)
      | undefined;
    rerender({
      currentSessionId: -10,
      onOpenMemberTab,
      memberTabsBySessionId: {
        [-10]: [
          {
            id: makeMemberWorkspaceTab(501),
            sessionId: 501,
            label: "M501",
            status: "running",
            content: null,
          },
        ],
      },
      renderMemberTabContent: (_sid, ctx) => {
        capturedMemberOpenSub = ctx.onOpenSubagentTab;
        return null;
      },
    });
    act(() => {
      capturedMemberOpenSub?.(501, "sub-from-member");
      result.current.handleOpenDockMemberTab({
        nodeId: "n1",
        name: "N1",
        status: "running",
        sessionId: 501,
      });
    });
    expect(openSubagentTabForSession).toHaveBeenCalledWith(
      -10,
      "session:501:sub-from-member",
    );
    expect(onOpenMemberTab).toHaveBeenCalledWith(-10, 501);

    // openSubagentIds 缺省（undefined）与非跨会话键在 team 模式均安全返回空数组
    const missingCrossKey = makeTeamSubagentKey(999, "missing-sub");
    rerender({
      currentSessionId: -10,
      isActivityVisible: false,
      workspaceCache: {
        ...baseCache,
        openSubagentIds: undefined,
      },
    });
    expect(result.current.extraSubagentTabs).toEqual([]);

    rerender({
      currentSessionId: -10,
      isActivityVisible: false,
      workspaceCache: {
        ...baseCache,
        activeWorkspaceTab: toSubagentWorkspaceTab("plain-id"),
        openSubagentIds: ["plain-id"],
      },
    });
    expect(result.current.extraSubagentTabs).toEqual([]);

    rerender({
      currentSessionId: -10,
      isActivityVisible: true,
      workspaceCache: {
        ...baseCache,
        activeWorkspaceTab: "session",
        openSubagentIds: ["plain-id", missingCrossKey],
      },
    });
    const inactiveTabHost = result.current.extraSubagentTabs[0].content as {
      props: {
        isActive: boolean;
        onOpenFilePath: (sid: number, path: string) => void;
      };
    };
    expect(inactiveTabHost.props.isActive).toBe(false);

    rerender({
      currentSessionId: -10,
      isActivityVisible: true,
      workspaceCache: {
        ...baseCache,
        activeWorkspaceTab: toSubagentWorkspaceTab(missingCrossKey),
        openSubagentIds: ["plain-id", missingCrossKey],
      },
    });
    const activeTabHost = result.current.extraSubagentTabs[0].content as {
      props: {
        isActive: boolean;
        onOpenFilePath: (sid: number, path: string) => void;
      };
    };
    expect(activeTabHost.props.isActive).toBe(true);
    expect(activeTabHost.props.onOpenFilePath).toBe(
      inactiveTabHost.props.onOpenFilePath,
    );

    rerender({
      currentSessionId: -10,
      isActivityVisible: false,
      workspaceCache: {
        ...baseCache,
        activeWorkspaceTab: toSubagentWorkspaceTab(missingCrossKey),
        openSubagentIds: ["plain-id", missingCrossKey],
      },
    });
    expect(result.current.extraSubagentTabs).toHaveLength(1);
    expect(result.current.extraSubagentTabs[0]).toMatchObject({
      subagentId: missingCrossKey,
      label: "missing-sub",
      status: "ended",
      isRunning: false,
    });
    const hostEl = result.current.extraSubagentTabs[0].content as {
      props: {
        isActive: boolean;
        onOpenFilePath: (sid: number, path: string) => void;
      };
    };
    expect(hostEl.props.isActive).toBe(false);
    hostEl.props.onOpenFilePath(999, "README.md");
    expect(openFilePathForSession).toHaveBeenCalledWith(-10, "README.md", 999);
  });

  it("useWorkflowBridgeActions 对运行中 JSON agent 节点禁用成员 Tab 上报，并保留总览上报与 Subagent 导航", async () => {
    bridgeLazySpy.overviewSpy.mockClear();
    bridgeLazySpy.memberHostSpy.mockClear();
    const runDetail = {
      run: {
        id: 1,
        projectId: 7,
        issueId: 40,
        workflowNameSnapshot: "流程",
        teamNameSnapshot: "小队",
        snapshot: { execution: { members: [] } },
        status: "running",
        activeNodeId: "n1",
        anchorSessionId: 100,
        workspaceMode: "worktree",
        workspacePath: "/wt",
        targetBranch: "main",
        startedAt: 1000,
        updatedAt: 2000,
      },
      nodes: [
        {
          id: 2,
          runId: 1,
          nodeId: "n2",
          nodeOrder: 1,
          name: "并行",
          nodeType: "agent",
          status: "running",
          sessionId: 502,
          memberNameSnapshot: "测试",
        },
        {
          id: 1,
          runId: 1,
          nodeId: "n1",
          nodeOrder: 0,
          name: "实现",
          nodeType: "agent",
          status: "running",
          sessionId: 501,
          memberNameSnapshot: "开发",
        },
        {
          id: 3,
          runId: 1,
          nodeId: "n3",
          nodeOrder: 2,
          name: "待分配",
          nodeType: "agent",
          status: "running",
          sessionId: null,
          memberNameSnapshot: "待定",
        },
        {
          id: 4,
          runId: 1,
          nodeId: "n4",
          nodeOrder: 3,
          name: "缺失会话",
          nodeType: "agent",
          status: "running",
          sessionId: 999,
          memberNameSnapshot: "缺失",
        },
      ],
    } as unknown as Parameters<
      typeof useWorkflowBridgeActions
    >[0]["runsByDisplaySessionId"][number];

    const { result } = renderHook(
      () =>
        useWorkflowBridgeActions({
          runsByDisplaySessionId: { 100: runDetail },
          openMemberSessionIdsByRunId: { 1: [501, 502] },
          sessionsById: new Map([
            [
              501,
              makeAgentSession({
                sessionId: 501,
                projectId: 7,
                displayMode: "json",
              }),
            ],
            [
              502,
              makeAgentSession({
                sessionId: 502,
                projectId: 7,
                displayMode: "json",
              }),
            ],
          ]),
          selectedDisplaySessionId: 100,
          onOpenMemberTab: vi.fn(),
          onSelectSessionId: vi.fn(),
          onActivateSessionsView: vi.fn(),
          refreshRuns: vi.fn().mockResolvedValue([]),
          refreshSessions: vi.fn().mockResolvedValue([]),
          loadLocalIssues: vi.fn().mockResolvedValue([]),
          onNoticeError: vi.fn(),
        }),
      {
        wrapper: ({ children }) => (
          <I18nProvider fixedLocale="zh">{children}</I18nProvider>
        ),
      },
    );

    const onSubagents = vi.fn();
    const onOpenSub = vi.fn();
    render(
      <I18nProvider fixedLocale="zh">
        {result.current.renderTeamCollabContent?.({
          onOpenFilePath: vi.fn(),
          onOpenDiffPath: vi.fn(),
          onOpenChangesDrawer: vi.fn(),
          onSessionSubagentsChange: onSubagents,
        })}
        {result.current.renderMemberTabContent(501, {
          isActive: true,
          activeSubagentId: "sub-x",
          onOpenFilePath: vi.fn(),
          onOpenSubagentTab: onOpenSub,
          onSessionSubagentsChange: onSubagents,
        })}
      </I18nProvider>,
    );

    expect(await screen.findByTestId("mock-bridge-overview")).toBeVisible();
    expect(bridgeLazySpy.overviewSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        onSessionSubagentsChange: onSubagents,
      }),
    );
    expect(await screen.findByTestId("mock-bridge-member-host")).toBeVisible();
    expect(bridgeLazySpy.memberHostSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        activeSubagentId: "sub-x",
        onOpenSubagentTab: onOpenSub,
        onSessionSubagentsChange: undefined,
      }),
    );
  });

  it.each([
    {
      label: "已完成 JSON agent 节点",
      status: "succeeded",
      nodeType: "agent",
      displayMode: "json" as const,
    },
    {
      label: "运行中 script 节点",
      status: "running",
      nodeType: "script",
      displayMode: "json" as const,
    },
    {
      label: "运行中 TUI agent 节点",
      status: "running",
      nodeType: "agent",
      displayMode: "tui" as const,
    },
  ])(
    "useWorkflowBridgeActions 对$label保留成员 Tab onSessionSubagentsChange",
    async ({ status, nodeType, displayMode }) => {
      bridgeLazySpy.memberHostSpy.mockClear();
      const runDetail = {
        run: {
          id: 1,
          projectId: 7,
          issueId: 40,
          workflowNameSnapshot: "流程",
          teamNameSnapshot: "小队",
          snapshot: { execution: { members: [] } },
          status: "running",
          activeNodeId: "n1",
          anchorSessionId: 100,
          workspaceMode: "worktree",
          workspacePath: "/wt",
          targetBranch: "main",
          startedAt: 1000,
          updatedAt: 2000,
        },
        nodes: [
          {
            id: 1,
            runId: 1,
            nodeId: "n1",
            nodeOrder: 0,
            name: "节点",
            nodeType,
            status,
            sessionId: 501,
            memberNameSnapshot: "成员",
          },
        ],
      } as unknown as Parameters<
        typeof useWorkflowBridgeActions
      >[0]["runsByDisplaySessionId"][number];

      const { result } = renderHook(
        () =>
          useWorkflowBridgeActions({
            runsByDisplaySessionId: { 100: runDetail },
            openMemberSessionIdsByRunId: { 1: [501] },
            sessionsById: new Map([
              [
                501,
                makeAgentSession({
                  sessionId: 501,
                  projectId: 7,
                  displayMode,
                }),
              ],
            ]),
            selectedDisplaySessionId: 100,
            onOpenMemberTab: vi.fn(),
            onSelectSessionId: vi.fn(),
            onActivateSessionsView: vi.fn(),
            refreshRuns: vi.fn().mockResolvedValue([]),
            refreshSessions: vi.fn().mockResolvedValue([]),
            loadLocalIssues: vi.fn().mockResolvedValue([]),
            onNoticeError: vi.fn(),
          }),
        {
          wrapper: ({ children }) => (
            <I18nProvider fixedLocale="zh">{children}</I18nProvider>
          ),
        },
      );

      const onSubagents = vi.fn();
      render(
        <I18nProvider fixedLocale="zh">
          {result.current.renderMemberTabContent(501, {
            isActive: true,
            activeSubagentId: null,
            onOpenFilePath: vi.fn(),
            onOpenSubagentTab: vi.fn(),
            onSessionSubagentsChange: onSubagents,
          })}
        </I18nProvider>,
      );

      expect(
        await screen.findByTestId("mock-bridge-member-host"),
      ).toBeVisible();
      expect(bridgeLazySpy.memberHostSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          onSessionSubagentsChange: onSubagents,
        }),
      );
    },
  );

  it("useWorkflowBridgeActions 在无选中 run 时安全保留成员 Tab 上报回调", async () => {
    bridgeLazySpy.memberHostSpy.mockClear();
    const { result } = renderHook(
      () =>
        useWorkflowBridgeActions({
          runsByDisplaySessionId: {},
          openMemberSessionIdsByRunId: {},
          sessionsById: new Map([
            [501, makeAgentSession({ sessionId: 501, projectId: 7 })],
          ]),
          selectedDisplaySessionId: null,
          onOpenMemberTab: vi.fn(),
          onSelectSessionId: vi.fn(),
          onActivateSessionsView: vi.fn(),
          refreshRuns: vi.fn().mockResolvedValue([]),
          refreshSessions: vi.fn().mockResolvedValue([]),
          loadLocalIssues: vi.fn().mockResolvedValue([]),
          onNoticeError: vi.fn(),
        }),
      {
        wrapper: ({ children }) => (
          <I18nProvider fixedLocale="zh">{children}</I18nProvider>
        ),
      },
    );

    const onSubagents = vi.fn();
    render(
      <I18nProvider fixedLocale="zh">
        {result.current.renderMemberTabContent(501, {
          isActive: true,
          activeSubagentId: null,
          onOpenFilePath: vi.fn(),
          onOpenSubagentTab: vi.fn(),
          onSessionSubagentsChange: onSubagents,
        })}
      </I18nProvider>,
    );

    expect(await screen.findByTestId("mock-bridge-member-host")).toBeVisible();
    expect(bridgeLazySpy.memberHostSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        onSessionSubagentsChange: onSubagents,
      }),
    );
  });

  it("SingleWindowSessionsPane 小队模式端到端：渲染所属 Agent chip、打开跨会话 Tab 并按成员 Tab 开关决定返回目标", async () => {
    const user = userEvent.setup();
    const anchor = makeAgentSession({
      sessionId: -10,
      projectId: 7,
      title: "合成小队",
      status: "running",
    });
    const member501 = makeAgentSession({
      sessionId: 501,
      projectId: 7,
      agentProfileName: "档案专家",
      agentType: "claude",
      status: "running",
    });
    const teamMembers: TeamMemberCardItem[] = [
      {
        nodeId: "n1",
        name: "编码节点",
        memberName: "前端架构师",
        status: "running",
        sessionId: 501,
      },
    ];
    let capturedCollabActions: TeamCollabWorkspaceActions | null = null;
    const renderTeamCollabContent = (actions: TeamCollabWorkspaceActions) => {
      capturedCollabActions = actions;
      return <div data-testid="team-collab-view">overview</div>;
    };

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={[anchor, member501]}
          executionMetaBySessionId={{
            [-10]: { kind: "team", teamName: "研发队" },
          }}
          refreshSessions={vi.fn().mockResolvedValue([anchor, member501])}
          renderTeamCollabContent={renderTeamCollabContent}
          selectedSession={anchor}
          setAllSessions={vi.fn()}
          teamMembersBySessionId={{ [-10]: teamMembers }}
        />
      </I18nProvider>,
    );

    // 运行中节点上报 Subagent
    act(() => {
      capturedCollabActions?.onSessionSubagentsChange?.(501, [
        makeSubagentItem({ subagentId: "sub-1", title: "Scanner" }),
      ]);
    });

    // 右侧栏出现 Subagent 槽位，打开后展示所属 Agent chip 与悬停 title
    const railSubagentBtn = await screen.findByRole("button", {
      name: /Subagent/,
    });
    await user.click(railSubagentBtn);
    const chip = await screen.findByTitle("编码节点 · 前端架构师");
    expect(chip).toHaveTextContent("前端架构师");

    // 点击抽屉中 Subagent 卡打开跨会话 Tab（未打开成员 Tab 时返回总览）
    await user.click(screen.getByRole("button", { name: /Scanner/ }));
    expect(await screen.findByRole("tab", { name: /Scanner/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const activeScannerButton = screen.getByRole("button", {
      name: /^Scanner/,
    });
    expect(activeScannerButton).toHaveAttribute("aria-pressed", "true");
    expect(activeScannerButton.className).toContain("is-active");
    expect(screen.queryByText(/未找到/)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /返回/ }));
    await waitFor(() =>
      expect(screen.getByTestId("team-collab-view")).toBeVisible(),
    );

    // 若成员 501 Tab 已打开，从跨会话 Subagent Tab 返回应回到 member:501
    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={[anchor, member501]}
          executionMetaBySessionId={{
            [-10]: { kind: "team", teamName: "研发队" },
          }}
          memberTabsBySessionId={{
            [-10]: [
              {
                id: makeMemberWorkspaceTab(501),
                sessionId: 501,
                label: "前端架构师",
                status: "running",
                content: <div data-testid="member-501-pane">m501</div>,
              },
            ],
          }}
          refreshSessions={vi.fn().mockResolvedValue([anchor, member501])}
          renderTeamCollabContent={renderTeamCollabContent}
          selectedSession={anchor}
          setAllSessions={vi.fn()}
          teamMembersBySessionId={{ [-10]: teamMembers }}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: /^Scanner/ }));
    await user.click(screen.getByRole("button", { name: /返回/ }));
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: /前端架构师/ })).toHaveAttribute(
        "aria-selected",
        "true",
      ),
    );
  });

  it("非小队模式打开抽屉 Subagent Tab 保持原始 subagentId 键（无 session: 前缀）", async () => {
    const user = userEvent.setup();
    const regular = makeAgentSession({
      sessionId: 200,
      projectId: 7,
      title: "普通会话",
      status: "running",
    });
    streamStateRef.bySessionId[200] = {
      ...createInitialState(),
      isInitialized: true,
      turnStatus: "running",
      subagents: [
        {
          id: "plain-sub",
          title: "Plain Worker",
          prompt: "work",
          live: true,
          ended: false,
          latestSummary: "busy",
          lastActivityOrder: 1,
          startedAtMs: 1000,
          endedAtMs: null,
        },
      ],
    };

    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={[regular]}
          refreshSessions={vi.fn().mockResolvedValue([regular])}
          selectedSession={regular}
          setAllSessions={vi.fn()}
        />
      </I18nProvider>,
    );

    await user.click(await screen.findByRole("button", { name: /Subagent/ }));
    await user.click(screen.getByRole("button", { name: /Plain Worker/ }));

    expect(
      await screen.findByRole("tab", { name: /Plain Worker/ }),
    ).toHaveAttribute("aria-selected", "true");
    expect(streamStateRef.useStreamSpy).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 200 }),
    );
  });
});
