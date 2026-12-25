import { ArrowRight } from "lucide-react";
import type { ReactElement } from "react";

import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type {
  RunEvalAnchorOption,
  RunEvalRecommendation,
  RunEvalRecommendationPreview,
} from "../../../../shared/commands/workflow-eval-commands";
import { useI18n } from "../../../../shared/i18n/i18n";
import {
  formatParamValue,
  getAnchorDesc,
  getAnchorLabel,
  getPositionReason,
  getRecTriggerReason,
} from "./team-collab-run-eval-copy";
import type { InstructionDiffResult } from "./team-collab-run-eval-diff";

/**
 * Diff 确认弹窗顶部的 4 格结构化元信息网格。
 */
export function TeamCollabRunEvalDiffMeta({
  preview,
  recommendation,
  selectedAnchor,
  fieldLabel,
}: {
  preview: RunEvalRecommendationPreview;
  recommendation: RunEvalRecommendation;
  selectedAnchor: RunEvalAnchorOption | null;
  fieldLabel: string;
}): ReactElement {
  const { t } = useI18n();
  const targetCrumb = preview.targetNodeId
    ? `${preview.workflowName ? `${preview.workflowName} → ` : ""}${preview.targetNodeName ? `${preview.targetNodeName} (${preview.targetNodeId})` : preview.targetNodeId}`
    : preview.targetTeamName;

  return (
    <div className="tf-eval-diff-meta">
      <div>
        <span className="tf-eval-diff-meta__k">
          {t("agentsFeature.workflowRun.runEvalDiffTargetLabel")}
        </span>
        <span className="tf-eval-diff-meta__v">{targetCrumb}</span>
      </div>
      <div>
        <span className="tf-eval-diff-meta__k">
          {t("agentsFeature.workflowRun.runEvalRecFieldLabel")}
        </span>
        <span className="tf-eval-diff-meta__v">{fieldLabel}</span>
      </div>
      <div>
        <span className="tf-eval-diff-meta__k">
          {t("agentsFeature.workflowRun.runEvalRecTriggerLabel")}
        </span>
        <span className="tf-eval-diff-meta__v">
          {getRecTriggerReason(recommendation, t)}
        </span>
      </div>
      <div>
        <span className="tf-eval-diff-meta__k">
          {t("agentsFeature.workflowRun.runEvalRecPositionLabel")}
        </span>
        <span className="tf-eval-diff-meta__v">
          {getPositionReason(preview, selectedAnchor, t)}
        </span>
      </div>
    </div>
  );
}

export interface TeamCollabRunEvalInstructionDiffProps {
  preview: RunEvalRecommendationPreview;
  fieldLabel: string;
  isApplied: boolean;
  isLoading: boolean;
  selectedAnchor: RunEvalAnchorOption | null;
  diffMode: "unified" | "split";
  diffResult: InstructionDiffResult;
  editedSnippet: string;
  isSnippetEmpty: boolean;
  showAlreadySatisfiedNote: boolean;
  onAnchorChange: (nextAnchorId: string | null) => void;
  onDiffModeChange: (mode: "unified" | "split") => void;
  onEditedSnippetChange: (value: string) => void;
}

/**
 * 指令类模板变更视图：锚点 Select、Unified/Split 切换、逐行 Diff 与可微调文本框。
 */
