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

import { LoadingDialog } from "@/components/ui/loading-dialog";
import { useAlertDialog } from "@/components/ui/use-alert-dialog";
import { useConfirmDialog } from "@/components/ui/use-confirm-dialog";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import { useI18n } from "../../../shared/i18n/i18n";
import { AgentMergePromptDialog } from "../agent-merge-prompt-dialog";
import type { AgentSessionListItem } from "../agent-session-commands";
import {
  AgentsSessionPane,
  type LinkedSessionIssue,
} from "../session-pane/agents-session-pane";
import { StandaloneSessionDeleteDialog } from "../session-pane/standalone-session-delete-dialog";
import { useSessionSubagentsState } from "../session-pane/use-session-subagents-state";
import { SessionSidePanel } from "../session-side-panel/session-side-panel";
import type { SessionSidePanelTab } from "../session-workspace/session-workspace-types";
import { useSessionWorkspaceCache } from "../session-workspace/use-session-workspace-cache";
import { useAgentSessionCompletionFlow } from "../use-agent-session-completion-flow";
import { useSessionToolTabs } from "../use-session-tool-tabs";
import {
  SESSION_SIDE_PANEL_MAX_WIDTH,
  SESSION_SIDE_PANEL_MIN_WIDTH,
  useSplitterDrag,
} from "../use-splitter-drag";
import { useSingleWindowSessionActions } from "./use-single-window-session-actions";
import "./single-window-draft.css";

export interface SingleWindowOpenIssueRequest {
  issueId: number;
  projectId: number;
  sessionId?: number;
  restoreSidePanel?: boolean;
  sidePanelTab?: SessionSidePanelTab;
}

type CompletionFlowResult = ReturnType<typeof useAgentSessionCompletionFlow>;

export interface SingleWindowCompletionPromptsRenderProps {
  dirty: CompletionFlowResult["dirtyWorkspaceDialog"];
  closeout: CompletionFlowResult["closeoutDialog"];
  onDirtyDecision: CompletionFlowResult["resolveDirtyWorkspaceDecision"];
  onCloseoutDecision: CompletionFlowResult["resolveCloseoutDecision"];
}

