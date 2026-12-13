import {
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
import { SessionActionDialogs } from "../session-pane/session-action-dialogs";
import { useSessionSubagentsState } from "../session-pane/use-session-subagents-state";
import type { SessionWorkspaceMemberTab } from "../session-workspace/session-workspace-tabs";
import {
  makeMemberWorkspaceTab,
  parseMemberTabSessionId,
  type SessionSidePanelTab,
} from "../session-workspace/session-workspace-types";
import { ExecutionRightDock } from "../session-side-panel/execution-right-dock";
import type { TeamMemberCardItem } from "../session-side-panel/session-subagent-panel";
import { useSessionWorkspaceCache } from "../session-workspace/use-session-workspace-cache";
import { useSessionLifecycleActions } from "../use-session-lifecycle-actions";
import { useSessionToolTabs } from "../use-session-tool-tabs";
import { useSplitterDrag } from "../use-splitter-drag";
import type { ExecutionDisplayMeta } from "./execution-card-model";
import { useSingleWindowSessionActions } from "./use-single-window-session-actions";
import "./single-window-draft.css";

export interface SingleWindowOpenIssueRequest {
  issueId: number;
  projectId: number;
  sessionId?: number;
  restoreSidePanel?: boolean;
  sidePanelTab?: SessionSidePanelTab;
}

type LifecycleActionsResult = ReturnType<typeof useSessionLifecycleActions>;

export interface SingleWindowCompletionPromptsRenderProps {
  dirty: LifecycleActionsResult["dirtyWorkspaceDialog"];
  closeout: LifecycleActionsResult["closeoutDialog"];
  onDirtyDecision: LifecycleActionsResult["resolveDirtyWorkspaceDecision"];
  onCloseoutDecision: LifecycleActionsResult["resolveCloseoutDecision"];
}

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
  memberTabsBySessionId?: Readonly<Record<number, SessionWorkspaceMemberTab[]>>;
  teamMembersBySessionId?: Readonly<Record<number, TeamMemberCardItem[]>>;
  onPromoteToWorkflow?: (sessionId: number) => void;
  onApproveTeamGate?: (sessionId: number) => void;
  onRerunTeamUpstream?: (sessionId: number) => void;
}

/**
 * 单窗口工作台跨项目 Session 中区宿主：
 * 复用 AgentsSessionPane、SessionSidePanel、LRU 保活池（5 实例 + running 免疫淘汰）、
 * 工作区多 Tab、内联改名、删除确认框与完成流；所有命令与缓存均按每条 Session 自身的
 * session.projectId 路由。
 */
