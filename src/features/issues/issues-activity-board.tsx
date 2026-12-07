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
import type { ChangeRequestRef } from "./use-change-request-navigation";
import { useChangeRequestData } from "./use-change-request-data";
import {
  filterIssuesByTitle,
  issueListBucket,
  type IssueBoardView,
  type IssueListBucket,
} from "./issue-board-list-model";

export function IssuesActivityBoard({
  actions,
  issueCount,
  pane,
  onPaneChange,
  issueBoard,
  projectId,
  sourceMode,
  provider = null,
  onOpenProjectSettings,
  onOpenChangeRequest,
  openChangeRequest,
  onOpenChangeRequestConsumed,
  onOpenLinkedIssue,
  createButtonRef,
  showCreate = false,
  onCreateIssue,
  dragRegion = false,
  ...kanban
}: {
  actions?: ReactNode;
  issueCount: number;
  pane: IssueBoardPane;
  onPaneChange: (pane: IssueBoardPane) => void;
  issueBoard: {
    view: IssueBoardView;
    bucket: IssueListBucket;
    onViewChange: (view: IssueBoardView) => void;
    onBucketChange: (bucket: IssueListBucket) => void;
  };
  projectId: number;
  sourceMode: "local" | "remote" | "mixed" | null;
  provider?: ForgeProvider | null;
  onOpenProjectSettings?: () => void;
  onOpenChangeRequest?: (ref: ChangeRequestRef) => void;
  openChangeRequest?: { provider: string; number: number } | null;
  onOpenChangeRequestConsumed?: () => void;
  onOpenLinkedIssue?: (issueId: number) => void;
  createButtonRef: Ref<HTMLButtonElement | null>;
  showCreate?: boolean;
  onCreateIssue: (trigger: HTMLElement | null) => void;
  dragRegion?: boolean;
} & ComponentProps<typeof IssuesKanban>): JSX.Element {
  const [detailOpen, setDetailOpen] = useState(false);
  const [titleQuery, setTitleQuery] = useState("");
  const hasExternalChangeRequestHandler = Boolean(onOpenChangeRequest);
  const activePane: IssueBoardPane = hasExternalChangeRequestHandler
    ? "issues"
    : pane;
  const changeRequestData = useChangeRequestData({
    autoSyncEnabled:
      !hasExternalChangeRequestHandler && activePane === "pullRequests",
    enabled: !hasExternalChangeRequestHandler,
    projectId,
    sourceMode,
  });
  const canSyncChangeRequests =
    sourceMode === "remote" || sourceMode === "mixed";
  const headerActions =
    activePane === "issues" ? (
      actions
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
    ) : null;
  const filteredLanes = kanban.lanes.map((lane) => ({
    ...lane,
    issues: filterIssuesByTitle(lane.issues, titleQuery),
  }));
  const titleMatches = filteredLanes.flatMap((lane) => lane.issues);
  const openCount = titleMatches.filter(
    (issue) => issueListBucket(issue) === "open",
  ).length;
  const visibleIssues = titleMatches.filter(
    (issue) => issueListBucket(issue) === issueBoard.bucket,
  );
  const showIssueChrome = activePane === "issues" && !detailOpen;
  return (
    <>
      {detailOpen ? null : (
        <IssueBoardHeader
          actions={headerActions}
          dragRegion={dragRegion}
          issueCount={issueCount}
          pane={activePane}
          pullRequestCount={changeRequestData.response?.tabCount ?? null}
          showPaneTabs={!hasExternalChangeRequestHandler}
          sourceMode={sourceMode}
          provider={provider}
          onPaneChange={onPaneChange}
        />
      )}
      {showIssueChrome ? (
        <IssueBoardModeBar
          bucket={issueBoard.bucket}
          closedCount={titleMatches.length - openCount}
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
      {activePane === "pullRequests" ? (
        <ChangeRequestPanel
          projectId={projectId}
          sourceMode={sourceMode}
          provider={provider}
          dragRegion={dragRegion}
          onOpenProjectSettings={onOpenProjectSettings}
          onDetailOpenChange={setDetailOpen}
          openDetail={openChangeRequest}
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
