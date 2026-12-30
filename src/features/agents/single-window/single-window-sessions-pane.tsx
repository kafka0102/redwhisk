import {
  memo,
  useCallback,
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
import type { AgentSessionListItem } from "../agent-session-commands";
import {
  AgentsSessionPane,
  type LinkedSessionIssue,
} from "../session-pane/agents-session-pane";
import type { SessionAttentionInteractionSource } from "../session-pane/session-attention-interaction";
import { SessionActionDialogs } from "../session-pane/session-action-dialogs";
import type { SessionWorkspaceMemberTab } from "../session-workspace/session-workspace-tabs";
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
  buildCompletionPromptsRenderProps,
  type MemberTabRenderContext,
  type SingleWindowCompletionPromptsRenderProps,
  type SingleWindowOpenIssueRequest,
  type TeamCollabWorkspaceActions,
} from "./single-window-sessions-pane-props";
import { useTeamSubagentWorkspace } from "./use-team-subagent-workspace";
import { useSingleWindowSessionActions } from "./use-single-window-session-actions";
import { useSingleWindowSessionsPaneCallbacks } from "./use-single-window-sessions-pane-callbacks";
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
  onSessionPaneInteraction?: (
    sessionId: number,
    source: SessionAttentionInteractionSource,
  ) => void;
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
  onRetryTeamGate?: (sessionId: number) => void;
  onRerunTeamNote?: (sessionId: number) => void;
  onSkipFailedTeamGate?: (sessionId: number) => void;
  onCancelWorkflow?: (sessionId: number) => void;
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
export const SingleWindowSessionsPane = memo(function SingleWindowSessionsPane(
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

  const selectedIssueId = selectedSession?.issueId ?? null;
  const selectedIssueNumber = selectedSession?.issueNumber ?? 0;
  const selectedIssueTitle = selectedSession?.issueTitle ?? null;
  const selectedIssueStatus = selectedSession?.issueStatus ?? null;
  const linkedIssue: LinkedSessionIssue | null = useMemo(
    () =>
      selectedIssueId !== null && selectedIssueTitle
        ? {
            issueId: selectedIssueId,
            issueNumber: selectedIssueNumber,
            issueTitle: selectedIssueTitle,
            issueStatus: selectedIssueStatus,
          }
        : null,
    [
      selectedIssueId,
      selectedIssueNumber,
      selectedIssueStatus,
      selectedIssueTitle,
    ],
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
  const { selectWorkspaceTabForSession } = workspaceCache;

  const toolTabs = useSessionToolTabs({
    projectId: activeProjectId,
    messages,
    t,
    workspaceCache,
    onCommandError: showCommandErrorAlert,
    resolveProjectIdForSession,
  });

  const {
    teamSubagentContext,
    subagents,
    extraSubagentTabs,
    activeMemberSessionId,
    memberTabs,
    memberSwitchMeta,
    handleOpenDockMemberTab,
    handleOpenDrawerSubagentTab,
  } = useTeamSubagentWorkspace({
    isTeamMode: hasTeamAgentsPanel,
    currentSessionId,
    explicitSwitchLabel: props.activeMemberTabSwitchLabel,
    memberTabsBySessionId: props.memberTabsBySessionId,
    renderMemberTabContent: props.renderMemberTabContent,
    teamMembers: selectedTeamMembers,
    requestedMemberTab,
    onOpenMemberTab,
    sessionsById,
    isActivityVisible,
    workspaceCache,
    t,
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
    standaloneDeleteProgress: actions.deleteProgressDialogProps,
    reviewedIssueIdsRef,
    completedIssueIdsRef,
    closedSessionIdsRef,
    clearShellTerminalsForSession: toolTabs.clearShellTerminalsForSession,
    clearToolTabsForSession: toolTabs.clearToolTabsForSession,
    clearSubagentsForSession: subagents.clearSubagentsForSession,
    removeCachedSession: actions.removeCachedSession,
    resolveProjectIdForSession,
    useRefreshSessionsOnAttention: true,
    onSelectSessionAfterCompletion: onSelectSession,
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

  const {
    teamCollabContent,
    paneCallbacks,
    handleClosePaneWorkspaceTab,
    handleOpenIssueForSelectedSession,
    handleToggleActiveMemberTabDisplayMode,
    handleCloseRightDock,
    handleDeleteStandaloneOpenChange,
    handleConfirmDeleteStandalone,
  } = useSingleWindowSessionsPaneCallbacks({
    hasSelectedSession: selectedSession !== null,
    activeProjectId,
    currentSessionId,
    isActivityVisible,
    activeWorkspaceTab: workspaceCache.activeWorkspaceTab,
    isSessionSidePanelOpen,
    effectiveSidePanelTab: subagents.effectiveSidePanelTab,
    setIsSidePanelOpen: setIsSessionSidePanelOpen,
    setIsTransitionMenuOpen,
    openFilePathForSession: workspaceCache.openFilePathForSession,
    openChangePathForSession: workspaceCache.openChangePathForSession,
    setSidePanelTab: workspaceCache.setSidePanelTab,
    onSessionSubagentsChange: subagents.handleSessionSubagentsChange,
    handleTransitionAction: lifecycle.handleTransitionAction,
    handleTransitionMainAction: lifecycle.handleTransitionMainAction,
    rawTeamCollabContent: props.teamCollabContent,
    renderTeamCollabContent: props.renderTeamCollabContent,
    onOpenIssue,
    onPromoteToWorkflow: props.onPromoteToWorkflow,
    onApproveTeamGate: props.onApproveTeamGate,
    onRetryTeamGate: props.onRetryTeamGate,
    onRerunTeamNote: props.onRerunTeamNote,
    onSkipFailedTeamGate: props.onSkipFailedTeamGate,
    onCancelWorkflow: props.onCancelWorkflow,
    onRerunTeamUpstream: props.onRerunTeamUpstream,
    onRerunReviewWorkflow: props.onRerunReviewWorkflow,
    activeMemberId: memberSwitchMeta.activeMemberId,
    targetMember: memberSwitchMeta.memberSession,
    explicitToggleActiveMemberMode: props.onToggleActiveMemberTabDisplayMode,
    closeTab,
    onCloseMemberTab,
    refreshSessions,
    showCommandErrorAlert,
    deleteTargetSession: actions.deleteTargetSession,
    setDeleteTargetSession: actions.setDeleteTargetSession,
    executeDeleteSession: actions.executeDeleteSession,
  });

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
    teamCollabContent,
    memberTabs,
    extraSubagentTabs,
    activeMemberTabSwitchLabel: memberSwitchMeta.label,
    transitionButtonLabel: singleWindowTransitionButtonLabel,
    subagents,
    workspaceCache,
    toolTabs,
    actions,
    lifecycle,
    onCloseWorkspaceTab: handleClosePaneWorkspaceTab,
    onSessionPaneInteraction: props.onSessionPaneInteraction,
    onDisplayModeSwitchError: showCommandErrorAlert,
    onOpenIssue: handleOpenIssueForSelectedSession,
    onPromoteToWorkflow: props.onPromoteToWorkflow,
    onApproveTeamGate: props.onApproveTeamGate,
    onRetryTeamGate: props.onRetryTeamGate,
    onRerunTeamNote: props.onRerunTeamNote,
    onSkipFailedTeamGate: props.onSkipFailedTeamGate,
    onCancelWorkflow: props.onCancelWorkflow,
    onRerunTeamUpstream: props.onRerunTeamUpstream,
    canRerunReviewWorkflow: props.canRerunReviewWorkflow,
    onRerunReviewWorkflow: props.onRerunReviewWorkflow,
  });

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
        {...paneCallbacks}
        onToggleActiveMemberTabDisplayMode={
          handleToggleActiveMemberTabDisplayMode
        }
      />
      <ExecutionRightDock
        activeMemberSessionId={activeMemberSessionId}
        activeSubagentId={teamSubagentContext.activeSubagentId}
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
        subagentContextKey={teamSubagentContext.contextKey}
        subagentOwnerLabel={teamSubagentContext.ownerLabel}
        subagentOwnerStatus={teamSubagentContext.ownerStatus}
        subagentOwnerTitle={teamSubagentContext.ownerTitle}
        teamMembers={selectedTeamMembers}
        workspaceCache={workspaceCache}
        onClose={handleCloseRightDock}
        onOpenChange={setIsSessionSidePanelOpen}
        onOpenIssue={handleOpenIssueForSelectedSession}
        onOpenMemberTab={handleOpenDockMemberTab}
        onOpenOriginalSession={handleOpenOriginalSession}
        onOpenSubagentTab={handleOpenDrawerSubagentTab}
        onPromoteToWorkflow={paneCallbacks.onPromoteToWorkflow}
        onSplitterKeyDown={handleSidePanelSplitterKeyDown}
        onSplitterMouseDown={handleSidePanelSplitterMouseDown}
      />

      <SessionActionDialogs
        messages={messages}
        completionPrompts={renderCompletionPrompts?.(
          buildCompletionPromptsRenderProps(lifecycle),
        )}
        lifecycleDialogs={lifecycle.dialogProps}
        deleteTargetStandaloneSession={actions.deleteTargetSession}
        onDeleteStandaloneOpenChange={handleDeleteStandaloneOpenChange}
        onConfirmDeleteStandalone={handleConfirmDeleteStandalone}
        alertDialog={alertDialog}
        confirmationDialog={confirmationDialog}
      />
    </section>
  );
});
