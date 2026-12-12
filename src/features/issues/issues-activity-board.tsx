import {
  useState,
  type ComponentProps,
  type JSX,
  type ReactNode,
  type Ref,
} from "react";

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
  onPaneChange: (pane: IssueBoardPane) => void;
}): JSX.Element | null {
  if (hideBoardHeader) {
    return null;
  }
  const isBoardListVisible =
    dialogMode == null && (activePane === "issues" || !prDetailOpen);
  const canSyncChangeRequests =
    sourceMode === "remote" || sourceMode === "mixed";
  const actions = !isBoardListVisible ? undefined : activePane === "issues" ? (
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
  const headerPane: IssueBoardPane = dialogMode != null ? "issues" : activePane;

  return (
    <IssueBoardHeader
      actions={actions}
      dragRegion={dragRegion}
      issueCount={issueCount}
      pane={headerPane}
      pullRequestCount={changeRequestData.response?.tabCount ?? null}
      showPaneTabs={!hasExternalChangeRequestHandler}
      sourceMode={sourceMode}
      provider={provider}
      onPaneChange={onPaneChange}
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
  createButtonRef,
  showCreate = false,
  onCreateIssue,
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
  createButtonRef: Ref<HTMLButtonElement | null>;
  showCreate?: boolean;
  onCreateIssue: (trigger: HTMLElement | null) => void;
  dragRegion?: boolean;
  stageSettings?: Pick<IssueBoardStageSettingsRecord, "enableCancelledStage">;
} & ComponentProps<typeof IssuesKanban>): JSX.Element {
  const [titleQuery, setTitleQuery] = useState("");
  const filteredLanes = kanban.lanes.map((lane) => ({
    ...lane,
    issues: filterIssuesByTitle(lane.issues, titleQuery),
  }));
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
      {pane === "issues" ? (
        <IssueBoardModeBar
          bucket={issueBoard.bucket}
          closedCount={listMatches.length - openCount}
          openCount={openCount}
          titleQuery={titleQuery}
          view={issueBoard.view}
          onBucketChange={issueBoard.onBucketChange}
          onTitleQueryChange={setTitleQuery}
          onViewChange={issueBoard.onViewChange}
          createButtonRef={createButtonRef}
          showCreate={showCreate}
          onCreateIssue={onCreateIssue}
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
