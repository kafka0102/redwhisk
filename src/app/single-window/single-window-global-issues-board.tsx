import { Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";

import { IssueBoardHeader } from "../../features/issues/issue-board-header";
import { IssueBoardList } from "../../features/issues/issue-board-list";
import {
  filterIssuesByTitle,
  issueListBucket,
  type IssueBoardView,
  type IssueListBucket,
} from "../../features/issues/issue-board-list-model";
import { IssueBoardModeBar } from "../../features/issues/issue-board-mode-bar";
import type { IssueRecord } from "../../features/issues/issue-commands";
import {
  canRunIssueFor,
  markdownToExcerpt,
} from "../../features/issues/issue-form/issue-description-serializer";
import type { IssueOpenRequest } from "../../features/issues/issue-open-request";
import { IssuesKanban } from "../../features/issues/issues-kanban";
import { useI18n } from "../../shared/i18n/i18n";
import {
  getEnabledStages,
  getIssueStageLabel,
} from "../../shared/issues/issue-stages";
import { CompletionProgressDialog } from "../../shared/issues/completion-progress-dialog";
import { RemoteCloseRetryDialog } from "../../shared/issues/remote-close-retry-dialog";
import { useCompletionProgress } from "../../shared/issues/use-completion-progress";
import { useIssueBoardStageSettings } from "../../shared/issues/use-issue-board-stage-settings";
import { getProjectIconColor } from "../../shared/project/project-icon-color";
import type { ProjectSummary } from "../app";
import { SingleWindowProjectPickerPopover } from "./single-window-project-picker-content";
import { useGlobalIssuesBoardData } from "./use-global-issues-board-data";

export interface SingleWindowGlobalIssuesBoardProps {
  projects: ProjectSummary[];
  hideHeader?: boolean;
  view?: IssueBoardView;
  onViewChange?: (view: IssueBoardView) => void;
  bucket?: IssueListBucket;
  onBucketChange?: (bucket: IssueListBucket) => void;
  searchQuery?: string;
  onSearchQueryChange?: (query: string) => void;
  onIssueCountChange?: (count: number) => void;
  onOpenIssue: (projectId: number, request: IssueOpenRequest) => void;
  onCreateIssueInProject: (projectId: number) => void;
  onRequestAddProject: () => void;
}

export function SingleWindowGlobalIssuesCreateButton({
  projects,
  onCreateIssueInProject,
  onRequestAddProject,
}: {
  projects: ProjectSummary[];
  onCreateIssueInProject: (projectId: number) => void;
  onRequestAddProject: () => void;
}): ReactElement {
  const { t } = useI18n();
  // 全局看板新建入口统一过滤隐藏项目，避免各调用方重复叠写门控。
  const visibleProjects = useMemo(
    () => projects.filter((project) => !project.hiddenInAll),
    [projects],
  );
  return (
    <SingleWindowProjectPickerPopover
      projects={visibleProjects}
      align="end"
      listAriaLabel={t("singleWindow.newIssueProjectListAriaLabel")}
      renderTrigger={() => (
        <button
          aria-label={t("issues.newIssue")}
          className="issue-board-mode__create"
          title={t("issues.newIssue")}
          type="button"
        >
          <Plus aria-hidden="true" size={14} strokeWidth={2} />
          <span>{t("issues.newIssue")}</span>
        </button>
      )}
      onSelectProject={onCreateIssueInProject}
      onRequestAddProject={onRequestAddProject}
    />
  );
}

/** All 态全局聚合 Issues 视图（支持看板/列表双模式、标题与编号检索、分页加载与项目选择新建）。 */
export function SingleWindowGlobalIssuesBoard({
  projects,
  hideHeader = false,
  view,
  onViewChange,
  bucket,
  onBucketChange,
  searchQuery,
  onSearchQueryChange,
  onIssueCountChange,
  onOpenIssue,
  onCreateIssueInProject,
  onRequestAddProject,
}: SingleWindowGlobalIssuesBoardProps): ReactElement {
  const { messages, t } = useI18n();
  const { settings: stageSettings } = useIssueBoardStageSettings();
  const [localView, setLocalView] = useState<IssueBoardView>("board");
  const [localBucket, setLocalBucket] = useState<IssueListBucket>("open");
  const [localSearchQuery, setLocalSearchQuery] = useState("");
  const resolvedView = view ?? localView;
  const resolvedBucket = bucket ?? localBucket;
  const resolvedSearchQuery = searchQuery ?? localSearchQuery;
  const handleViewChange = onViewChange ?? setLocalView;
  const handleBucketChange = onBucketChange ?? setLocalBucket;
  const handleSearchQueryChange = onSearchQueryChange ?? setLocalSearchQuery;
  const cardRefs = useRef(new Map<number, HTMLButtonElement>());
  const {
    issues,
    isLoading,
    errorMessage,
    laneLoadState,
    laneTotals,
    handleLoadMore,
    handleMoveIssueStatus,
    completingTarget,
    remoteCloseRetryDialog,
    resolveRemoteCloseRetryDecision,
    confirmationDialog,
    alertDialog,
  } = useGlobalIssuesBoardData(onOpenIssue);
  const completionProgress = useCompletionProgress({
    scope: "issue_no_session",
    projectId: completingTarget?.projectId ?? null,
    issueId: completingTarget?.issueId ?? null,
    active: completingTarget !== null,
  });

  const projectsById = useMemo(() => {
    const map = new Map<number, ProjectSummary>();
    for (const project of projects) {
      map.set(project.id, project);
    }
    return map;
  }, [projects]);

  const enabledStages = useMemo(
    () => getEnabledStages(stageSettings),
    [stageSettings],
  );
  const searchMatches = useMemo(
    () => filterIssuesByTitle(issues, resolvedSearchQuery),
    [issues, resolvedSearchQuery],
  );
  const hasSearchQuery = resolvedSearchQuery.trim().length > 0;

  const lanes = useMemo(
    () =>
      enabledStages.map((stage) => {
        const stageIssues = searchMatches.filter(
          (issue) => issue.status === stage.key,
        );
        return {
          status: stage.key,
          label: getIssueStageLabel(stage.key, t),
          issues: stageIssues,
          total: hasSearchQuery ? stageIssues.length : laneTotals[stage.key],
        };
      }),
    [enabledStages, hasSearchQuery, laneTotals, searchMatches, t],
  );

  const listMatches = useMemo(
    () =>
      stageSettings.enableCancelledStage
        ? searchMatches
        : searchMatches.filter((issue) => issue.status !== "cancelled"),
    [searchMatches, stageSettings.enableCancelledStage],
  );
  const openCount = useMemo(
    () =>
      listMatches.filter((issue) => issueListBucket(issue) === "open").length,
    [listMatches],
  );
  const visibleListIssues = useMemo(
    () =>
      listMatches.filter((issue) => issueListBucket(issue) === resolvedBucket),
    [listMatches, resolvedBucket],
  );
  const totalIssueCount = useMemo(
    () => enabledStages.reduce((sum, stage) => sum + laneTotals[stage.key], 0),
    [enabledStages, laneTotals],
  );

  useEffect(() => {
    if (!isLoading) {
      onIssueCountChange?.(totalIssueCount);
    }
  }, [isLoading, onIssueCountChange, totalIssueCount]);

  function renderProjectBadge(issue: IssueRecord) {
    const project = projectsById.get(issue.projectId);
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
        <span className="sw-issue-project-badge__name">{project.name}</span>
      </span>
    );
  }

  return (
    <section
      className="sw-global-issues-shell"
      aria-label={t("singleWindow.globalIssuesBoardAriaLabel")}
    >
      {hideHeader ? null : (
        <IssueBoardHeader
          boardView={resolvedView}
          createAction={
            <SingleWindowGlobalIssuesCreateButton
              projects={projects}
              onCreateIssueInProject={onCreateIssueInProject}
              onRequestAddProject={onRequestAddProject}
            />
          }
          dragRegion
          issueCount={totalIssueCount}
          pane="issues"
          searchQuery={resolvedSearchQuery}
          showPaneTabs={false}
          onBoardViewChange={handleViewChange}
          onPaneChange={() => undefined}
          onSearchQueryChange={handleSearchQueryChange}
        />
      )}

      {resolvedView === "list" ? (
        <IssueBoardModeBar
          bucket={resolvedBucket}
          closedCount={listMatches.length - openCount}
          openCount={openCount}
          onBucketChange={handleBucketChange}
        />
      ) : null}

      <div className="sw-global-issues-body">
        {resolvedView === "list" ? (
          <IssueBoardList
            bucket={resolvedBucket}
            isLoading={isLoading}
            issues={visibleListIssues}
            renderRowProject={renderProjectBadge}
            selectedIssueId={null}
            toDescriptionExcerpt={markdownToExcerpt}
            onOpenIssue={(issue) =>
              onOpenIssue(issue.projectId, { issueId: issue.id })
            }
            onRunIssue={(issue) =>
              onOpenIssue(issue.projectId, {
                issueId: issue.id,
                intent: "run",
              })
            }
          />
        ) : (
          <IssuesKanban
            isLoading={isLoading}
            lanes={lanes}
            selectedIssueId={null}
            cardRefs={cardRefs}
            laneLoadState={laneLoadState}
            onOpenIssue={(issue) =>
              onOpenIssue(issue.projectId, { issueId: issue.id })
            }
            onRunIssue={(issue) =>
              onOpenIssue(issue.projectId, {
                issueId: issue.id,
                intent: "run",
              })
            }
            canRunIssue={canRunIssueFor}
            toDescriptionExcerpt={markdownToExcerpt}
            onLoadMore={(status) => void handleLoadMore(status)}
            onMoveIssueStatus={(issue, targetStatus) =>
              void handleMoveIssueStatus(issue, targetStatus)
            }
            renderIssueProjectBadge={renderProjectBadge}
          />
        )}
        {errorMessage ? (
          <p
            className="issues-status"
            role="status"
            aria-label={messages.issues.issuesStatus}
          >
            {errorMessage}
          </p>
        ) : null}
      </div>
      <CompletionProgressDialog
        open={completingTarget !== null}
        title={completionProgress.title ?? undefined}
        steps={completionProgress.steps}
        activeStepIndex={completionProgress.activeStepIndex}
        fallbackMessage={messages.issues.updatingStatus}
      />
      <RemoteCloseRetryDialog
        state={remoteCloseRetryDialog}
        onConfirm={resolveRemoteCloseRetryDecision}
      />
      {alertDialog}
      {confirmationDialog}
    </section>
  );
}
