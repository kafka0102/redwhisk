import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Dispatch,
  type ReactElement,
  type ReactNode,
  type SetStateAction,
} from "react";

import { useAlertDialog } from "@/components/ui/use-alert-dialog";
import { useConfirmDialog } from "@/components/ui/use-confirm-dialog";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import { useI18n } from "../../../shared/i18n/i18n";
import {
  switchAgentSessionDisplayMode,
  type AgentSessionListItem,
} from "../agent-session-commands";
import {
  AgentsSessionPane,
  type LinkedSessionIssue,
} from "../session-pane/agents-session-pane";
import { SessionActionDialogs } from "../session-pane/session-action-dialogs";
import { useSessionSubagentsState } from "../session-pane/use-session-subagents-state";
import type { SessionWorkspaceMemberTab } from "../session-workspace/session-workspace-tabs";
import {
  makeMemberWorkspaceTab,
  parseMemberTabSessionId,
  type SessionWorkspaceTabKind,
} from "../session-workspace/session-workspace-types";
import { ExecutionRightDock } from "../session-side-panel/execution-right-dock";
import type { TeamMemberCardItem } from "../session-side-panel/session-subagent-panel";
import { useProtectedSessionWorkspaceIds } from "../session-workspace/session-workspace-cache-store";
import { useSessionWorkspaceCache } from "../session-workspace/use-session-workspace-cache";
import { useSessionLifecycleActions } from "../use-session-lifecycle-actions";
import { useSessionToolTabs } from "../use-session-tool-tabs";
import { useSplitterDrag } from "../use-splitter-drag";
import type { ExecutionDisplayMeta } from "./execution-card-model";
import {
  buildAgentsSessionPaneProps,
  useSingleWindowMemberTabState,
  type MemberTabRenderContext,
  type SingleWindowCompletionPromptsRenderProps,
  type SingleWindowOpenIssueRequest,
  type TeamCollabWorkspaceActions,
} from "./single-window-sessions-pane-props";
import { useSingleWindowSessionActions } from "./use-single-window-session-actions";
import "./single-window-draft.css";

export type {
  MemberTabRenderContext,
  SingleWindowCompletionPromptsRenderProps,
  SingleWindowOpenIssueRequest,
  TeamCollabWorkspaceActions,
};

export interface SingleWindowSessionsPaneProps {
  allSessions: AgentSessionListItem[];
  setAllSessions: Dispatch<SetStateAction<AgentSessionListItem[]>>;
  selectedSession: AgentSessionListItem | null;
  isActivityVisible?: boolean;
  refreshSessions: () => Promise<AgentSessionListItem[]>;
  onSelectSession?: (sessionId: number | null) => void;
  onOpenIssue?: (request: SingleWindowOpenIssueRequest) => void;
  onLinkedIssueDeleted?: (projectId: number, issueId: number) => void;
  onLinkedIssueReturnedToBacklog?: (
    projectId: number,
    issueId: number,
    errorMessage?: string | null,
  ) => void;
  renderCompletionPrompts?: (
    props: SingleWindowCompletionPromptsRenderProps,
  ) => ReactNode;
  emptyStateMessage?: string;
  executionMetaBySessionId?: Readonly<Record<number, ExecutionDisplayMeta>>;
  teamCollabContent?: ReactNode;
  renderTeamCollabContent?: (actions: TeamCollabWorkspaceActions) => ReactNode;
  memberTabsBySessionId?: Readonly<Record<number, SessionWorkspaceMemberTab[]>>;
  renderMemberTabContent?: (
    memberSessionId: number,
    context: MemberTabRenderContext,
  ) => ReactNode;
  teamMembersBySessionId?: Readonly<Record<number, TeamMemberCardItem[]>>;
  activeMemberTabSwitchLabel?: string | null;
  onPromoteToWorkflow?: (sessionId: number) => void;
  onApproveTeamGate?: (sessionId: number) => void;
  onRerunTeamUpstream?: (sessionId: number) => void;
  canRerunReviewWorkflow?: boolean;
  onRerunReviewWorkflow?: (sessionId: number) => void;
  onToggleActiveMemberTabDisplayMode?: (memberSessionId: number) => void;
  onOpenMemberTab?: (displayId: number, memberId: number) => void;
  onCloseMemberTab?: (displayId: number, memberId: number) => void;
  requestedMemberTab?: {
    displaySessionId: number;
    memberSessionId: number;
    seq: number;
  } | null;
}

