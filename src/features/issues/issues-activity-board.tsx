import { Plus } from "lucide-react";
import { type ComponentProps, type JSX, type ReactNode, type Ref } from "react";

import { useI18n } from "../../shared/i18n/i18n";
import { IssueBoardHeader, type IssueBoardPane } from "./issue-board-header";
import { ChangeRequestPanel } from "./change-request-panel";
import { IssuesKanban } from "./issues-kanban";
import type { ForgeProvider } from "../settings/issue-source-commands";
import { IssueBoardList } from "./issue-board-list";
import { IssueBoardModeBar } from "./issue-board-mode-bar";
import { IssueSyncToolbar } from "./issue-sync-toolbar";
import type { IssueBoardStageSettingsRecord } from "../../shared/issues/issue-board-stage-commands";
import { DEFAULT_ISSUE_BOARD_STAGE_SETTINGS } from "../../shared/issues/issue-stages";
import type { ChangeRequestData } from "./use-change-request-data";
import type { DialogMode } from "./issue-activity-types";
import {
  filterIssuesByTitle,
  issueListBucket,
  type IssueBoardView,
  type IssueListBucket,
} from "./issue-board-list-model";

export function IssuesActivityHeader({
  hideBoardHeader,
  dialogMode,
  activePane,
  prDetailOpen,
  hasExternalChangeRequestHandler,
  sourceMode,
  provider,
  issueCount,
  issueSyncToolbar,
  changeRequestData,
  dragRegion,
  boardView,
  onBoardViewChange,
  searchQuery,
  onSearchQueryChange,
  showCreate,
  createButtonRef,
  onCreateIssue,
  onPaneChange,
}: {
  hideBoardHeader: boolean;
  dialogMode: DialogMode | null;
  activePane: IssueBoardPane;
  prDetailOpen: boolean;
  hasExternalChangeRequestHandler: boolean;
  sourceMode: "local" | "remote" | "mixed" | null;
  provider: ForgeProvider | null;
  issueCount: number;
  issueSyncToolbar: ReactNode;
  changeRequestData: ChangeRequestData;
  dragRegion: boolean;
  boardView: IssueBoardView;
  onBoardViewChange: (view: IssueBoardView) => void;
  searchQuery: string;
  onSearchQueryChange: (query: string) => void;
  showCreate: boolean;
  createButtonRef: Ref<HTMLButtonElement | null>;
  onCreateIssue: (trigger: HTMLElement | null) => void;
  onPaneChange: (pane: IssueBoardPane) => void;
}): JSX.Element | null {
  const { t } = useI18n();
  if (
    hideBoardHeader ||
    dialogMode != null ||
    (activePane === "pullRequests" && prDetailOpen)
  ) {
    return null;
  }
  const canSyncChangeRequests =
    sourceMode === "remote" || sourceMode === "mixed";
  const actions =
    activePane === "issues" ? (
      issueSyncToolbar
    ) : canSyncChangeRequests ? (
      <IssueSyncToolbar
        provider={provider}
        status={changeRequestData.status}
        syncing={changeRequestData.syncing}
        onRefresh={() => {
          void changeRequestData
            .runSync()
            .then(changeRequestData.noteManualResult);
        }}
      />
    ) : undefined;

  const createAction =
    activePane === "issues" && showCreate ? (
      <button
        ref={createButtonRef}
        aria-label={t("issues.newIssue")}
        className="issue-board-mode__create"
        title={t("issues.newIssue")}
        type="button"
        onClick={(event) => onCreateIssue(event.currentTarget)}
      >
        <Plus aria-hidden="true" size={14} strokeWidth={2} />
        <span>{t("issues.newIssue")}</span>
      </button>
    ) : undefined;

  return (
    <IssueBoardHeader
      actions={actions}
      boardView={boardView}
      createAction={createAction}
      dragRegion={dragRegion}
      issueCount={issueCount}
      pane={activePane}
      provider={provider}
      pullRequestCount={changeRequestData.response?.counts?.open ?? null}
      pullRequestListCount={changeRequestData.response?.tabCount ?? null}
      searchQuery={searchQuery}
      showPaneTabs={!hasExternalChangeRequestHandler}
      sourceMode={sourceMode}
      onBoardViewChange={onBoardViewChange}
      onPaneChange={onPaneChange}
      onSearchQueryChange={onSearchQueryChange}
    />
  );
}

