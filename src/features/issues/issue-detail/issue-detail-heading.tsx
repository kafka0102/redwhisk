import type { JSX } from "react";

import { BackButton } from "../../../shared/layout/back-button";

export function IssueDetailHeading({
  title,
  numberLabel,
  backLabel,
  disabled = false,
  onBack,
}: {
  title: string;
  numberLabel?: string;
  backLabel?: string;
  disabled?: boolean;
  onBack: () => void;
}): JSX.Element {
  return (
    <div className="issue-detail-heading">
      <BackButton
        className="issues-button"
        disabled={disabled}
        label={backLabel}
        onClick={onBack}
      />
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
    </div>
  );
}
