import type { JSX } from "react";

import { useI18n } from "../../../shared/i18n/i18n";
import { getIssueStageLabel } from "../../../shared/issues/issue-stages";
import { BackButton } from "../../../shared/layout/back-button";
import type { IssueStatus } from "../issue-commands";
import type { IssueMirrorView } from "../issue-mirror-fields";
import { IssueSourceMark } from "../issue-source-mark";

export function IssueDetailHeading({
  title,
  numberLabel,
  backLabel,
  disabled = false,
  sourceMirror,
  status,
  onBack,
}: {
  title: string;
  numberLabel?: string;
  backLabel?: string;
  disabled?: boolean;
  sourceMirror?: IssueMirrorView | null;
  status?: IssueStatus | null;
  onBack: () => void;
}): JSX.Element {
  const { t } = useI18n();

  return (
    <div className="issue-detail-heading">
      <BackButton
        className="issues-button"
        disabled={disabled}
        label={backLabel}
        onClick={onBack}
      />
      {sourceMirror ? <IssueSourceMark mirror={sourceMirror} /> : null}
      <h2 className="issue-surface-header__title">
        {numberLabel ? (
          <>
            <span>{numberLabel}</span>
            {" · "}
            <span>{title}</span>
          </>
        ) : (
          title
        )}
      </h2>
      {status ? (
        <span
          className={`issue-detail-heading__status-badge issue-list-row__stage-badge issue-list-row__stage-badge--${status}`}
        >
          <span
            aria-hidden="true"
            className={`issue-list-row__stage-dot issue-list-row__stage-dot--${status}`}
          />
          <span>{getIssueStageLabel(status, t)}</span>
        </span>
      ) : null}
    </div>
  );
}