export function IssuesActivityBoard({
  pane,
  issueBoard,
  projectId,
  sourceMode,
  provider = null,
  changeRequestData,
  resetDetailSignal = 0,
  onDetailOpenChange,
  onOpenProjectSettings,
  openChangeRequest,
  onOpenChangeRequestConsumed,
  onOpenLinkedIssue,
  searchQuery = "",
  dragRegion = false,
  stageSettings = DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
  ...kanban
}: {
  pane: IssueBoardPane;
  issueBoard: {
    view: IssueBoardView;
    bucket: IssueListBucket;
    onViewChange: (view: IssueBoardView) => void;
    onBucketChange: (bucket: IssueListBucket) => void;
  };
  projectId: number;
  sourceMode: "local" | "remote" | "mixed" | null;
  provider?: ForgeProvider | null;
  changeRequestData: ChangeRequestData;
  resetDetailSignal?: number;
  onDetailOpenChange?: (open: boolean) => void;
  onOpenProjectSettings?: () => void;
  openChangeRequest?: { provider: string; number: number } | null;
  onOpenChangeRequestConsumed?: () => void;
  onOpenLinkedIssue?: (issueId: number) => void;
  searchQuery?: string;
  dragRegion?: boolean;
  stageSettings?: Pick<IssueBoardStageSettingsRecord, "enableCancelledStage">;
} & ComponentProps<typeof IssuesKanban>): JSX.Element {
  const filteredLanes = kanban.lanes.map((lane) => {
    const matched = filterIssuesByTitle(lane.issues, searchQuery);
    return {
      ...lane,
      issues: matched,
      total: searchQuery.trim().length > 0 ? matched.length : lane.total,
    };
  });
  const titleMatches = filteredLanes.flatMap((lane) => lane.issues);
  const listMatches = stageSettings.enableCancelledStage
    ? titleMatches
    : titleMatches.filter((issue) => issue.status !== "cancelled");
  const openCount = listMatches.filter(
    (issue) => issueListBucket(issue) === "open",
  ).length;
  const visibleIssues = listMatches.filter(
    (issue) => issueListBucket(issue) === issueBoard.bucket,
  );
  return (
    <>
      {pane === "issues" && issueBoard.view === "list" ? (
        <IssueBoardModeBar
          bucket={issueBoard.bucket}
          closedCount={listMatches.length - openCount}
          openCount={openCount}
          onBucketChange={issueBoard.onBucketChange}
        />
      ) : null}
      {pane === "pullRequests" ? (
        <ChangeRequestPanel
          projectId={projectId}
          sourceMode={sourceMode}
          provider={provider}
          dragRegion={dragRegion}
          onOpenProjectSettings={onOpenProjectSettings}
          onDetailOpenChange={onDetailOpenChange}
          openDetail={openChangeRequest}
          resetDetailSignal={resetDetailSignal}
          onOpenDetailConsumed={onOpenChangeRequestConsumed}
          onOpenLinkedIssue={onOpenLinkedIssue}
          data={changeRequestData}
        />
      ) : issueBoard.view === "list" ? (
        <IssueBoardList
          bucket={issueBoard.bucket}
          isLoading={kanban.isLoading}
          issues={visibleIssues}
          selectedIssueId={kanban.selectedIssueId}
          toDescriptionExcerpt={kanban.toDescriptionExcerpt}
          onOpenIssue={kanban.onOpenIssue}
          onRunIssue={kanban.onRunIssue}
        />
      ) : (
        <IssuesKanban
          {...kanban}
          lanes={filteredLanes}
          sourceMode={sourceMode}
        />
      )}
    </>
  );
}
