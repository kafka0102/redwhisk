import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";

import { ChangeRequestPanel } from "../../features/issues/change-request-panel";
import {
  IssueBoardHeader,
  type IssueBoardPane,
} from "../../features/issues/issue-board-header";
import type {
  IssueBoardView,
  IssueListBucket,
} from "../../features/issues/issue-board-list-model";
import type { IssueOpenRequest } from "../../features/issues/issue-open-request";
import { IssueSyncToolbar } from "../../features/issues/issue-sync-toolbar";
import { IssuesActivity } from "../../features/issues/issues-activity";
import { useAllProjectsIssueSync } from "../../features/issues/use-all-projects-issue-sync";
import { useChangeRequestData } from "../../features/issues/use-change-request-data";
import type { ChangeRequestRef } from "../../features/issues/use-change-request-navigation";
import { getProjectIssueSourceSettings } from "../../features/settings/issue-source-commands";
import {
  PROJECT_LIST_CHANGED_EVENT,
  type ProjectListChangedEvent,
} from "../../shared/commands/project-management-commands";
import { getProjectIconColor } from "../../shared/project/project-icon-color";
import { subscribeTauriEvent } from "../../shared/tauri-event/use-tauri-event";
import type { ProjectSummary } from "../app";
import {
  SingleWindowGlobalIssuesBoard,
  SingleWindowGlobalIssuesCreateButton,
} from "./single-window-global-issues-board";
import { SingleWindowProjectGuide } from "./single-window-project-guide";
import type { SingleWindowProjectScope } from "./single-window-types";
import type {
  SingleWindowIssueCreateRequest,
  SingleWindowIssuesDrillState,
  SingleWindowPrOpenRequest,
} from "./use-single-window-issue-navigation";

export interface SingleWindowIssuesViewProps {
  projects: ProjectSummary[];
  projectScope: SingleWindowProjectScope;
  issuesDrill: SingleWindowIssuesDrillState | null;
  requestedIssue: IssueOpenRequest | null;
  issueCreateRequest: SingleWindowIssueCreateRequest | null;
  issuesReturnSignal?: number;
  globalIssueCount?: number;
  onGlobalIssueCountChange?: (count: number) => void;
  prsOpenDetail?: SingleWindowPrOpenRequest | null;
  onPrOpenDetailConsumed?: () => void;
  onAnchorProject: (projectId: number) => void;
  onRequestAddProject: () => void;
  onOpenAgentSession: (sessionId: number, projectId: number) => void;
  onOpenChangeRequest?: (projectId: number, ref: ChangeRequestRef) => void;
  onOpenIssueInProject: (projectId: number, request: IssueOpenRequest) => void;
  onCreateIssueInProject: (projectId: number) => void;
  onExitIssuesDrill: () => void;
  onOpenProjectSettingsLabels: () => void;
  onOpenProjectSettings: () => void;
}

