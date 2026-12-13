import type { JSX } from "react";

import { useI18n } from "../../shared/i18n/i18n";
import type { IssueListBucket } from "./issue-board-list-model";

export function IssueBoardModeBar({
  bucket,
  openCount,
  closedCount,
  onBucketChange,
}: {
  bucket: IssueListBucket;
  openCount: number;
  closedCount: number;
  onBucketChange: (bucket: IssueListBucket) => void;
}): JSX.Element {
  const { t } = useI18n();
  return (
    <div className="issue-board-mode">
      <div
        aria-label={t("issues.issueStateFilters")}
        className="issue-board-mode__filters"
        role="group"
      >
        <FilterButton
          count={openCount}
          label={t("issues.filterOpen")}
          pressed={bucket === "open"}
          onClick={() => onBucketChange("open")}
        />
        <FilterButton
          count={closedCount}
          label={t("issues.filterClosed")}
          pressed={bucket === "closed"}
          onClick={() => onBucketChange("closed")}
        />
      </div>
      <span className="issue-board-mode__hint">
        {t("issues.listDetailHint")}
      </span>
    </div>
  );
}

function FilterButton({
  label,
  count,
  pressed,
  onClick,
}: {
  label: string;
  count: number;
  pressed: boolean;
  onClick: () => void;
}): JSX.Element {
  return (
    <button
      aria-pressed={pressed}
      className="issue-board-mode__filter"
      type="button"
      onClick={onClick}
    >
      {label} (<span className="issue-board-mode__count">{count}</span>)
    </button>
  );
}
