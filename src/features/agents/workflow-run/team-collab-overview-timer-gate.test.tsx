import { useSyncExternalStore } from "react";
import { act, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  WorkflowRunDetail,
  WorkflowRunNodeRecord,
} from "../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import { createInitialState } from "../message-stream/message-stream-reducer";
import type { SessionWorkspaceTabKind } from "../session-workspace/session-workspace-types";
import {
  buildAgentsSessionPaneProps,
  type TeamCollabWorkspaceActions,
} from "../single-window/single-window-sessions-pane-props";
import { TeamCollabOverviewPanel } from "./team-collab-overview-panel";
import { useWorkflowBridgeActions } from "./use-workflow-bridge-actions";

const focusState = vi.hoisted(() => {
  let focused = true;
  const listeners = new Set<() => void>();
  return {
    get windowFocused() {
      return focused;
    },
    set windowFocused(next: boolean) {
      if (focused === next) return;
      focused = next;
      for (const listener of Array.from(listeners)) {
        listener();
      }
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot() {
      return focused;
    },
  };
});

vi.mock("../../../shared/window/use-window-focus", () => ({
  useWindowFocus: () =>
    useSyncExternalStore(
      focusState.subscribe,
      focusState.getSnapshot,
      focusState.getSnapshot,
    ),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("../../../shared/commands/workflow-run-commands", async (orig) => {
  const actual =
    await orig<
      typeof import("../../../shared/commands/workflow-run-commands")
    >();
  return {
    ...actual,
    listWorkflowRunEvents: vi.fn().mockResolvedValue({ events: [] }),
    steerWorkflowRunNode: vi.fn(),
  };
});

vi.mock("../agent-session-commands", async (orig) => {
  const actual = await orig<typeof import("../agent-session-commands")>();
  return {
    ...actual,
    readAgentTimeline: vi.fn().mockResolvedValue({
      items: [],
      effort: null,
      model: null,
      pendingPermissions: [],
    }),
    cancelAgentTurn: vi.fn(),
  };
});

vi.mock("../message-stream/use-agent-message-stream", () => ({
  useAgentMessageStream: () => ({
    state: {
      ...createInitialState(),
      turnStatus: "running",
      isInitialized: true,
    },
    dispatch: vi.fn(),
  }),
}));

function makeRunningDetail(startedAt: number): WorkflowRunDetail {
  const runningNode: WorkflowRunNodeRecord = {
    id: 2,
    runId: 12,
    nodeId: "n-agent",
    nodeOrder: 1,
    name: "编码实施",
    nodeType: "agent",
    status: "running",
    attempt: 1,
    reworkCount: 0,
    maxReworks: 1,
    teamMemberId: 71,
    memberNameSnapshot: "架构师",
    agentTypeSnapshot: "codex",
    sessionId: 501,
    startedAt,
    finishedAt: null,
  } as unknown as WorkflowRunNodeRecord;

  return {
    run: {
      id: 12,
      projectId: 1,
      issueId: 40,
      workflowNameSnapshot: "标准交付流",
      teamNameSnapshot: "核心研发小队",
      workspacePath: "/repo",
      snapshot: {
        execution: {
          members: [
            {
              member: {
                id: 71,
                name: "架构师",
                abbr: "AR",
                avatarColor: "#0f766e",
              },
              agentProfile: {
                name: "Codex Architect",
                mode: "json",
                agentType: "codex",
              },
            },
          ],
        },
      },
      status: "running",
      revision: 1,
      activeNodeId: "n-agent",
    },
    nodes: [runningNode],
  } as unknown as WorkflowRunDetail;
}

describe("TeamCollabOverviewPanel timer gate & isActive forwarding", () => {
  beforeEach(() => {
    focusState.windowFocused = true;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("省略 isActive 默认推进；isActive=false 与 windowFocused=false 停止，恢复 true 时立即刷新 Date.now()", () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    const detail = makeRunningDetail(100_000);

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel detail={detail} />
      </I18nProvider>,
    );
    expect(screen.getAllByText("正在输出 · <1s").length).toBeGreaterThan(0);

    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(screen.getAllByText("正在输出 · 2s").length).toBeGreaterThan(0);

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel detail={detail} isActive={false} />
      </I18nProvider>,
    );
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(screen.getAllByText("正在输出 · 2s").length).toBeGreaterThan(0);

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel detail={detail} isActive={true} />
      </I18nProvider>,
    );
    expect(screen.getAllByText("正在输出 · 7s").length).toBeGreaterThan(0);

    act(() => {
      focusState.windowFocused = false;
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel detail={detail} isActive={true} />
      </I18nProvider>,
    );
    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(screen.getAllByText("正在输出 · 7s").length).toBeGreaterThan(0);

    act(() => {
      focusState.windowFocused = true;
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel detail={detail} isActive={true} />
      </I18nProvider>,
    );
    expect(screen.getAllByText("正在输出 · 10s").length).toBeGreaterThan(0);
  });

  it("buildAgentsSessionPaneProps 按 isActivityVisible && activeWorkspaceTab === 'session' 透传 isActive", () => {
    const selectedSession = makeAgentSession({ sessionId: -12 });
    const captured: boolean[] = [];

    const buildWith = (
      isActivityVisible: boolean,
      activeWorkspaceTab?: SessionWorkspaceTabKind,
    ) => {
      buildAgentsSessionPaneProps({
        selectedSession,
        executionMeta: undefined,
        linkedIssue: null,
        isActivityVisible,
        ...(activeWorkspaceTab !== undefined ? { activeWorkspaceTab } : {}),
        isSidePanelOpen: false,
        setIsSidePanelOpen: vi.fn(),
        isTransitionMenuOpen: false,
        setIsTransitionMenuOpen: vi.fn(),
        teamCollabContent: null,
        renderTeamCollabContent: (actions) => {
          captured.push(actions.isActive ?? false);
          return <div />;
        },
        memberTabs: undefined,
        activeMemberSessionId: null,
        activeMemberTabSwitchLabel: null,
        transitionButtonLabel: null,
        subagents: {
          activeSubagentId: null,
          activeSubagents: [],
          clearSubagentsForSession: vi.fn(),
          effectiveSidePanelTab: "issue",
          handleOpenSubagentTab: vi.fn(),
          handleSessionSubagentsChange: vi.fn(),
        },
        workspaceCache: {
          openFilePathForSession: vi.fn(),
          openChangePathForSession: vi.fn(),
          setSidePanelTab: vi.fn(),
          selectWorkspaceTabForSession: vi.fn(),
        } as unknown as Parameters<
          typeof buildAgentsSessionPaneProps
        >[0]["workspaceCache"],
        toolTabs: {
          handleCreateBrowserTabForSession: vi.fn(),
          handleOpenTerminalPanelForSession: vi.fn(),
        } as unknown as Parameters<
          typeof buildAgentsSessionPaneProps
        >[0]["toolTabs"],
        actions: {
          cachedSessionIds: [-12],
          handleDeleteSession: vi.fn(),
          handleRenameSessionTitle: vi.fn(),
          isRenamingSessionTitle: false,
          sessionWorkspaces: [],
        } as unknown as Parameters<
          typeof buildAgentsSessionPaneProps
        >[0]["actions"],
        lifecycle: {
          acknowledgeSessionAttention: vi.fn(),
          canRenderTransitionButton: false,
          canRenderTransitionMenu: false,
          handleCompleteStandaloneSession: vi.fn(),
          handleRequestDeleteLinkedIssue: vi.fn(),
          handleTransitionAction: vi.fn(),
          handleTransitionMainAction: vi.fn(),
          isCompletingStandalone: false,
          isDeletingAnySession: false,
          isTransitionPending: false,
          sessionTransitionPhase: "idle",
          transitionMenuOptions: [],
        } as unknown as Parameters<
          typeof buildAgentsSessionPaneProps
        >[0]["lifecycle"],
        onCloseWorkspaceTab: vi.fn(),
        onDisplayModeSwitchError: vi.fn(),
      });
    };

    buildWith(true);
    buildWith(true, "session");
    buildWith(false, "session");
    buildWith(true, "changes");
    buildWith(true, "member:501");

    expect(captured).toEqual([true, true, false, false, false]);
  });

  it("useWorkflowBridgeActions 将 actions.isActive 透传给 TeamCollabOverviewPanel（并验证定时器受控）", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    const detail = makeRunningDetail(100_000);
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <I18nProvider fixedLocale="zh">{children}</I18nProvider>
    );

    const { result } = renderHook(
      () =>
        useWorkflowBridgeActions({
          runsByDisplaySessionId: { [-12]: detail },
          openMemberSessionIdsByRunId: {},
          sessionsById: new Map(),
          selectedDisplaySessionId: -12,
          onOpenMemberTab: vi.fn(),
          onSelectSessionId: vi.fn(),
          onActivateSessionsView: vi.fn(),
          refreshRuns: vi.fn().mockResolvedValue([]),
          refreshSessions: vi.fn().mockResolvedValue([]),
          loadLocalIssues: vi.fn().mockResolvedValue([]),
          onNoticeError: vi.fn(),
        }),
      { wrapper },
    );

    const makeActions = (isActive?: boolean): TeamCollabWorkspaceActions => ({
      ...(isActive !== undefined ? { isActive } : {}),
      onOpenFilePath: vi.fn(),
      onOpenDiffPath: vi.fn(),
      onOpenChangesDrawer: vi.fn(),
    });

    const nodeInactive = result.current.renderTeamCollabContent?.(
      makeActions(false),
    );
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">{nodeInactive}</I18nProvider>,
    );
    await act(async () => {
      await import("./team-collab-overview-panel");
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getAllByText("正在输出 · <1s").length).toBeGreaterThan(0);

    act(() => {
      vi.advanceTimersByTime(4_000);
    });
    expect(screen.getAllByText("正在输出 · <1s").length).toBeGreaterThan(0);

    const nodeActive = result.current.renderTeamCollabContent?.(
      makeActions(true),
    );
    rerender(<I18nProvider fixedLocale="zh">{nodeActive}</I18nProvider>);
    expect(screen.getAllByText("正在输出 · 4s").length).toBeGreaterThan(0);
  });
});
