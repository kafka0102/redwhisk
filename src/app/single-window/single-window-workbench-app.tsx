import { PanelLeftOpen } from "lucide-react";
import {
  lazy,
  Suspense,
  useCallback,
  useRef,
  useState,
  type ReactElement,
} from "react";

import { AlertDialog } from "@/components/ui/alert-dialog";
import { Toaster } from "../../components/ui/sonner";
import { SingleWindowDraftView } from "../../features/agents/single-window/single-window-draft-view";
import type { ExecutionDisplayMeta } from "../../features/agents/single-window/execution-card-model";
import { SingleWindowSessionsPane } from "../../features/agents/single-window/single-window-sessions-pane";
import { useAgentSessionNotifications } from "../../features/agents/session-notifications/use-agent-session-notifications";
import type { ChangedSourceFileOpenRequest } from "../../features/changes/changes-activity";
import type { SourceFileOpenRequest } from "../../features/code/use-consume-source-file-open-request";
import { IssueCompletionPrompts } from "../../features/issues/issue-completion/issue-completion-prompts";
import { CreateProjectDialog } from "../../features/project/create-project-dialog";
import { useI18n } from "../../shared/i18n/i18n";
import { PAGE_CENTER_TOASTER_ID } from "../../shared/toast";
import { useWindowFullscreen } from "../../shared/window/use-window-fullscreen";
import { SingleWindowActivityBar } from "./single-window-activity-bar";
import { SingleWindowHeader } from "./single-window-header";
import { SingleWindowIssuesView } from "./single-window-issues-view";
import { SingleWindowQuickJumpDialog } from "./single-window-quick-jump-dialog";
import { SingleWindowSidebar } from "./single-window-sidebar";
import { SingleWindowTerminalsHost } from "./single-window-terminals-host";
import type { SingleWindowQuickJumpTarget } from "./single-window-types";
import { SingleWindowWorkspaceProjectView } from "./single-window-workspace-project-view";
import { useSingleWindowQuickJumpShortcut } from "./use-single-window-quick-jump-shortcut";
import { useSingleWindowSessionRename } from "./use-single-window-session-rename";
import { useSingleWindowSidebarCollapseShortcut } from "./use-single-window-sidebar-collapse-shortcut";
import { useSingleWindowWorkbench } from "./use-single-window-workbench";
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

export interface SingleWindowWorkbenchAppProps {
  executionMetaBySessionId?: Readonly<Record<number, ExecutionDisplayMeta>>;
}