export interface SingleWindowSessionsPaneProps {
  allSessions: AgentSessionListItem[];
  setAllSessions: Dispatch<SetStateAction<AgentSessionListItem[]>>;
  selectedSession: AgentSessionListItem | null;
  isActivityVisible?: boolean;
  refreshSessions: () => Promise<AgentSessionListItem[]>;
  onSelectSession?: (sessionId: number | null) => void;
  onOpenIssue?: (request: SingleWindowOpenIssueRequest) => void;
  renderCompletionPrompts?: (
    props: SingleWindowCompletionPromptsRenderProps,
  ) => ReactNode;
  emptyStateMessage?: string;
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
  renderCompletionPrompts,
  emptyStateMessage,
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
  const { setSidePanelTab, sidePanelTab } = workspaceCache;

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
  });

  const {
    setIsCompletionLoadingDialogDismissed,
    dirtyWorkspaceDialog,
    closeoutDialog,
    mergePromptSessionId,
    isSubmittingMergePrompt,
    isCompletionLoadingDialogOpen,
    canRenderTransitionButton,
    canRenderTransitionMenu,
    isTransitionPending,
    transitionMenuOptions,
    sessionTransitionPhase,
    acknowledgeSessionAttention,
    handleTransitionAction,
    handleTransitionMainAction,
    resolveDirtyWorkspaceDecision,
    resolveCloseoutDecision,
    handleConfirmMergePrompt,
    handleCloseMergePrompt,
  } = useAgentSessionCompletionFlow({
    projectId: activeProjectId,
    locale,
    messages,
    t,
    allSessions,
    setAllSessions,
    refreshSessions,
    selectedSession,
    linkedIssue,
    confirm,
    showAlert,
    showCommandErrorAlert,
    setIsTransitionMenuOpen,
    isDeletingSession,
    reviewedIssueIdsRef,
    completedIssueIdsRef,
    closedSessionIdsRef,
    resolveProjectIdForSession,
    useRefreshSessionsOnAttention: true,
    onSessionCompleted: clearShellTerminalsForSession,
  });

  const singleWindowTransitionButtonLabel =
    sessionTransitionPhase === "running"
      ? t("agentsFeature.moveToReview")
      : sessionTransitionPhase === "review"
        ? messages.agentsFeature.completionMarkDone
        : null;

  function handleToggleSessionSidePanel() {
    if (!isSessionSidePanelOpen) {
      setSidePanelTab("issue");
    }
    setIsSessionSidePanelOpen((current) => !current);
  }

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
      className={`agents-workspace${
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
        canRenderTransitionButton={canRenderTransitionButton}
        canRenderTransitionMenu={canRenderTransitionMenu}
        isActivityVisible={isActivityVisible}
        isTransitionMenuOpen={isTransitionMenuOpen}
        isTransitionPending={isTransitionPending}
        isDeletingSession={isDeletingSession}
        isRenamingSessionTitle={isRenamingSessionTitle}
        isSidePanelOpen={isSessionSidePanelOpen}
        linkedIssue={linkedIssue}
        cachedSessionIds={cachedSessionIds}
        onAcknowledgeSessionAttention={(sessionId) => {
          void acknowledgeSessionAttention(sessionId);
        }}
        onCloseWorkspaceTab={handleCloseWorkspaceTab}
        onCreateBrowserTab={handleCreateBrowserTabForSession}
        onCreateTerminalTab={handleOpenTerminalPanelForSession}
        onDeleteSession={handleDeleteSession}
        onRenameSessionTitle={handleRenameSessionTitle}
        onSelectWorkspaceTab={workspaceCache.selectWorkspaceTabForSession}
        onOpenFilePath={workspaceCache.openFilePathForSession}
        onOpenSubagentTab={handleOpenSubagentTab}
        onSessionSubagentsChange={handleSessionSubagentsChange}
        onToggleSidePanel={handleToggleSessionSidePanel}
        onToggleTransitionMenu={() =>
          setIsTransitionMenuOpen((current) => !current)
        }
        onTransitionAction={(action) => {
          void handleTransitionAction(action);
        }}
        onTransitionMainAction={(action) => {
          void handleTransitionMainAction(action);
        }}
        projectId={selectedSession.projectId}
        selectedSession={selectedSession}
        sessionWorkspaces={sessionWorkspaces}
        transitionButtonLabel={singleWindowTransitionButtonLabel}
        transitionMenuOptions={transitionMenuOptions}
        transitionPhase={sessionTransitionPhase}
      />

      {isSessionSidePanelOpen ? (
        <>
          <div
            aria-label={messages.agentsFeature.resizeSessionSidePanel}
            aria-orientation="vertical"
            aria-valuemax={SESSION_SIDE_PANEL_MAX_WIDTH}
            aria-valuemin={SESSION_SIDE_PANEL_MIN_WIDTH}
            aria-valuenow={sessionSidePanelWidth}
            className="session-side-panel-splitter"
            role="separator"
            tabIndex={0}
            onMouseDown={handleSidePanelSplitterMouseDown}
            onKeyDown={handleSidePanelSplitterKeyDown}
          />
          <SessionSidePanel
            activeTab={effectiveSidePanelTab}
            activeSubagentId={activeSubagentId}
            dragRegion
            changes={workspaceCache.changes}
            changedFileKinds={workspaceCache.changedFileKinds}
            directoryKinds={workspaceCache.directoryKinds}
            changesErrorMessage={workspaceCache.changesErrorMessage}
            commitHistory={workspaceCache.commitHistory}
            isCommitFromWorktree={workspaceCache.isCommitFromWorktree}
            baseBranch={workspaceCache.baseBranch}
            commitHistoryErrorMessage={workspaceCache.commitHistoryErrorMessage}
            fileTree={workspaceCache.fileTree}
            fileTreeErrorMessage={workspaceCache.fileTreeErrorMessage}
            isCommitHistoryLoading={workspaceCache.isCommitHistoryLoading}
            isChangesLoading={workspaceCache.isChangesLoading}
            isFileTreeLoading={workspaceCache.isFileTreeLoading}
            linkedIssue={linkedIssue}
            session={selectedSession}
            onActiveTabChange={workspaceCache.setSidePanelTab}
            onOpenChangedFile={workspaceCache.openChange}
            onOpenSourceFile={(relativePath) => {
              workspaceCache.openFilePathForSession(
                selectedSession.sessionId,
                relativePath,
              );
            }}
            onOpenCommittedChangedFile={workspaceCache.openCommittedChange}
            onOpenCommitChanges={workspaceCache.openCommitChanges}
            onOpenIssue={(issueId) => {
              onOpenIssue?.({
                issueId,
                projectId: selectedSession.projectId,
                sessionId: selectedSession.sessionId,
                restoreSidePanel: isSessionSidePanelOpen,
                sidePanelTab: effectiveSidePanelTab,
              });
            }}
            onOpenSubagentTab={(subagentId) =>
              handleOpenSubagentTab(selectedSession.sessionId, subagentId)
            }
            onOpenFile={workspaceCache.openFile}
            onDirectoryOpen={workspaceCache.loadDirectory}
            onToggleCommittedChangesExpanded={
              workspaceCache.toggleCommittedChangesExpanded
            }
            onToggleUncommittedChangesExpanded={
              workspaceCache.toggleUncommittedChangesExpanded
            }
            isCommittedChangesExpanded={workspaceCache.committedChangesExpanded}
            isUncommittedChangesExpanded={
              workspaceCache.uncommittedChangesExpanded
            }
            expandedCommitHashes={workspaceCache.expandedCommitHashes}
            onToggleCommit={workspaceCache.toggleCommitExpanded}
            fileTreeOpenFolders={workspaceCache.fileTreeOpenFolders}
            onFileTreeOpenFoldersChange={workspaceCache.setFileTreeOpenFolders}
            isOpeningOriginalSession={openingOriginalSessionSessionIds.includes(
              selectedSession.sessionId,
            )}
            onOpenOriginalSession={handleOpenOriginalSession}
            hasMoreCommitHistory={workspaceCache.hasMoreCommitHistory}
            isLoadingMoreCommitHistory={
              workspaceCache.isLoadingMoreCommitHistory
            }
            loadMoreCommitHistoryErrorMessage={
              workspaceCache.loadMoreCommitHistoryErrorMessage
            }
            onLoadMoreCommitHistory={workspaceCache.loadMoreCommitHistory}
            projectId={selectedSession.projectId}
            subagents={activeSubagents}
            workspacePath={selectedSession.workspacePath}
          />
        </>
      ) : null}

      {renderCompletionPrompts?.({
        dirty: dirtyWorkspaceDialog,
        closeout: closeoutDialog,
        onDirtyDecision: resolveDirtyWorkspaceDecision,
        onCloseoutDecision: resolveCloseoutDecision,
      })}
      <LoadingDialog
        closeLabel={messages.agentsFeature.closeCompletionLoading}
        message={messages.agentsFeature.completionSubmitting}
        open={isCompletionLoadingDialogOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setIsCompletionLoadingDialogDismissed(true);
          }
        }}
      />
      <AgentMergePromptDialog
        open={mergePromptSessionId !== null}
        isSubmitting={isSubmittingMergePrompt}
        onClose={handleCloseMergePrompt}
        onConfirm={handleConfirmMergePrompt}
        messages={messages}
      />
      <StandaloneSessionDeleteDialog
        session={deleteTargetSession}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setDeleteTargetSession(null);
          }
        }}
        onConfirm={(deleteWorktree) => {
          if (deleteTargetSession) {
            clearSubagentsForSession(deleteTargetSession.sessionId);
            void executeDeleteSession(deleteTargetSession, deleteWorktree);
          }
          setDeleteTargetSession(null);
        }}
      />
      {alertDialog}
      {confirmationDialog}
    </section>
  );
}