/**
 * 单窗口工作台跨项目 Session 中区宿主：
 * 复用 AgentsSessionPane、SessionSidePanel、LRU 保活池（5 实例 + running 免疫淘汰）、
 * 工作区多 Tab、内联改名、删除确认框与完成流；所有命令与缓存均按每条 Session 自身的
 * session.projectId 路由。
 */
export function SingleWindowSessionsPane(
  props: SingleWindowSessionsPaneProps,
): ReactElement {
  const {
    allSessions,
    setAllSessions,
    selectedSession,
    isActivityVisible = true,
    refreshSessions,
    onSelectSession,
    onOpenIssue,
    onLinkedIssueDeleted,
    onLinkedIssueReturnedToBacklog,
    renderCompletionPrompts,
    emptyStateMessage,
    executionMetaBySessionId,
    teamMembersBySessionId,
    onOpenMemberTab,
    onCloseMemberTab,
    requestedMemberTab,
  } = props;
  const { locale, messages, t } = useI18n();
  const { confirm, confirmationDialog } = useConfirmDialog();
  const { alertDialog, showAlert } = useAlertDialog();
  const showCommandErrorAlert = useCallback(
    (error: unknown) => {
      showAlert({ message: getCommandErrorMessage(error, t), type: "error" });
    },
    [showAlert, t],
  );

  const [isSessionSidePanelOpen, setIsSessionSidePanelOpen] = useState(false);
  const [isTransitionMenuOpen, setIsTransitionMenuOpen] = useState(false);

  const reviewedIssueIdsRef = useRef<Set<number>>(new Set());
  const completedIssueIdsRef = useRef<Set<number>>(new Set());
  const closedSessionIdsRef = useRef<Set<number>>(new Set());
  const switchingMemberModeRef = useRef(false);

  const {
    containerRef: splitterContainerRef,
    sessionSidePanelWidth,
    handleSidePanelSplitterMouseDown,
    handleSidePanelSplitterKeyDown,
  } = useSplitterDrag();

  const sessionsById = useMemo(() => {
    const map = new Map(allSessions.map((s) => [s.sessionId, s]));
    if (selectedSession && !map.has(selectedSession.sessionId)) {
      map.set(selectedSession.sessionId, selectedSession);
    }
    return map;
  }, [allSessions, selectedSession]);

  const resolveProjectIdForSession = useCallback(
    (sessionId: number): number | undefined =>
      sessionsById.get(sessionId)?.projectId,
    [sessionsById],
  );

  const activeProjectId = selectedSession?.projectId ?? 0;
  const currentSessionId = selectedSession?.sessionId ?? null;
  const isSyntheticSession = currentSessionId !== null && currentSessionId <= 0;
  const selectedExecutionMeta =
    selectedSession !== null
      ? executionMetaBySessionId?.[selectedSession.sessionId]
      : undefined;
  const selectedTeamMembers =
    selectedSession !== null
      ? teamMembersBySessionId?.[selectedSession.sessionId]
      : undefined;
  const hasTeamAgentsPanel =
    selectedExecutionMeta?.kind === "team" ||
    (selectedTeamMembers?.length ?? 0) > 0;

  const linkedIssue: LinkedSessionIssue | null = useMemo(
    () =>
      selectedSession?.issueId != null && selectedSession.issueTitle
        ? {
            issueId: selectedSession.issueId,
            issueNumber: selectedSession.issueNumber ?? 0,
            issueTitle: selectedSession.issueTitle,
            issueStatus: selectedSession.issueStatus ?? null,
          }
        : null,
    [selectedSession],
  );

  const workspaceCache = useSessionWorkspaceCache({
    projectId: activeProjectId,
    sessionId: currentSessionId,
    isSidePanelOpen:
      !isSyntheticSession &&
      isActivityVisible &&
      isSessionSidePanelOpen &&
      selectedSession !== null,
    isWorkspaceVisible:
      !isSyntheticSession && isActivityVisible && selectedSession !== null,
    resolveProjectIdForSession,
  });
  const { sidePanelTab, selectWorkspaceTabForSession } = workspaceCache;

  useEffect(() => {
    if (!requestedMemberTab) {
      return;
    }
    selectWorkspaceTabForSession(
      requestedMemberTab.displaySessionId,
      makeMemberWorkspaceTab(requestedMemberTab.memberSessionId),
    );
  }, [requestedMemberTab, selectWorkspaceTabForSession]);

  const toolTabs = useSessionToolTabs({
    projectId: activeProjectId,
    messages,
    t,
    workspaceCache,
    onCommandError: showCommandErrorAlert,
    resolveProjectIdForSession,
  });

  const subagents = useSessionSubagentsState({
    currentSessionId,
    activeWorkspaceTab: workspaceCache.activeWorkspaceTab,
    sidePanelTab,
    openSubagentTabForSession: workspaceCache.openSubagentTabForSession,
    hasTeamAgentsPanel,
  });

  const { openOriginalSessionTab, handleCloseWorkspaceTab: closeTab } =
    toolTabs;
  const handleOpenOriginalSession = useCallback(
    (session: AgentSessionListItem) => {
      void openOriginalSessionTab(session);
    },
    [openOriginalSessionTab],
  );

  const actions = useSingleWindowSessionActions({
    sessionsById,
    selectedSession,
    setAllSessions,
    refreshSessions,
    onSelectSession,
    setIsTransitionMenuOpen,
    showCommandErrorAlert,
    messages,
    workspaceCacheVersion: workspaceCache.cacheVersion,
    getWorkspaceTabState: workspaceCache.getWorkspaceTabState,
    terminalPanelStateBySessionId: toolTabs.terminalPanelStateBySessionId,
    browserTabsBySessionId: toolTabs.browserTabsBySessionId,
    clearToolTabsForSession: toolTabs.clearToolTabsForSession,
    clearSubagentsForSession: subagents.clearSubagentsForSession,
  });

  useProtectedSessionWorkspaceIds(currentSessionId, actions.cachedSessionIds);

  const lifecycle = useSessionLifecycleActions({
    projectId: activeProjectId,
    locale,
    messages,
    t,
    allSessions,
    setAllSessions,
    refreshSessions,
    selectedSession,
    linkedIssue,
    currentSessionId,
    confirm,
    showAlert,
    showCommandErrorAlert,
    setIsTransitionMenuOpen,
    isDeletingStandaloneSession: actions.isDeletingSession,
    reviewedIssueIdsRef,
    completedIssueIdsRef,
    closedSessionIdsRef,
    clearShellTerminalsForSession: toolTabs.clearShellTerminalsForSession,
    clearToolTabsForSession: toolTabs.clearToolTabsForSession,
    clearSubagentsForSession: subagents.clearSubagentsForSession,
    removeCachedSession: actions.removeCachedSession,
    resolveProjectIdForSession,
    useRefreshSessionsOnAttention: true,
    onSelectSessionAfterLinkedDelete: onSelectSession,
    onLinkedIssueDeleted,
    onLinkedIssueReturnedToBacklog,
    onWorkflowMergeConflictDispatched: (id) =>
      selectWorkspaceTabForSession(id, "session"),
  });

  const singleWindowTransitionButtonLabel =
    lifecycle.sessionTransitionPhase === "running"
      ? t("agentsFeature.moveToReview")
      : lifecycle.sessionTransitionPhase === "review"
        ? messages.agentsFeature.completionMarkDone
        : null;

  const { activeMemberSessionId, memberTabs, memberSwitchMeta } =
    useSingleWindowMemberTabState({
      selectedSessionId: currentSessionId,
      activeWorkspaceTab: workspaceCache.activeWorkspaceTab,
      isActivityVisible,
      explicitSwitchLabel: props.activeMemberTabSwitchLabel,
      memberTabsBySessionId: props.memberTabsBySessionId,
      renderMemberTabContent: props.renderMemberTabContent,
      openFilePathForSession: workspaceCache.openFilePathForSession,
      sessionsById,
      t,
    });
  const handleClosePaneWorkspaceTab = useCallback(
    (sessionId: number, tab: Exclude<SessionWorkspaceTabKind, "session">) => {
      closeTab(sessionId, tab);
      const closedMemberId = parseMemberTabSessionId(tab);
      if (closedMemberId !== null) {
        onCloseMemberTab?.(sessionId, closedMemberId);
      }
    },
    [closeTab, onCloseMemberTab],
  );
  const handleAutoSwitchMemberDisplayMode = useCallback(
    async (memberSession: AgentSessionListItem) => {
      if (switchingMemberModeRef.current || memberSession.sessionId <= 0) {
        return;
      }
      switchingMemberModeRef.current = true;
      try {
        await switchAgentSessionDisplayMode({
          projectId: memberSession.projectId,
          sessionId: memberSession.sessionId,
        });
        await refreshSessions();
      } catch (error) {
        showCommandErrorAlert(error);
      } finally {
        switchingMemberModeRef.current = false;
      }
    },
    [refreshSessions, showCommandErrorAlert],
  );
  const handleOpenIssueForSelectedSession = useMemo(() => {
    if (!selectedSession || !onOpenIssue) return undefined;
    const { projectId, sessionId } = selectedSession;
    return (issueId: number) =>
      onOpenIssue({
        issueId,
        projectId,
        sessionId,
        restoreSidePanel: isSessionSidePanelOpen,
        sidePanelTab: subagents.effectiveSidePanelTab,
      });
  }, [isSessionSidePanelOpen, onOpenIssue, selectedSession, subagents]);

  if (selectedSession === null) {
    return (
      <section
        className="single-window-draft__empty-state"
        aria-label={messages.agentsFeature.sessionWorkspace}
      >
        <div
          className="sw-window-drag-strip"
          data-tauri-drag-region="deep"
          aria-hidden="true"
        />
        <p className="single-window-draft__empty-hint">
          {emptyStateMessage ??
            t("agentsFeature.singleWindowNoSelectedSession")}
        </p>
        {alertDialog}
        {confirmationDialog}
      </section>
    );
  }

  const paneProps = buildAgentsSessionPaneProps({
    selectedSession,
    executionMeta: selectedExecutionMeta,
    linkedIssue,
    isActivityVisible,
    activeWorkspaceTab: workspaceCache.activeWorkspaceTab,
    isSidePanelOpen: isSessionSidePanelOpen,
    setIsSidePanelOpen: setIsSessionSidePanelOpen,
    isTransitionMenuOpen,
    setIsTransitionMenuOpen,
    teamCollabContent: props.teamCollabContent,
    renderTeamCollabContent: props.renderTeamCollabContent,
    memberTabs,
    activeMemberSessionId,
    activeMemberTabSwitchLabel: memberSwitchMeta.label,
    transitionButtonLabel: singleWindowTransitionButtonLabel,
    subagents,
    workspaceCache,
    toolTabs,
    actions,
    lifecycle,
    onCloseWorkspaceTab: handleClosePaneWorkspaceTab,
    onDisplayModeSwitchError: showCommandErrorAlert,
    onOpenIssue: handleOpenIssueForSelectedSession,
    onPromoteToWorkflow: props.onPromoteToWorkflow,
    onApproveTeamGate: props.onApproveTeamGate,
    onRerunTeamUpstream: props.onRerunTeamUpstream,
    canRerunReviewWorkflow: props.canRerunReviewWorkflow,
    onRerunReviewWorkflow: props.onRerunReviewWorkflow,
  });

  const { activeMemberId, memberSession: targetMember } = memberSwitchMeta;
  const explicitToggle = props.onToggleActiveMemberTabDisplayMode;

  return (
    <section
      ref={splitterContainerRef}
      className={`agents-workspace agents-workspace--with-right-rail${
        isSessionSidePanelOpen ? " agents-workspace--with-side-panel" : ""
      }`}
      aria-label={messages.agentsFeature.sessionWorkspace}
      style={
        {
          "--session-side-panel-width": `${sessionSidePanelWidth}px`,
        } as CSSProperties
      }
    >
      <AgentsSessionPane
        {...paneProps}
        onToggleActiveMemberTabDisplayMode={
          activeMemberId !== null && explicitToggle
            ? () => explicitToggle(activeMemberId)
            : targetMember
              ? () => {
                  void handleAutoSwitchMemberDisplayMode(targetMember);
                }
              : undefined
        }
      />
      <ExecutionRightDock
        activeMemberSessionId={activeMemberSessionId}
        activeSubagentId={subagents.activeSubagentId}
        activeSubagents={subagents.activeSubagents}
        effectiveSidePanelTab={subagents.effectiveSidePanelTab}
        executionKind={selectedExecutionMeta?.kind}
        isOpen={isSessionSidePanelOpen}
        isOpeningOriginalSession={toolTabs.openingOriginalSessionSessionIds.includes(
          selectedSession.sessionId,
        )}
        linkedIssue={linkedIssue}
        resizeAriaLabel={messages.agentsFeature.resizeSessionSidePanel}
        selectedSession={selectedSession}
        sidePanelWidth={sessionSidePanelWidth}
        teamMembers={selectedTeamMembers}
        workspaceCache={workspaceCache}
        onClose={() => setIsSessionSidePanelOpen(false)}
        onOpenChange={setIsSessionSidePanelOpen}
        onOpenIssue={handleOpenIssueForSelectedSession}
        onOpenMemberTab={(member) => {
          if (member.sessionId != null) {
            onOpenMemberTab?.(selectedSession.sessionId, member.sessionId);
            workspaceCache.selectWorkspaceTabForSession(
              selectedSession.sessionId,
              makeMemberWorkspaceTab(member.sessionId),
            );
          }
        }}
        onOpenOriginalSession={handleOpenOriginalSession}
        onOpenSubagentTab={(subagentId) =>
          subagents.handleOpenSubagentTab(selectedSession.sessionId, subagentId)
        }
        onPromoteToWorkflow={paneProps.onPromoteToWorkflow}
        onSplitterKeyDown={handleSidePanelSplitterKeyDown}
        onSplitterMouseDown={handleSidePanelSplitterMouseDown}
      />

      <SessionActionDialogs
        messages={messages}
        completionPrompts={renderCompletionPrompts?.({
          dirty: lifecycle.dirtyWorkspaceDialog,
          closeout: lifecycle.closeoutDialog,
          onDirtyDecision: lifecycle.resolveDirtyWorkspaceDecision,
          onCloseoutDecision: lifecycle.resolveCloseoutDecision,
        })}
        lifecycleDialogs={lifecycle.dialogProps}
        deleteTargetStandaloneSession={actions.deleteTargetSession}
        onDeleteStandaloneOpenChange={(nextOpen) => {
          if (!nextOpen) actions.setDeleteTargetSession(null);
        }}
        onConfirmDeleteStandalone={(deleteWorktree) => {
          const target = actions.deleteTargetSession;
          if (target) void actions.executeDeleteSession(target, deleteWorktree);
          actions.setDeleteTargetSession(null);
        }}
        alertDialog={alertDialog}
        confirmationDialog={confirmationDialog}
      />
    </section>
  );
}