export function SingleWindowSessionsPane({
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
  teamCollabContent,
  memberTabsBySessionId,
  teamMembersBySessionId,
  onPromoteToWorkflow,
  onApproveTeamGate,
  onRerunTeamUpstream,
}: SingleWindowSessionsPaneProps): ReactElement {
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
    sessionSidePanelWidth,
    handleSidePanelSplitterMouseDown,
    handleSidePanelSplitterKeyDown,
  } = useSplitterDrag();

  const sessionsById = useMemo(() => {
    const map = new Map<number, AgentSessionListItem>();
    for (const session of allSessions) {
      map.set(session.sessionId, session);
    }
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
      isActivityVisible && isSessionSidePanelOpen && selectedSession !== null,
    isWorkspaceVisible: isActivityVisible && selectedSession !== null,
    resolveProjectIdForSession,
  });
  const { sidePanelTab } = workspaceCache;

  const {
    terminalPanelStateBySessionId,
    browserTabsBySessionId,
    openingOriginalSessionSessionIds,
    handleOpenTerminalPanelForSession,
    openOriginalSessionTab,
    handleCreateBrowserTabForSession,
    handleCloseWorkspaceTab,
    clearShellTerminalsForSession,
    clearToolTabsForSession,
  } = useSessionToolTabs({
    projectId: activeProjectId,
    messages,
    t,
    workspaceCache,
    onCommandError: showCommandErrorAlert,
    resolveProjectIdForSession,
  });

  const {
    activeSubagents,
    activeSubagentId,
    effectiveSidePanelTab,
    handleSessionSubagentsChange,
    handleOpenSubagentTab,
    clearSubagentsForSession,
  } = useSessionSubagentsState({
    currentSessionId,
    activeWorkspaceTab: workspaceCache.activeWorkspaceTab,
    sidePanelTab,
    openSubagentTabForSession: workspaceCache.openSubagentTabForSession,
    hasTeamAgentsPanel,
  });

  const handleOpenOriginalSession = useCallback(
    (session: AgentSessionListItem) => {
      void openOriginalSessionTab(session);
    },
    [openOriginalSessionTab],
  );

  const {
    cachedSessionIds,
    sessionWorkspaces,
    removeCachedSession,
    isDeletingSession,
    deleteTargetSession,
    setDeleteTargetSession,
    isRenamingSessionTitle,
    handleRenameSessionTitle,
    handleDeleteSession,
    executeDeleteSession,
  } = useSingleWindowSessionActions({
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
    terminalPanelStateBySessionId,
    browserTabsBySessionId,
    clearToolTabsForSession,
    clearSubagentsForSession,
  });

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
    isDeletingStandaloneSession: isDeletingSession,
    reviewedIssueIdsRef,
    completedIssueIdsRef,
    closedSessionIdsRef,
    clearShellTerminalsForSession,
    clearToolTabsForSession,
    clearSubagentsForSession,
    removeCachedSession,
    resolveProjectIdForSession,
    useRefreshSessionsOnAttention: true,
    onSelectSessionAfterLinkedDelete: onSelectSession,
    onLinkedIssueDeleted,
    onLinkedIssueReturnedToBacklog,
  });

  const singleWindowTransitionButtonLabel =
    lifecycle.sessionTransitionPhase === "running"
      ? t("agentsFeature.moveToReview")
      : lifecycle.sessionTransitionPhase === "review"
        ? messages.agentsFeature.completionMarkDone
        : null;

  const activeMemberSessionId = parseMemberTabSessionId(
    workspaceCache.activeWorkspaceTab,
  );
  const handleOpenIssueForSelectedSession = useMemo(() => {
    if (!selectedSession || !onOpenIssue) {
      return undefined;
    }
    const { projectId, sessionId } = selectedSession;
    return (issueId: number) => {
      onOpenIssue({
        issueId,
        projectId,
        sessionId,
        restoreSidePanel: isSessionSidePanelOpen,
        sidePanelTab: effectiveSidePanelTab,
      });
    };
  }, [
    effectiveSidePanelTab,
    isSessionSidePanelOpen,
    onOpenIssue,
    selectedSession,
  ]);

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

  return (
    <section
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
        layoutMode="single-row"
        executionKind={selectedExecutionMeta?.kind}
        teamName={selectedExecutionMeta?.teamName}
        hasWaitingApprovalGate={
          selectedExecutionMeta?.activeNodeStatus === "waiting_approval"
        }
        teamCollabContent={teamCollabContent}
        memberTabs={memberTabsBySessionId?.[selectedSession.sessionId]}
        canRenderSidePanelToggle={false}
        canRenderTransitionButton={lifecycle.canRenderTransitionButton}
        canRenderTransitionMenu={lifecycle.canRenderTransitionMenu}
        isActivityVisible={isActivityVisible}
        isTransitionMenuOpen={isTransitionMenuOpen}
        isTransitionPending={lifecycle.isTransitionPending}
        isCompletingStandalone={lifecycle.isCompletingStandalone}
        isDeletingSession={lifecycle.isDeletingAnySession}
        isRenamingSessionTitle={isRenamingSessionTitle}
        isSidePanelOpen={isSessionSidePanelOpen}
        linkedIssue={linkedIssue}
        cachedSessionIds={cachedSessionIds}
        onAcknowledgeSessionAttention={(sessionId) => {
          void lifecycle.acknowledgeSessionAttention(sessionId);
        }}
        onCloseWorkspaceTab={handleCloseWorkspaceTab}
        onCreateBrowserTab={handleCreateBrowserTabForSession}
        onCreateTerminalTab={handleOpenTerminalPanelForSession}
        onCompleteStandaloneSession={lifecycle.handleCompleteStandaloneSession}
        onDeleteLinkedIssue={lifecycle.handleRequestDeleteLinkedIssue}
        onDeleteSession={handleDeleteSession}
        onDisplayModeSwitchError={showCommandErrorAlert}
        onRenameSessionTitle={handleRenameSessionTitle}
        onSelectWorkspaceTab={workspaceCache.selectWorkspaceTabForSession}
        onOpenFilePath={workspaceCache.openFilePathForSession}
        onOpenSubagentTab={handleOpenSubagentTab}
        onSessionSubagentsChange={handleSessionSubagentsChange}
        onToggleSidePanel={() => setIsSessionSidePanelOpen((c) => !c)}
        onOpenIssue={handleOpenIssueForSelectedSession}
        onPromoteToWorkflow={
          onPromoteToWorkflow
            ? () => onPromoteToWorkflow(selectedSession.sessionId)
            : undefined
        }
        onApproveTeamGate={
          onApproveTeamGate
            ? () => onApproveTeamGate(selectedSession.sessionId)
            : undefined
        }
        onRerunTeamUpstream={
          onRerunTeamUpstream
            ? () => onRerunTeamUpstream(selectedSession.sessionId)
            : undefined
        }
        onCloseTransitionMenu={() => setIsTransitionMenuOpen(false)}
        onToggleTransitionMenu={() =>
          setIsTransitionMenuOpen((current) => !current)
        }
        onTransitionAction={(action) => {
          void lifecycle.handleTransitionAction(action);
        }}
        onTransitionMainAction={(action) => {
          void lifecycle.handleTransitionMainAction(action);
        }}
        projectId={selectedSession.projectId}
        selectedSession={selectedSession}
        sessionWorkspaces={sessionWorkspaces}
        transitionButtonLabel={singleWindowTransitionButtonLabel}
        transitionMenuOptions={lifecycle.transitionMenuOptions}
        transitionPhase={lifecycle.sessionTransitionPhase}
      />

      <ExecutionRightDock
        activeMemberSessionId={activeMemberSessionId}
        activeSubagentId={activeSubagentId}
        activeSubagents={activeSubagents}
        effectiveSidePanelTab={effectiveSidePanelTab}
        executionKind={selectedExecutionMeta?.kind}
        isOpen={isSessionSidePanelOpen}
        isOpeningOriginalSession={openingOriginalSessionSessionIds.includes(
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
            workspaceCache.selectWorkspaceTabForSession(
              selectedSession.sessionId,
              makeMemberWorkspaceTab(member.sessionId),
            );
          }
        }}
        onOpenOriginalSession={handleOpenOriginalSession}
        onOpenSubagentTab={(subagentId) =>
          handleOpenSubagentTab(selectedSession.sessionId, subagentId)
        }
        onPromoteToWorkflow={
          onPromoteToWorkflow
            ? () => onPromoteToWorkflow(selectedSession.sessionId)
            : undefined
        }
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
        deleteTargetStandaloneSession={deleteTargetSession}
        onDeleteStandaloneOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setDeleteTargetSession(null);
          }
        }}
        onConfirmDeleteStandalone={(deleteWorktree) => {
          if (deleteTargetSession) {
            void executeDeleteSession(deleteTargetSession, deleteWorktree);
          }
          setDeleteTargetSession(null);
        }}
        alertDialog={alertDialog}
        confirmationDialog={confirmationDialog}
      />
    </section>
  );
}
