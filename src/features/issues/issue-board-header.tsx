import { GitPullRequest } from "lucide-react";
import type { JSX, ReactNode } from "react";

import { useI18n } from "../../shared/i18n/i18n";
import { BackButton } from "../../shared/layout/back-button";
import type { ForgeProvider } from "../settings/issue-source-commands";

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

  const hasActions = Boolean(actions) || showPaneTabs;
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