export function SingleWindowWorkbenchApp({
  executionMetaBySessionId,
}: SingleWindowWorkbenchAppProps = {}): ReactElement {
  const { messages, t } = useI18n();
  const workbench = useSingleWindowWorkbench();
  useAgentSessionNotifications({
    projects: workbench.projects,
    sessions: workbench.allSessions,
  });
  const handleRenameSession = useSingleWindowSessionRename({
    allSessions: workbench.allSessions,
    setAllSessions: workbench.setAllSessions,
    refreshSessions: workbench.refreshSessions,
  });
  const [quickJumpOpen, setQuickJumpOpen] = useState(false);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const sourceFileRequestIdRef = useRef(0);
  const [sourceFileOpenRequest, setSourceFileOpenRequest] =
    useState<SourceFileOpenRequest | null>(null);
  const isWindowFullscreen = useWindowFullscreen();
  const isSessionsView = workbench.activeView === "sessions";

  const handleToggleQuickJump = useCallback(() => {
    setQuickJumpOpen((current) => !current);
  }, []);

  const handleToggleSidebarCollapse = useCallback(() => {
    setIsSidebarCollapsed((current) => !current);
  }, []);

  useSingleWindowQuickJumpShortcut({
    onToggle: handleToggleQuickJump,
  });
  useSingleWindowSidebarCollapseShortcut(handleToggleSidebarCollapse, {
    enabled: isSessionsView,
  });

  const { handleSelectPrimaryView, jumpToProjectView } = workbench;
  const handleQuickJumpSelect = useCallback(
    (projectId: number, target: SingleWindowQuickJumpTarget) => {
      jumpToProjectView(projectId, target);
      setQuickJumpOpen(false);
    },
    [jumpToProjectView],
  );

  const handleOpenChangedSourceFile = useCallback(
    (request: ChangedSourceFileOpenRequest) => {
      sourceFileRequestIdRef.current += 1;
      setSourceFileOpenRequest({
        filePath: request.filePath,
        requestId: sourceFileRequestIdRef.current,
        workspacePath: request.workspacePath,
      });
      handleSelectPrimaryView("code");
    },
    [handleSelectPrimaryView],
  );

  const isDraftActive = isSessionsView && workbench.draftProject !== null;
  const isSessionsPaneVisible = isSessionsView && !isDraftActive;
  const shouldKeepSessionsPaneMounted =
    isSessionsPaneVisible || workbench.selectedSession !== null;

  const loadingFallback = (
    <p className="activity-surface__loading" role="status">
      {messages.settings.loading}
    </p>
  );

  return (
    <div
      className={`app-shell sw-workbench${
        isSidebarCollapsed ? " sw-workbench--sidebar-collapsed" : ""
      }${isWindowFullscreen ? " sw-workbench--window-fullscreen" : ""}`}
      aria-label={t("singleWindow.workbenchAriaLabel")}
    >
      <SingleWindowHeader
        projects={workbench.projects}
        projectScope={workbench.projectScope}
        onSelectProjectScope={workbench.handleSelectProjectScope}
        onRequestAddProject={() => {
          void workbench.handleRequestAddProject();
        }}
      />

      <SingleWindowActivityBar
        activeView={workbench.activeView}
        executionAttentionCount={workbench.attentionBadgeCount}
        onSelectPrimaryView={workbench.handleSelectPrimaryView}
      />

      <div className="workbench__content sw-workbench-body">
        {isSessionsView ? (
          <SingleWindowSidebar
            projects={workbench.projects}
            allSessions={workbench.allSessions}
            projectScope={workbench.projectScope}
            execPanelFocus={workbench.execPanelFocus}
            execActiveFilter={workbench.execActiveFilter}
            attentionContext={workbench.attentionContext}
            unreadAttentionSessionIds={workbench.unreadAttentionSessionIds}
            executionMetaBySessionId={executionMetaBySessionId}
            selectedSessionId={workbench.selectedSessionId}
            isDraftActive={isDraftActive}
            isCollapsed={isSidebarCollapsed}
            onToggleCollapse={handleToggleSidebarCollapse}
            onStartDraft={workbench.handleStartDraft}
            onChangePanelFocus={workbench.setExecPanelFocus}
            onSelectActiveFilter={workbench.setExecActiveFilter}
            onSelectSession={workbench.handleSelectSession}
            onRenameSession={handleRenameSession}
            onRequestAddProject={() => {
              void workbench.handleRequestAddProject();
            }}
          />
        ) : null}

        <main className="sw-main">
          {isSessionsView && isSidebarCollapsed ? (
            <div
              className="sw-collapsed-expand-anchor"
              data-tauri-drag-region="false"
            >
              <button
                type="button"
                className="sw-icon-btn sw-sidebar-expand-btn"
                aria-label={t("singleWindow.expandSidebarButton")}
                title={t("singleWindow.expandSidebarButton")}
                onClick={handleToggleSidebarCollapse}
              >
                <PanelLeftOpen aria-hidden="true" size={15} strokeWidth={1.8} />
              </button>
            </div>
          ) : null}

          <div className="sw-main-content">
            {isDraftActive && workbench.draftProject ? (
              <SingleWindowDraftView
                key={workbench.draftProject.id}
                project={workbench.draftProject}
                onSessionCreated={workbench.handleDraftSessionCreated}
                onSubmitError={workbench.handleDraftSubmitError}
                onOpenSettings={() => {
                  workbench.openStudioSection("agents");
                }}
              />
            ) : null}

            {shouldKeepSessionsPaneMounted ? (
              <div
                className="activity-keep-alive-host"
                hidden={!isSessionsPaneVisible}
              >
                <SingleWindowSessionsPane
                  allSessions={workbench.allSessions}
                  setAllSessions={workbench.setAllSessions}
                  selectedSession={workbench.selectedSession}
                  isActivityVisible={isSessionsPaneVisible}
                  refreshSessions={workbench.refreshSessions}
                  onSelectSession={workbench.setSelectedSessionId}
                  onOpenIssue={workbench.handleOpenIssueFromSession}
                  onLinkedIssueDeleted={workbench.handleLinkedIssueDeleted}
                  onLinkedIssueReturnedToBacklog={
                    workbench.handleLinkedIssueReturnedToBacklog
                  }
                  renderCompletionPrompts={(promptProps) => (
                    <IssueCompletionPrompts
                      dirty={promptProps.dirty}
                      closeout={promptProps.closeout}
                      onDirtyDecision={promptProps.onDirtyDecision}
                      onCloseoutDecision={promptProps.onCloseoutDecision}
                    />
                  )}
                />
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
                onRequestAddProject={() => {
                  void workbench.handleRequestAddProject();
                }}
                onOpenAgentSession={(sessionId) => {
                  void workbench.openSessionById(sessionId);
                }}
                onOpenChangeRequest={workbench.openChangeRequestInProject}
                onOpenIssueInProject={workbench.openIssueInProject}
                onCreateIssueInProject={workbench.openCreateIssueInProject}
                onExitIssuesDrill={workbench.exitIssuesDrill}
                onOpenProjectSettingsLabels={() => {
                  workbench.openStudioSection("labels");
                }}
                onOpenProjectSettings={() => {
                  workbench.openSettingsSection("project-issues");
                }}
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
                onRequestAddProject={() => {
                  void workbench.handleRequestAddProject();
                }}
                onOpenAgentSession={(sessionId) => {
                  void workbench.openSessionById(sessionId);
                }}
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
              onRequestAddProject={() => {
                void workbench.handleRequestAddProject();
              }}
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
          onClose={() => workbench.setCreateProjectDraft(null)}
          onCreate={workbench.handleCreateProjectConfirmed}
        />
      ) : null}

      {workbench.noticeError ? (
        <AlertDialog
          acknowledgeLabel={t("alertDialog.confirm")}
          message={workbench.noticeError}
          open
          type="error"
          onOpenChange={() => workbench.dismissNoticeError()}
        />
      ) : null}

      <SingleWindowQuickJumpDialog
        open={quickJumpOpen}
        onOpenChange={setQuickJumpOpen}
        projects={workbench.projects}
        onSelectProjectTab={handleQuickJumpSelect}
      />
    </div>
  );
}