export function TeamCollabRunEvalInstructionDiff({
  preview,
  fieldLabel,
  isApplied,
  isLoading,
  selectedAnchor,
  diffMode,
  diffResult,
  editedSnippet,
  isSnippetEmpty,
  showAlreadySatisfiedNote,
  onAnchorChange,
  onDiffModeChange,
  onEditedSnippetChange,
}: TeamCollabRunEvalInstructionDiffProps): ReactElement {
  const { t } = useI18n();

  return (
    <>
      <div className="tf-eval-diff-toolbar">
        {selectedAnchor ? (
          <div className="tf-eval-diff-anchor">
            <span className="tf-eval-diff-anchor__label">
              {t("agentsFeature.workflowRun.runEvalDiffAnchorLabel")}
            </span>
            <Select
              disabled={isApplied || isLoading}
              value={selectedAnchor.id}
              onValueChange={onAnchorChange}
            >
              <SelectTrigger
                aria-label={t(
                  "agentsFeature.workflowRun.runEvalDiffAnchorLabel",
                )}
                size="sm"
              >
                <SelectValue>{getAnchorLabel(selectedAnchor, t)}</SelectValue>
              </SelectTrigger>
              <SelectContent alignItemWithTrigger={false}>
                {preview.anchorOptions.map((opt) => (
                  <SelectItem key={opt.id} value={opt.id}>
                    <div className="tf-eval-select-opt">
                      <span>{getAnchorLabel(opt, t)}</span>
                      <span className="tf-eval-select-opt__desc">
                        {getAnchorDesc(opt, t)}
                      </span>
                    </div>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}

        <div className="tf-diff-seg">
          <button
            aria-pressed={diffMode === "unified"}
            className="tf-diff-seg__btn"
            type="button"
            onClick={() => onDiffModeChange("unified")}
          >
            {t("agentsFeature.workflowRun.runEvalDiffModeUnified")}
          </button>
          <button
            aria-pressed={diffMode === "split"}
            className="tf-diff-seg__btn"
            type="button"
            onClick={() => onDiffModeChange("split")}
          >
            {t("agentsFeature.workflowRun.runEvalDiffModeSplit")}
          </button>
        </div>
      </div>

      {showAlreadySatisfiedNote ? (
        <p className="tf-eval-diff-note">
          {t("agentsFeature.workflowRun.runEvalDiffAlreadySatisfied")}
        </p>
      ) : null}

      <div className="tf-diff-box">
        <div className="tf-diff-box__head">
          <span>
            {t("agentsFeature.workflowRun.runEvalDiffHeaderStats", {
              field: fieldLabel,
              count: diffResult.addedLineCount,
            })}
          </span>
          {isApplied ? (
            <Badge variant="secondary">
              {t("agentsFeature.workflowRun.runEvalAppliedButton")}
            </Badge>
          ) : null}
        </div>
        {diffMode === "unified" ? (
          <div className="tf-diff-scroll">
            {diffResult.unifiedLines.map((line, idx) => (
              <div
                key={`${line.kind}-${line.lineNumber}-${idx}`}
                className={`tf-diff-line tf-diff-line--${line.kind}`}
              >
                <span className="tf-diff-ln">{line.lineNumber}</span>
                <span className="tf-diff-sig">{line.marker}</span>
                <span className="tf-diff-text">{line.text || " "}</span>
              </div>
            ))}
          </div>
        ) : (
          <div className="tf-diff-split">
            <div className="tf-diff-split__col">
              <div className="tf-diff-split__title">
                {t("agentsFeature.workflowRun.runEvalDiffBeforeTitle")}
              </div>
              {diffResult.splitRows.map((row, idx) => (
                <div
                  key={`l-${idx}`}
                  className={`tf-diff-split__line tf-diff-line--${row.leftKind}`}
                >
                  <span className="tf-diff-ln">{row.leftLineNumber ?? ""}</span>
                  <span className="tf-diff-text">{row.leftText || " "}</span>
                </div>
              ))}
            </div>
            <div className="tf-diff-split__col">
              <div className="tf-diff-split__title">
                {t("agentsFeature.workflowRun.runEvalDiffAfterTitle")}
              </div>
              {diffResult.splitRows.map((row, idx) => (
                <div
                  key={`r-${idx}`}
                  className={`tf-diff-split__line tf-diff-line--${row.rightKind}`}
                >
                  <span className="tf-diff-ln">{row.rightLineNumber}</span>
                  <span className="tf-diff-text">{row.rightText || " "}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      <label className="tf-eval-edit-field">
        <span className="tf-eval-edit-field__label">
          {t(
            isApplied
              ? "agentsFeature.workflowRun.runEvalDiffSnippetReadonlyLabel"
              : "agentsFeature.workflowRun.runEvalDiffSnippetLabel",
          )}
        </span>
        <textarea
          className="tf-eval-edit-textarea"
          readOnly={isApplied}
          value={isApplied ? (preview.defaultSnippet ?? "") : editedSnippet}
          onChange={(event) => onEditedSnippetChange(event.target.value)}
        />
        {isSnippetEmpty ? (
          <span className="tf-directive-card__alert">
            {t("agentsFeature.workflowRun.runEvalDiffSnippetEmpty")}
          </span>
        ) : null}
      </label>
    </>
  );
}

/**
 * 参数/开关类模板变更对比卡：修改前 → 修改后。
 */
export function TeamCollabRunEvalParamDiff({
  preview,
}: {
  preview: RunEvalRecommendationPreview;
}): ReactElement {
  const { t } = useI18n();
  return (
    <div className="tf-param-diff">
      <div
        className="tf-param-box tf-param-box--old"
        data-testid="param-diff-before"
      >
        <span className="tf-param-box__label">
          {t("agentsFeature.workflowRun.runEvalDiffBeforeLabel")}
        </span>
        <span className="tf-param-box__value">
          {formatParamValue(preview.fieldKey, preview.beforeValue, t)}
        </span>
      </div>
      <ArrowRight
        aria-hidden="true"
        className="size-4 justify-self-center text-muted-foreground"
      />
      <div
        className="tf-param-box tf-param-box--new"
        data-testid="param-diff-after"
      >
        <span className="tf-param-box__label">
          {t("agentsFeature.workflowRun.runEvalDiffAfterLabel")}
        </span>
        <span className="tf-param-box__value">
          {formatParamValue(preview.fieldKey, preview.afterValue, t)}
        </span>
      </div>
    </div>
  );
}
