import { CheckCircle2, FileDiff } from "lucide-react";
import type { ReactElement } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { RunEvalRecommendation } from "../../../../shared/commands/workflow-eval-commands";
import { useI18n } from "../../../../shared/i18n/i18n";
import {
  RECOMMENDATION_KIND_KEY,
  getRecChangePreview,
  getRecDescription,
  getRecFieldLabel,
  getRecNodeName,
  getRecPositionHint,
  getRecTitle,
  getRecTriggerReason,
} from "./team-collab-run-eval-copy";

export interface TeamCollabRunEvalRecItemProps {
  recommendation: RunEvalRecommendation;
  workflowName?: string;
  isBusy?: boolean;
  applyError?: string | null;
  onInspect: (recommendation: RunEvalRecommendation) => void;
}

/**
 * RunEval 单条模板改进建议：展示动作徽标、定位路径、字段、触发依据、变更预告与 Diff 入口。
 */
export function TeamCollabRunEvalRecItem({
  recommendation: rec,
  workflowName = "",
  isBusy = false,
  applyError = null,
  onInspect,
}: TeamCollabRunEvalRecItemProps): ReactElement {
  const { t } = useI18n();
  const nodeName = getRecNodeName(rec);
  const targetCrumb = rec.targetNodeId
    ? `${workflowName ? `${workflowName} → ` : ""}${nodeName ? `${nodeName} (${rec.targetNodeId})` : rec.targetNodeId}`
    : rec.targetTeamId !== null
      ? t("agentsFeature.workflowRun.runEvalRecTargetTeam", {
          teamId: rec.targetTeamId,
        })
      : null;
  const fieldLabel = getRecFieldLabel(rec, t);
  const title = getRecTitle(rec, t);
  const description = getRecDescription(rec, t);
  const triggerReason = getRecTriggerReason(rec, t);
  const positionHint = getRecPositionHint(rec, t);
  const changePreview = getRecChangePreview(rec);

  return (
    <li
      className={
        rec.applied ? "tf-eval-rec tf-eval-rec--applied" : "tf-eval-rec"
      }
      data-recommendation-id={rec.id}
    >
      <div className="tf-eval-rec__head">
        <div className="tf-eval-rec__meta">
          <Badge variant="outline">
            {t(RECOMMENDATION_KIND_KEY[rec.kind])}
          </Badge>
          {targetCrumb ? (
            <span className="tf-eval-rec__crumb">{targetCrumb}</span>
          ) : null}
          {rec.applied ? (
            <Badge
              className="tf-eval-rec__applied-badge"
              data-applied="true"
              variant="secondary"
            >
              <CheckCircle2 aria-hidden="true" className="size-3" />
              {t("agentsFeature.workflowRun.runEvalAppliedButton")}
            </Badge>
          ) : null}
        </div>

        <div className="tf-eval-rec__action">
          {rec.applied ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => onInspect(rec)}
            >
              <FileDiff aria-hidden="true" className="size-3.5" />
              {t("agentsFeature.workflowRun.runEvalViewAppliedDiffButton")}
            </Button>
          ) : (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={isBusy}
              onClick={() => onInspect(rec)}
            >
              <FileDiff aria-hidden="true" className="size-3.5" />
              {isBusy
                ? t("agentsFeature.workflowRun.runEvalApplyingButton")
                : t("agentsFeature.workflowRun.runEvalViewDiffApplyButton")}
            </Button>
          )}
        </div>
      </div>

      <div className="tf-eval-rec__main">
        <strong className="tf-eval-rec__title">{title}</strong>
        <span className="tf-eval-rec__field">
          {t("agentsFeature.workflowRun.runEvalRecFieldLabel")}: {fieldLabel}
        </span>
        {description ? (
          <p className="tf-eval-rec__desc">{description}</p>
        ) : null}

        <div className="tf-eval-rec__reasons">
          <span>
            <span className="tf-eval-rec__reason-label">
              {t("agentsFeature.workflowRun.runEvalRecTriggerLabel")}:
            </span>
            {triggerReason}
          </span>
          <span>
            <span className="tf-eval-rec__reason-label">
              {t("agentsFeature.workflowRun.runEvalRecPositionLabel")}:
            </span>
            {positionHint}
          </span>
        </div>

        <div className="tf-eval-rec__preview">
          {changePreview.kind === "add" ? (
            <>
              <span className="tf-eval-rec__preview-tag">
                + {t("agentsFeature.workflowRun.runEvalRecChangePreviewAdd")}
              </span>
              <span className="tf-eval-rec__preview-text">
                {changePreview.text}
              </span>
            </>
          ) : (
            <>
              <span className="tf-eval-rec__preview-tag">
                {t("agentsFeature.workflowRun.runEvalRecChangePreviewUpdate")}
              </span>
              <span className="tf-eval-rec__preview-old">
                {changePreview.oldValue}
              </span>
              <span aria-hidden="true">→</span>
              <span className="tf-eval-rec__preview-new">
                {changePreview.newValue}
              </span>
            </>
          )}
        </div>

        {rec.applied ? (
          <p className="tf-eval-rec__applied-note">
            {t("agentsFeature.workflowRun.runEvalAppliedSnapshotNote")}
          </p>
        ) : null}
        {applyError ? (
          <p className="tf-directive-card__alert" role="alert">
            {applyError}
          </p>
        ) : null}
      </div>
    </li>
  );
}
