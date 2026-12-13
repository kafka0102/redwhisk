import { Input } from "@/components/ui/input";
import { GitPullRequest, LayoutGrid, List, Search } from "lucide-react";
import type { JSX, ReactNode } from "react";

import { useI18n } from "../../shared/i18n/i18n";
import { BackButton } from "../../shared/layout/back-button";
import type { ForgeProvider } from "../settings/issue-source-commands";
import type { IssueBoardView } from "./issue-board-list-model";

export type IssueBoardPane = "issues" | "pullRequests";

export function IssueBoardHeader({
  actions,
  issueCount,
  pane,
  onPaneChange,
  sourceMode = null,
  provider = null,
  pullRequestCount = null,
  pullRequestListCount = null,
  showPaneTabs = true,
  dragRegion = false,
  boardView = "board",
  onBoardViewChange,
  searchQuery = "",
  onSearchQueryChange,
  createAction,
}: {
  actions?: ReactNode;
  issueCount: number;
  pane: IssueBoardPane;
  onPaneChange: (pane: IssueBoardPane) => void;
  sourceMode?: "local" | "remote" | "mixed" | null;
  provider?: ForgeProvider | null;
  pullRequestCount?: number | null;
  pullRequestListCount?: number | null;
  showPaneTabs?: boolean;
  dragRegion?: boolean;
  boardView?: IssueBoardView;
  onBoardViewChange?: (view: IssueBoardView) => void;
  searchQuery?: string;
  onSearchQueryChange?: (query: string) => void;
  createAction?: ReactNode;
}): JSX.Element {
  const { t } = useI18n();
  const openPrCount =
    sourceMode === "local" || pullRequestCount == null
      ? 0
      : Math.max(0, pullRequestCount);
  const prEntryLabel = t(
    provider === "gitlab"
      ? "issues.viewMergeRequests"
      : "issues.viewPullRequests",
  );
  const prListTitle = t(
    provider === "gitlab"
      ? "issues.mergeRequestsTitle"
      : "issues.pullRequestsTitle",
  );
  const resolvedListCount =
    sourceMode === "local" ? null : (pullRequestListCount ?? pullRequestCount);

  if (pane === "pullRequests") {
    return (
      <header
        className="issue-surface-header issue-surface-header--activity"
        data-tauri-drag-region={dragRegion ? "deep" : undefined}
      >
        <div className="issue-board-title-group">
          <BackButton
            className="issues-button"
            onClick={() => onPaneChange("issues")}
          />
          <h2 className="issue-surface-header__title">{prListTitle}</h2>
          {resolvedListCount == null ? null : (
            <span aria-hidden="true" className="issue-board-tab__count">
              {resolvedListCount}
            </span>
          )}
        </div>
        {actions ? (
          <div
            className="issue-surface-header__actions"
            data-tauri-drag-region={dragRegion ? "false" : undefined}
          >
            {actions}
          </div>
        ) : null}
      </header>
    );
  }

  const hasBoardTools =
    Boolean(onSearchQueryChange) ||
    Boolean(onBoardViewChange) ||
    Boolean(createAction);
  const hasActions = Boolean(actions) || hasBoardTools || showPaneTabs;
  return (
    <header
      className="issue-surface-header issue-surface-header--activity"
      data-tauri-drag-region={dragRegion ? "deep" : undefined}
    >
      <div className="issue-board-title-group">
        <h2 className="issue-surface-header__title">{t("issues.title")}</h2>
        <span aria-hidden="true" className="issue-board-tab__count">
          {issueCount}
        </span>
      </div>
      {hasActions ? (
        <div
          className="issue-surface-header__actions"
          data-tauri-drag-region={dragRegion ? "false" : undefined}
        >
          {actions}
          {onSearchQueryChange ? (
            <label className="issue-board-header__search-wrap">
              <Search
                aria-hidden="true"
                className="issue-board-header__search-icon"
                size={13}
                strokeWidth={2}
              />
              <Input
                aria-label={t("issues.searchTitles")}
                className="issue-board-mode__search"
                placeholder={t("issues.searchTitles")}
                type="text"
                value={searchQuery}
                onChange={(event) => onSearchQueryChange(event.target.value)}
              />
            </label>
          ) : null}
          {onBoardViewChange ? (
            <div
              aria-label={t("issues.title")}
              className="issue-board-header__view-toggle"
              role="group"
            >
              <button
                aria-label={t("issues.boardView")}
                aria-pressed={boardView === "board"}
                className="issue-board-mode__view"
                title={t("issues.boardView")}
                type="button"
                onClick={() => onBoardViewChange("board")}
              >
                <LayoutGrid aria-hidden="true" size={14} strokeWidth={1.9} />
              </button>
              <button
                aria-label={t("issues.listView")}
                aria-pressed={boardView === "list"}
                className="issue-board-mode__view"
                title={t("issues.listView")}
                type="button"
                onClick={() => onBoardViewChange("list")}
              >
                <List aria-hidden="true" size={14} strokeWidth={1.9} />
              </button>
            </div>
          ) : null}
          {createAction}
          {showPaneTabs ? (
            <button
              aria-label={prEntryLabel}
              className="issue-board-pr-btn"
              title={prEntryLabel}
              type="button"
              onClick={() => onPaneChange("pullRequests")}
            >
              <GitPullRequest aria-hidden="true" size={14} strokeWidth={1.9} />
              {openPrCount > 0 ? (
                <span className="issue-board-pr-btn__count">{openPrCount}</span>
              ) : null}
            </button>
          ) : null}
        </div>
      ) : null}
    </header>
  );
}