/** 单窗口统一 Issues & PR 视图：单项目态直挂 IssuesActivity，All 态展示全局看板与全宽 PR 列表/详情流。 */
export function SingleWindowIssuesView({
  projects,
  projectScope,
  issuesDrill,
  requestedIssue,
  issueCreateRequest,
  issuesReturnSignal = 0,
  globalIssueCount,
  onGlobalIssueCountChange,
  prsOpenDetail = null,
  onPrOpenDetailConsumed,
  onAnchorProject,
  onRequestAddProject,
  onOpenAgentSession,
  onOpenChangeRequest,
  onOpenIssueInProject,
  onCreateIssueInProject,
  onExitIssuesDrill,
  onOpenProjectSettingsLabels,
  onOpenProjectSettings,
}: SingleWindowIssuesViewProps): ReactElement {
  const isAllScope = projectScope === "all";
  const [localGlobalIssueCount, setLocalGlobalIssueCount] = useState(0);
  const resolvedGlobalIssueCount = globalIssueCount ?? localGlobalIssueCount;
  const handleGlobalIssueCountChange =
    onGlobalIssueCountChange ?? setLocalGlobalIssueCount;
  const [allBoardPane, setAllBoardPane] = useState<IssueBoardPane>(() =>
    isAllScope && prsOpenDetail ? "pullRequests" : "issues",
  );
  const [allBoardView, setAllBoardView] = useState<IssueBoardView>("board");
  const [allListBucket, setAllListBucket] = useState<IssueListBucket>("open");
  const [allSearchQuery, setAllSearchQuery] = useState("");
  const [allOpenPrDetail, setAllOpenPrDetail] =
    useState<SingleWindowPrOpenRequest | null>(() =>
      isAllScope ? prsOpenDetail : null,
    );
  const [allPrDetailOpen, setAllPrDetailOpen] = useState(false);
  const [allPrResetSignal, setAllPrResetSignal] = useState(0);
  const [externalPaneRequest, setExternalPaneRequest] = useState<{
    pane: IssueBoardPane;
    token: number;
  } | null>(null);
  const externalPaneTokenRef = useRef(0);

  const [prevScope, setPrevScope] = useState(projectScope);
  const [prevPrsOpenDetail, setPrevPrsOpenDetail] = useState(prsOpenDetail);
  const [prevIssuesDrill, setPrevIssuesDrill] = useState(issuesDrill);
  const [prevRequestedIssue, setPrevRequestedIssue] = useState(requestedIssue);
  const [prevIssueCreateRequest, setPrevIssueCreateRequest] =
    useState(issueCreateRequest);

  if (projectScope !== prevScope) {
    setPrevScope(projectScope);
    setPrevPrsOpenDetail(prsOpenDetail);
    setPrevIssuesDrill(issuesDrill);
    setPrevRequestedIssue(requestedIssue);
    setPrevIssueCreateRequest(issueCreateRequest);
    setAllBoardPane(isAllScope && prsOpenDetail ? "pullRequests" : "issues");
    setAllOpenPrDetail(isAllScope ? prsOpenDetail : null);
    setAllPrDetailOpen(false);
    setExternalPaneRequest(null);
  } else if (isAllScope) {
    if (prsOpenDetail !== prevPrsOpenDetail) {
      setPrevPrsOpenDetail(prsOpenDetail);
      if (prsOpenDetail) {
        setAllBoardPane("pullRequests");
        setAllOpenPrDetail(prsOpenDetail);
        setExternalPaneRequest(null);
      } else {
        setAllOpenPrDetail(null);
      }
    }
    if (
      issuesDrill !== prevIssuesDrill ||
      requestedIssue !== prevRequestedIssue ||
      issueCreateRequest !== prevIssueCreateRequest
    ) {
      setPrevIssuesDrill(issuesDrill);
      setPrevRequestedIssue(requestedIssue);
      setPrevIssueCreateRequest(issueCreateRequest);
      if (issuesDrill || requestedIssue || issueCreateRequest) {
        setAllBoardPane("issues");
        setAllOpenPrDetail(null);
        setAllPrDetailOpen(false);
        setExternalPaneRequest(null);
      }
    }
  }

  const projectsById = useMemo(() => {
    const map = new Map<number, ProjectSummary>();
    for (const project of projects) {
      map.set(project.id, project);
    }
    return map;
  }, [projects]);

  const visibleAllProjectIds = useMemo(
    () =>
      projects
        .filter((project) => !project.hiddenInAll)
        .map((project) => project.id),
    [projects],
  );

  const drillProject =
    isAllScope && issuesDrill
      ? (projectsById.get(issuesDrill.projectId) ?? null)
      : null;

  const allChangeRequestData = useChangeRequestData({
    enabled: isAllScope && projects.length > 0,
    autoSyncEnabled:
      isAllScope &&
      projects.length > 0 &&
      allBoardPane === "pullRequests" &&
      !drillProject,
    projectId: null,
    projectIds: visibleAllProjectIds,
    sourceMode: "mixed",
  });
  const reloadAllChangeRequests = allChangeRequestData.reload;
  const isAllIssuesActive =
    isAllScope && allBoardPane === "issues" && !drillProject;
  const allIssuesSync = useAllProjectsIssueSync({
    enabled: isAllIssuesActive,
    autoSyncEnabled: isAllIssuesActive,
    projectIds: visibleAllProjectIds,
    loadProjectIssueSourceSettings: getProjectIssueSourceSettings,
  });

  useEffect(() => {
    if (!isAllScope || projects.length === 0) {
      return;
    }
    return subscribeTauriEvent<ProjectListChangedEvent>(
      PROJECT_LIST_CHANGED_EVENT,
      () => {
        void reloadAllChangeRequests().catch(() => undefined);
      },
    );
  }, [isAllScope, projects.length, reloadAllChangeRequests]);

  if (projects.length === 0) {
    return (
      <SingleWindowProjectGuide
        projects={projects}
        onAnchorProject={onAnchorProject}
        onRequestAddProject={onRequestAddProject}
      />
    );
  }

  if (projectScope !== "all") {
    const scopedProject = projectsById.get(projectScope) ?? null;
    const matchedSingleProjectPrDetail =
      prsOpenDetail && prsOpenDetail.projectId === projectScope
        ? { provider: prsOpenDetail.provider, number: prsOpenDetail.number }
        : null;

    return (
      <IssuesActivity
        key={projectScope}
        projectId={projectScope}
        projectName={scopedProject?.name ?? null}
        projectColor={scopedProject ? getProjectIconColor(scopedProject) : null}
        projectDefaultWorkflowId={scopedProject?.defaultWorkflowId ?? null}
        dragRegion
        requestedIssue={requestedIssue}
        requestedChangeRequest={matchedSingleProjectPrDetail}
        onRequestedChangeRequestConsumed={onPrOpenDetailConsumed}
        createRequestToken={
          issueCreateRequest?.projectId === projectScope
            ? issueCreateRequest.token
            : null
        }
        issuesReturnSignal={issuesReturnSignal}
        worktreeSetupCommand={scopedProject?.worktreeSetupCommand ?? ""}
        onOpenAgentsActivity={(sessionId) =>
          onOpenAgentSession(sessionId, projectScope)
        }
        onOpenProjectSettingsLabels={onOpenProjectSettingsLabels}
        onOpenProjectSettings={onOpenProjectSettings}
      />
    );
  }

  function handleAllPaneChange(nextPane: IssueBoardPane): void {
    if (allBoardPane === "issues" && drillProject) {
      externalPaneTokenRef.current += 1;
      setExternalPaneRequest({
        pane: nextPane,
        token: externalPaneTokenRef.current,
      });
      return;
    }

    if (nextPane === "pullRequests") {
      if (allBoardPane === "pullRequests" && allPrDetailOpen) {
        setAllPrResetSignal((current) => current + 1);
        setAllOpenPrDetail(null);
        return;
      }
      setAllBoardPane("pullRequests");
      return;
    }

    if (allBoardPane === "pullRequests") {
      setAllPrDetailOpen(false);
      setAllOpenPrDetail(null);
      onPrOpenDetailConsumed?.();
      setAllBoardPane("issues");
    }
  }

  const isPrDetailVisible =
    allBoardPane === "pullRequests" &&
    (allPrDetailOpen || allOpenPrDetail != null);
  const showOuterBoardHeader =
    allBoardPane === "issues" ? !drillProject : !isPrDetailVisible;
  const headerActions = !showOuterBoardHeader ? undefined : allBoardPane ===
    "issues" ? (
    allIssuesSync.hasSyncableProjects ? (
      <IssueSyncToolbar
        provider={allIssuesSync.provider}
        status={allIssuesSync.status}
        syncing={allIssuesSync.syncing}
        onRefresh={allIssuesSync.refresh}
      />
    ) : undefined
  ) : (
    <IssueSyncToolbar
      provider={null}
      status={allChangeRequestData.status}
      syncing={allChangeRequestData.syncing}
      onRefresh={() => {
        void allChangeRequestData
          .runSync()
          .then(allChangeRequestData.noteManualResult);
      }}
    />
  );

  return (
    <div className="sw-global-issues-shell">
      {showOuterBoardHeader ? (
        <IssueBoardHeader
          actions={headerActions}
          boardView={allBoardView}
          createAction={
            allBoardPane === "issues" ? (
              <SingleWindowGlobalIssuesCreateButton
                projects={projects}
                onCreateIssueInProject={onCreateIssueInProject}
                onRequestAddProject={onRequestAddProject}
              />
            ) : undefined
          }
          dragRegion
          issueCount={resolvedGlobalIssueCount}
          pane={allBoardPane}
          pullRequestCount={allChangeRequestData.response?.counts.open ?? null}
          pullRequestListCount={allChangeRequestData.response?.tabCount ?? null}
          searchQuery={allSearchQuery}
          sourceMode="mixed"
          onBoardViewChange={
            allBoardPane === "issues" ? setAllBoardView : undefined
          }
          onPaneChange={handleAllPaneChange}
          onSearchQueryChange={
            allBoardPane === "issues" ? setAllSearchQuery : undefined
          }
        />
      ) : null}
      {allBoardPane === "pullRequests" ? (
        <ChangeRequestPanel
          key="all"
          projectId={null}
          sourceMode="mixed"
          provider={null}
          dragRegion
          data={allChangeRequestData}
          openDetail={allOpenPrDetail}
          resetDetailSignal={allPrResetSignal}
          onOpenDetailConsumed={() => {
            setAllOpenPrDetail(null);
            setAllPrDetailOpen(false);
            onPrOpenDetailConsumed?.();
          }}
          onDetailOpenChange={setAllPrDetailOpen}
          onOpenProjectSettings={onOpenProjectSettings}
          onOpenLinkedIssue={(issueId, targetProjectId) => {
            setAllOpenPrDetail(null);
            setAllPrDetailOpen(false);
            setAllBoardPane("issues");
            onOpenIssueInProject(targetProjectId, { issueId });
          }}
          renderRowProject={(row) => {
            const project = projectsById.get(row.projectId);
            if (!project) {
              return null;
            }
            return (
              <span className="sw-issue-project-badge">
                <span
                  aria-hidden="true"
                  className="sw-project-dot"
                  style={{ backgroundColor: getProjectIconColor(project) }}
                />
                <span className="sw-issue-project-badge__name">
                  {project.name}
                </span>
              </span>
            );
          }}
        />
      ) : drillProject ? (
        <IssuesActivity
          key={drillProject.id}
          projectId={drillProject.id}
          projectName={drillProject.name}
          projectColor={getProjectIconColor(drillProject)}
          projectDefaultWorkflowId={drillProject.defaultWorkflowId ?? null}
          dragRegion
          hideBoardHeader
          onCloseToParent={onExitIssuesDrill}
          externalPaneRequest={externalPaneRequest}
          onExternalPaneApplied={(appliedPane) => {
            setExternalPaneRequest(null);
            if (appliedPane === "pullRequests") {
              setAllPrDetailOpen(false);
              onExitIssuesDrill();
              setAllBoardPane("pullRequests");
              return;
            }
            setAllBoardPane("issues");
          }}
          requestedIssue={requestedIssue}
          createRequestToken={
            issueCreateRequest?.projectId === drillProject.id
              ? issueCreateRequest.token
              : null
          }
          issuesReturnSignal={issuesReturnSignal}
          onReturnSignalExit={onExitIssuesDrill}
          worktreeSetupCommand={drillProject.worktreeSetupCommand}
          onOpenAgentsActivity={(sessionId) => {
            onExitIssuesDrill();
            onOpenAgentSession(sessionId, drillProject.id);
          }}
          onOpenChangeRequest={(ref) => {
            if (onOpenChangeRequest) {
              onOpenChangeRequest(drillProject.id, ref);
              setAllBoardPane("pullRequests");
              return;
            }
            setAllOpenPrDetail({
              projectId: drillProject.id,
              provider: ref.provider,
              number: ref.number,
            });
            setAllBoardPane("pullRequests");
            onExitIssuesDrill();
          }}
          onOpenProjectSettingsLabels={onOpenProjectSettingsLabels}
          onOpenProjectSettings={onOpenProjectSettings}
        />
      ) : (
        <SingleWindowGlobalIssuesBoard
          projects={projects}
          hideHeader
          view={allBoardView}
          onViewChange={setAllBoardView}
          bucket={allListBucket}
          onBucketChange={setAllListBucket}
          searchQuery={allSearchQuery}
          onSearchQueryChange={setAllSearchQuery}
          onIssueCountChange={handleGlobalIssueCountChange}
          onOpenIssue={onOpenIssueInProject}
          onCreateIssueInProject={onCreateIssueInProject}
          onRequestAddProject={onRequestAddProject}
        />
      )}
    </div>
  );
}
