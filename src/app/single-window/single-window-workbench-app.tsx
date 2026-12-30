import {
  lazy,
  Suspense,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
} from "react";

import { AlertDialog } from "@/components/ui/alert-dialog";
import { CenteredLoading } from "@/components/ui/centered-loading";
import { Toaster } from "../../components/ui/sonner";
import type { SingleWindowCompletionPromptsRenderProps } from "../../features/agents/single-window/single-window-sessions-pane";
import { SingleWindowDraftView } from "../../features/agents/single-window/single-window-draft-view";
import type { ExecutionDisplayMeta } from "../../features/agents/single-window/execution-card-model";
import {
  OPEN_AGENT_SESSION_EVENT,
  type OpenAgentSessionEventPayload,
} from "../../features/agents/session-notifications/session-monitor-commands";
import { useAgentSessionNotifications } from "../../features/agents/session-notifications/use-agent-session-notifications";
import { useSingleWindowWorkflowBridge } from "../../features/agents/workflow-run/use-single-window-workflow-bridge";
import type { SourceFileOpenRequest } from "../../features/code/use-consume-source-file-open-request";
import { IssueCompletionPrompts } from "../../features/issues/issue-completion/issue-completion-prompts";
import { CreateProjectDialog } from "../../features/project/create-project-dialog";
import { useI18n } from "../../shared/i18n/i18n";
import { useTauriEvent } from "../../shared/tauri-event/use-tauri-event";
import { PAGE_CENTER_TOASTER_ID } from "../../shared/toast";
import { useAppWindowFocusRef } from "../../shared/window/use-app-window-focus";
import { useWindowFullscreen } from "../../shared/window/use-window-fullscreen";
import { SingleWindowActivityBar } from "./single-window-activity-bar";
import { SingleWindowHeader } from "./single-window-header";
import { SingleWindowIssuesView } from "./single-window-issues-view";
import { SingleWindowQuickJumpDialog } from "./single-window-quick-jump-dialog";
import { SingleWindowSidebar } from "./single-window-sidebar";
import { SingleWindowTerminalsHost } from "./single-window-terminals-host";
import { SingleWindowWorkspaceProjectView } from "./single-window-workspace-project-view";
import { useAttentionHubSync } from "./use-attention-hub-sync";
import { useConfirmReturnScroll } from "./use-confirm-return-scroll";
import { useSingleWindowQuickJumpShortcut } from "./use-single-window-quick-jump-shortcut";
import { useSingleWindowSessionRename } from "./use-single-window-session-rename";
import { useSingleWindowWorkbench } from "./use-single-window-workbench";
import {
  createWorkflowBridgeIdSetsStore,
  loadLocalIssuesForPromote,
  useSingleWindowWorkbenchCallbacks,
} from "./use-single-window-workbench-callbacks";
import "./single-window-workbench-styles.css";
import "./single-window-workbench.css";

const UnifiedSettingsActivity = lazy(async () => {
  const module =
    await import("../../features/settings/unified-settings-activity");
  return { default: module.UnifiedSettingsActivity };
});

const StudioActivity = lazy(async () => {
  const module = await import("../../features/studio/studio-activity");
  return { default: module.StudioActivity };
});

const SingleWindowSessionsPane = lazy(async () => {
  const module =
    await import("../../features/agents/single-window/single-window-sessions-pane");
  return { default: module.SingleWindowSessionsPane };
});

function renderCompletionPrompts(
  promptProps: SingleWindowCompletionPromptsRenderProps,
): ReactElement {
  return (
    <IssueCompletionPrompts
      dirty={promptProps.dirty}
      closeout={promptProps.closeout}
      remoteCloseRetry={promptProps.remoteCloseRetry}
      onDirtyDecision={promptProps.onDirtyDecision}
      onCloseoutDecision={promptProps.onCloseoutDecision}
      onRemoteCloseRetryDecision={promptProps.onRemoteCloseRetryDecision}
    />
  );
}

