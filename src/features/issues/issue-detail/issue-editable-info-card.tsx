import type { JSX, ReactNode } from "react";

import { useI18n } from "../../../shared/i18n/i18n";
import { getIssueStageLabel } from "../../../shared/issues/issue-stages";
import { getProjectIconColor } from "../../../shared/project/project-icon-color";
import type { DialogMode } from "../issue-activity-types";
import type { IssueLabelRecord, IssueRecord } from "../issue-commands";
import {
  issueForgeBadgeKey,
  issueNumberLabel,
  readIssueMirror,
  toBoardRecord,
} from "../issue-mirror-fields";
import { IssueSourceMark } from "../issue-source-mark";
import { IssueInitialStageField } from "./issue-initial-stage-field";
import { IssueLabelsPicker } from "./issue-labels-picker";

export interface IssueEditableInfoCardProps {
  mode: DialogMode;
  projectId: number;
  projectName?: string | null;
  projectColor?: string | null;
  selectedIssue: IssueRecord | null;
  sourceControl: ReactNode;
  enablePlanningStage: boolean;
  initialStatus: "planning" | "backlog";
  isSaving: boolean;
  availableLabels: IssueLabelRecord[];
  isLoadingLabels: boolean;
  labelIds: number[];
  labelsErrorMessage: string | null;
  onInitialStatusChange: (value: "planning" | "backlog") => void;
  onLabelsChange: (labelIds: number[]) => void;
  onOpenProjectLabelsSettings: () => void;
}

function resolveEditInfo(
  mode: DialogMode,
  selectedIssue: IssueRecord | null,
  t: ReturnType<typeof useI18n>["t"],
) {
  if (mode !== "edit" || selectedIssue == null) {
    return null;
  }
  const mirror = readIssueMirror(toBoardRecord(selectedIssue));
  const badgeLabel = t(issueForgeBadgeKey(mirror));
  return {
    issue: selectedIssue,
    mirror,
    sourceLabel:
      mirror.source === "remote" && mirror.externalNumber != null
        ? `${badgeLabel} ${issueNumberLabel(selectedIssue.number, mirror)}`
        : badgeLabel,
  };
}

export function IssueEditableInfoCard({
  mode,
  projectId,
  projectName,
  projectColor,
  selectedIssue,
  sourceControl,
  enablePlanningStage,
  initialStatus,
  isSaving,
  availableLabels,
  isLoadingLabels,
  labelIds,
  labelsErrorMessage,
  onInitialStatusChange,
  onLabelsChange,
  onOpenProjectLabelsSettings,
}: IssueEditableInfoCardProps): JSX.Element {
  const { t } = useI18n();
  const resolvedProjectName = projectName?.trim() || `#${projectId}`;
  const resolvedProjectColor =
    projectColor?.trim() ||
    getProjectIconColor({
      id: projectId,
      name: resolvedProjectName,
      path: "",
    });
  const editInfo = resolveEditInfo(mode, selectedIssue, t);

  return (
    <section
      aria-label={t("issues.infoCardTitle")}
      className="issue-detail-side-card session-issue-panel__card"
    >
      <div className="session-issue-panel__header">
        <h3 className="issue-detail__title">{t("issues.infoCardTitle")}</h3>
      </div>
      <div aria-hidden="true" className="issue-detail__divider" />
      <div className="issue-info-card__fields">
        <div className="issue-info-card__field">
          <span className="issue-info-card__label">
            {t("issues.infoProjectLabel")}
          </span>
          <div className="issue-info-card__project">
            <span
              aria-hidden="true"
              className="issue-info-card__project-dot"
              style={{ backgroundColor: resolvedProjectColor }}
            />
            <span
              className="issue-info-card__project-name"
              title={resolvedProjectName}
            >
              {resolvedProjectName}
            </span>
          </div>
        </div>

        {mode === "create" && sourceControl !== null ? (
          <div className="issue-info-card__field">
            <span className="issue-info-card__label">
              {t("issues.createSourceLabel")}
            </span>
            {sourceControl}
          </div>
        ) : null}

        {editInfo ? (
          <>
            <div className="issue-info-card__field">
              <span className="issue-info-card__label">
                {t("issues.createSourceLabel")}
              </span>
              <span className="issue-info-card__source-readonly">
                <IssueSourceMark decorative mirror={editInfo.mirror} />
                <span>{editInfo.sourceLabel}</span>
              </span>
            </div>
            <div className="issue-info-card__field">
              <span className="issue-info-card__label">
                {t("issues.currentStageLabel")}
              </span>
              <span
                className={`issue-info-card__stage-badge issue-list-row__stage-badge issue-list-row__stage-badge--${editInfo.issue.status}`}
              >
                <span
                  aria-hidden="true"
                  className={`issue-list-row__stage-dot issue-list-row__stage-dot--${editInfo.issue.status}`}
                />
                <span>{getIssueStageLabel(editInfo.issue.status, t)}</span>
              </span>
            </div>
          </>
        ) : null}

        {mode === "create" && enablePlanningStage ? (
          <div className="issue-info-card__field">
            <span className="issue-info-card__label">
              {t("issues.initialStageLabel")}
            </span>
            <IssueInitialStageField
              disabled={isSaving}
              value={initialStatus}
              onChange={onInitialStatusChange}
            />
          </div>
        ) : null}

        <div className="issue-info-card__field">
          <span className="issue-info-card__label">{t("issues.labels")}</span>
          <IssueLabelsPicker
            availableLabels={availableLabels}
            isLoading={isLoadingLabels}
            labelIds={labelIds}
            labelsErrorMessage={labelsErrorMessage}
            onChange={onLabelsChange}
            onOpenProjectLabelsSettings={onOpenProjectLabelsSettings}
          />
        </div>
      </div>
    </section>
  );
}
