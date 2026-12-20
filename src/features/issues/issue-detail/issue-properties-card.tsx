import type { JSX } from "react";

import { useI18n } from "../../../shared/i18n/i18n";
import { formatIssueDetailTimestamp } from "./issue-detail-mode";
import type { ReadOnlyDetailLabel } from "./issue-readonly-labels";

export interface IssuePropertiesCardData {
  createdAt: number;
  statusChangedAt: number;
  sourceLabel: string;
  labels: readonly ReadOnlyDetailLabel[];
}

export function IssuePropertiesCard({
  properties,
}: {
  properties: IssuePropertiesCardData;
}): JSX.Element {
  const { locale, t } = useI18n();
  const rows = [
    {
      label: t("issues.createdAtLabel"),
      value: formatIssueDetailTimestamp(properties.createdAt, locale),
    },
    {
      label: t("issues.stageEnteredAtLabel"),
      value: formatIssueDetailTimestamp(properties.statusChangedAt, locale),
    },
    {
      label: t("issues.sourceLabel"),
      value: properties.sourceLabel,
    },
  ];

  return (
    <section
      aria-label={t("issues.propertiesTitle")}
      className="issue-detail-side-card session-issue-panel__card"
    >
      <div className="session-issue-panel__header">
        <h3 className="issue-detail__title">{t("issues.propertiesTitle")}</h3>
      </div>
      <div aria-hidden="true" className="issue-detail__divider" />
      <dl className="session-issue-panel__meta-list">
        {rows.map((row) => (
          <div className="session-issue-panel__meta-row" key={row.label}>
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
        {properties.labels.length > 0 ? (
          <div className="session-issue-panel__meta-row">
            <dt>{t("issues.labels")}</dt>
            <dd>
              <div
                aria-label={t("issues.labels")}
                className="issue-detail__readonly-labels"
                role="group"
              >
                {properties.labels.map((label) => (
                  <span
                    className={
                      label.color == null
                        ? "issue-detail__readonly-label"
                        : "issue-detail__readonly-label issue-detail__readonly-label--colored"
                    }
                    key={label.name.toLowerCase()}
                    style={
                      label.color == null
                        ? undefined
                        : { backgroundColor: label.color }
                    }
                  >
                    {label.name}
                  </span>
                ))}
              </div>
            </dd>
          </div>
        ) : null}
      </dl>
    </section>
  );
}