export interface SingleWindowWorkbenchAppProps {
  executionMetaBySessionId?: Readonly<Record<number, ExecutionDisplayMeta>>;
}

export function SingleWindowWorkbenchApp({
  executionMetaBySessionId,
}: SingleWindowWorkbenchAppProps = {}): ReactElement {
  const { messages, t } = useI18n();
  const [workflowSetsStore] = useState(createWorkflowBridgeIdSetsStore);
  const {
    externalWaitingIds,
    externalSoftTriggerIds,
    hiddenWorkflowSessionIds,
  } = useSyncExternalStore(
    workflowSetsStore.subscribe,
    workflowSetsStore.getSnapshot,
    workflowSetsStore.getServerSnapshot,
  );
  const workbench = useSingleWindowWorkbench({
    externalWaitingConfirmSessionIds: externalWaitingIds,
    externalSoftConfirmTriggerSessionIds: externalSoftTriggerIds,
    hiddenSessionIds: hiddenWorkflowSessionIds,
  });
  const handleRenameSession = useSingleWindowSessionRename({
    allSessions: workbench.allSessions,
    setAllSessions: workbench.setAllSessions,
    refreshSessions: workbench.refreshSessions,
  });
  const [quickJumpOpen, setQuickJumpOpen] = useState(false);
  const sourceFileRequestIdRef = useRef(0);
  const [sourceFileOpenRequest, setSourceFileOpenRequest] =
    useState<SourceFileOpenRequest | null>(null);
  const isAppWindowFocusedRef = useAppWindowFocusRef();
  const isWindowFullscreen = useWindowFullscreen();
  const isSessionsView = workbench.activeView === "sessions";
  const isDraftActive = isSessionsView && workbench.draftProject !== null;

  const {
    handleRequestAddProject,
    handleSelectPrimaryView,
    handleSelectProjectScope,
    jumpToProjectView,
  } = workbench;
  const onRequestAddProject = useCallback(() => {
    void handleRequestAddProject();
  }, [handleRequestAddProject]);
  const activateSessionsView = useCallback(() => {
    handleSelectPrimaryView("sessions");
  }, [handleSelectPrimaryView]);
  const resetProjectScopeToAll = useCallback(() => {
    handleSelectProjectScope("all");
  }, [handleSelectProjectScope]);

  const workflowBridge = useSingleWindowWorkflowBridge({
    projects: workbench.projects,
    allSessions: workbench.allSessions,
    selectedSessionId: workbench.selectedSessionId,
    activeView: workbench.activeView,
    isDraftActive,
    projectScope: workbench.projectScope,
    unreadAttentionSessionIds: workbench.unreadAttentionSessionIds,
    attentionBadgeCount: workbench.attentionBadgeCount,
    attentionContext: workbench.attentionContext,
    pendingPermissionSessionIds:
      workbench.attentionContext.pendingPermissionSessionIds,
    externalExecutionMetaBySessionId: executionMetaBySessionId,
    setSelectedSessionId: workbench.setSelectedSessionId,
    onSelectRealSession: workbench.handleSelectSession,
    onOpenRealSessionById: workbench.openSessionById,
    onActivateSessionsView: activateSessionsView,
    onClearDraftSession: workbench.clearDraftSession,
    onResetProjectScopeToAll: resetProjectScopeToAll,
    onTouchProjectMru: workbench.touchProjectMru,
    refreshSessions: workbench.refreshSessions,
    loadLocalIssues: loadLocalIssuesForPromote,
    onNoticeError: workbench.handleDraftSubmitError,
  });
  const workflowRunsForNotifications = useMemo(
    () =>
      workflowBridge.runs.map(({ run, nodes }) => ({
        id: run.id,
        status: run.status,
        activeNodeId: run.activeNodeId,
        nodes: nodes.map((n) => ({
          nodeId: n.nodeId,
          name: n.name,
          nodeType: n.nodeType,
          sessionId: n.sessionId,
        })),
      })),
    [workflowBridge.runs],
  );
  useAgentSessionNotifications({
    projects: workbench.projects,
    sessions: workbench.allSessions,
    workflowRuns: workflowRunsForNotifications,
    activeWorkflowRunId: workflowBridge.activeWorkflowRunId,
  });

  useLayoutEffect(() => {
    workflowSetsStore.update(
      workflowBridge.externalWaitingConfirmSessionIds,
      workflowBridge.completedSoftTriggerSessionIds,
      workflowBridge.hiddenSessionIds,
    );
  }, [
    workflowBridge.completedSoftTriggerSessionIds,
    workflowBridge.externalWaitingConfirmSessionIds,
    workflowBridge.hiddenSessionIds,
    workflowSetsStore,
  ]);

  const confirmReturnScroll = useConfirmReturnScroll({
    activeView: workbench.activeView,
    isDraftActive,
    allSessions: workbench.allSessions,
    projectedSessions: workflowBridge.projectedSessions,
    effectiveSelectedSession: workflowBridge.effectiveSelectedSession,
    attentionContext: workflowBridge.attentionContext,
    executionMetaBySessionId: workflowBridge.executionMetaBySessionId,
    runsByDisplaySessionId: workflowBridge.runsByDisplaySessionId,
    resolveDisplaySessionId: workflowBridge.resolveDisplaySessionId,
    onSelectSession: workflowBridge.handleSelectSession,
    onOpenSessionById: workflowBridge.handleOpenSessionById,
    onSelectPrimaryView: workbench.handleSelectPrimaryView,
  });

  useTauriEvent<OpenAgentSessionEventPayload>(
    OPEN_AGENT_SESSION_EVENT,
    (payload) => {
      void confirmReturnScroll.handleOpenSessionById(payload.sessionId);
    },
  );

  useAttentionHubSync({
    projects: workbench.projects,
    sessions: workflowBridge.projectedSessions,
    projectScope: workbench.projectScope,
    attentionContext: workflowBridge.attentionContext,
    executionMetaBySessionId: workflowBridge.executionMetaBySessionId,
    runsByDisplaySessionId: workflowBridge.runsByDisplaySessionId,
    externalWaitingConfirmSessionIds:
      workflowBridge.externalWaitingConfirmSessionIds,
    softUnreadSyntheticIds: workflowBridge.softUnreadSyntheticIds,
    completedSoftTriggerSessionIds:
      workflowBridge.completedSoftTriggerSessionIds,
  });

  const {
    handleSessionPaneInteraction,
    handleToggleQuickJump,
    handleQuickJumpSelect,
    handleOpenChangedSourceFile,
    handleOpenDraftSettings,
    handleOpenAgentSession,
    handleOpenProjectSettingsLabels,
    handleOpenProjectSettings,
    handleCloseCreateProjectDraft,
    handleDismissNoticeError,
  } = useSingleWindowWorkbenchCallbacks({
    isAppWindowFocusedRef,
    emitConfirmScrollById: confirmReturnScroll.emitConfirmScrollForSessionById,
    markSessionAttentionRead: workbench.markSessionAttentionRead,
    acknowledgeCompleted: workflowBridge.acknowledgeCompleted,
    handleOpenSessionById: confirmReturnScroll.handleOpenSessionById,
    openStudioSection: workbench.openStudioSection,
    openSettingsSection: workbench.openSettingsSection,
    setCreateProjectDraft: workbench.setCreateProjectDraft,
    dismissNoticeError: workbench.dismissNoticeError,
    jumpToProjectView,
    setQuickJumpOpen,
    handleSelectPrimaryView,
    sourceFileRequestIdRef,
    setSourceFileOpenRequest,
  });

  useSingleWindowQuickJumpShortcut({
    onToggle: handleToggleQuickJump,
  });

  const isSessionsPaneVisible = isSessionsView && !isDraftActive;
  const shouldKeepSessionsPaneMounted =
    isSessionsPaneVisible || workflowBridge.effectiveSelectedSession !== null;

  const loadingFallback = (
    <CenteredLoading
      className="activity-surface__loading"
      label={messages.settings.loading}
    />
  );

  return (
    <div
      className={`app-shell sw-workbench${
        isWindowFullscreen ? " sw-workbench--window-fullscreen" : ""
      }`}
      aria-label={t("singleWindow.workbenchAriaLabel")}
    >
      <SingleWindowHeader
        projects={workbench.projects}
        projectScope={workbench.projectScope}
        onSelectProjectScope={workbench.handleSelectProjectScope}
        onRequestAddProject={onRequestAddProject}
      />

      <SingleWindowActivityBar
        activeView={workbench.activeView}
        executionAttentionCount={workflowBridge.attentionBadgeCount}
        onSelectPrimaryView={confirmReturnScroll.handleSelectPrimaryView}
      />

      <div className="workbench__content sw-workbench-body">
        {isSessionsView ? (
          <SingleWindowSidebar
            projects={workbench.projects}
            allSessions={workflowBridge.projectedSessions}
            projectScope={workbench.projectScope}
            execPanelFocus={workbench.execPanelFocus}
            execActiveFilter={workbench.execActiveFilter}
            attentionContext={workflowBridge.attentionContext}
            unreadAttentionSessionIds={workflowBridge.unreadAttentionSessionIds}
            executionMetaBySessionId={workflowBridge.executionMetaBySessionId}
            selectedSessionId={workflowBridge.effectiveSelectedSessionId}
            isDraftActive={isDraftActive}
            onStartDraft={workbench.handleStartDraft}
            onChangePanelFocus={workbench.setExecPanelFocus}
            onSelectActiveFilter={workbench.setExecActiveFilter}
            onSelectSession={confirmReturnScroll.handleSelectSession}
            onRenameSession={handleRenameSession}
            onRequestAddProject={onRequestAddProject}
          />
        ) : null}

        <main className="sw-main">
          <div className="sw-main-content">
            {workbench.draftProject ? (
              <div className="activity-keep-alive-host" hidden={!isDraftActive}>
                <SingleWindowDraftView
                  key={workbench.draftProject.id}
                  project={workbench.draftProject}
                  isVisible={isDraftActive}
                  onSessionCreated={workbench.handleDraftSessionCreated}
                  onSubmitError={workbench.handleDraftSubmitError}
                  onOpenSettings={handleOpenDraftSettings}
                />
              </div>
            ) : null}

            {shouldKeepSessionsPaneMounted ? (
              <div
                className="activity-keep-alive-host"
                hidden={!isSessionsPaneVisible}
              >
                <Suspense fallback={loadingFallback}>
                  <SingleWindowSessionsPane
                    {...workflowBridge.sessionsPaneProps}
                    setAllSessions={workbench.setAllSessions}
                    isActivityVisible={isSessionsPaneVisible}
                    refreshSessions={workbench.refreshSessions}
                    onSessionPaneInteraction={handleSessionPaneInteraction}
                    onOpenIssue={workbench.handleOpenIssueFromSession}
                    onLinkedIssueDeleted={workbench.handleLinkedIssueDeleted}
                    onLinkedIssueReturnedToBacklog={
                      workbench.handleLinkedIssueReturnedToBacklog
                    }
                    renderCompletionPrompts={renderCompletionPrompts}
                  />
                </Suspense>
              </div>
            ) : null}

            {workbench.activeView === "issues" ? (
              <SingleWindowIssuesView
                projects={workbench.projects}
                projectScope={workbench.projectScope}
                issuesDrill={workbench.issuesDrill}
                requestedIssue={workbench.requestedIssue}
                issueCreateRequest={workbench.issueCreateRequest}
                issuesReturnSignal={workbench.issuesReturnSignal}
                globalIssueCount={workbench.globalIssueCount}
                onGlobalIssueCountChange={workbench.setGlobalIssueCount}
                prsOpenDetail={workbench.prsOpenDetail}
                onPrOpenDetailConsumed={workbench.clearPrOpenDetail}
                onAnchorProject={workbench.handleSelectProjectScope}
                onRequestAddProject={onRequestAddProject}
                onOpenAgentSession={handleOpenAgentSession}
                onOpenChangeRequest={workbench.openChangeRequestInProject}
                onOpenIssueInProject={workbench.openIssueInProject}
                onCreateIssueInProject={workbench.openCreateIssueInProject}
                onExitIssuesDrill={workbench.exitIssuesDrill}
                onOpenProjectSettingsLabels={handleOpenProjectSettingsLabels}
                onOpenProjectSettings={handleOpenProjectSettings}
              />
            ) : null}

            {workbench.activeView === "code" ||
            workbench.activeView === "changes" ? (
              <SingleWindowWorkspaceProjectView
                mode={workbench.activeView}
                projects={workbench.projects}
                projectScope={workbench.projectScope}
                effectiveProject={workbench.effectiveWorkspaceProject}
                sourceFileOpenRequest={sourceFileOpenRequest}
                onSelectWorkspaceProject={
                  workbench.handleSelectWorkspaceProject
                }
                onBackToWorkspaceProjectList={
                  workbench.handleBackToWorkspaceProjectList
                }
                onRequestAddProject={onRequestAddProject}
                onOpenAgentSession={handleOpenAgentSession}
                onOpenChangedSourceFile={handleOpenChangedSourceFile}
              />
            ) : null}

            <SingleWindowTerminalsHost
              activeView={workbench.activeView}
              projectScope={workbench.projectScope}
              projects={workbench.projects}
              allSessions={workbench.allSessions}
              mruProjectIds={workbench.mruProjectIds}
              openedTerminalProjectIds={workbench.openedTerminalProjectIds}
              projectTerminalsStateByProjectId={
                workbench.projectTerminalsStateByProjectId
              }
              onTouchProjectMru={workbench.touchProjectMru}
              onMarkTerminalProjectOpened={workbench.markTerminalProjectOpened}
              onSyncTerminalProjectActiveState={
                workbench.syncTerminalProjectActiveState
              }
              onRequestAddProject={onRequestAddProject}
              onProjectTerminalsStateChange={
                workbench.handleProjectTerminalsStateChange
              }
            />

            {workbench.activeView === "studio" ? (
              <Suspense fallback={loadingFallback}>
                <StudioActivity
                  activeSection={workbench.activeStudioSection}
                  onSectionChange={workbench.setActiveStudioSection}
                  activeProject={workbench.effectiveWorkspaceProject}
                />
              </Suspense>
            ) : null}

            {workbench.activeView === "settings" ? (
              <Suspense fallback={loadingFallback}>
                <UnifiedSettingsActivity
                  activeSection={workbench.activeSettingsSection}
                  onSectionChange={workbench.setActiveSettingsSection}
                  projects={workbench.projects}
                  activeProject={workbench.effectiveWorkspaceProject}
                  onProjectUpdated={workbench.handleProjectUpdated}
                  onProjectRemoved={workbench.handleProjectRemoved}
                />
              </Suspense>
            ) : null}
          </div>
        </main>
      </div>

      <Toaster />
      <Toaster
        id={PAGE_CENTER_TOASTER_ID}
        className="toaster toaster--center"
        position="top-center"
      />

      {workbench.createProjectDraft ? (
        <CreateProjectDialog
          key={workbench.createProjectDraft.repoPath}
          initialDraft={workbench.createProjectDraft}
          onClose={handleCloseCreateProjectDraft}
          onCreate={workbench.handleCreateProjectConfirmed}
        />
      ) : null}

      {workbench.noticeError ? (
        <AlertDialog
          acknowledgeLabel={t("alertDialog.confirm")}
          message={workbench.noticeError}
          open
          type="error"
          onOpenChange={handleDismissNoticeError}
        />
      ) : null}

      <SingleWindowQuickJumpDialog
        open={quickJumpOpen}
        onOpenChange={setQuickJumpOpen}
        projects={workbench.projects}
        onSelectProjectTab={handleQuickJumpSelect}
      />

      {workflowBridge.dialogsNode}
    </div>
  );
}
