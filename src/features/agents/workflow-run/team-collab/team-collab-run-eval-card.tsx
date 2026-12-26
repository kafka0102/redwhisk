import { Award, RefreshCw, Sparkles } from "lucide-react";
import { memo, useCallback, useMemo, useState, type ReactElement } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type {
  LaunchRunManualRetroInput,
  LaunchRunManualRetroResponse,
  PreviewRunEvalRecommendationInput,
  RunEvalDimensionKey,
  RunEvalRecommendation,
  RunEvalRecommendationPreview,
  WorkflowRunEvalRecord,
  WorkflowRunNodeTelemetryRecord,
} from "../../../../shared/commands/workflow-eval-commands";
import { useI18n } from "../../../../shared/i18n/i18n";
import { parseBlockingCategoryCounts } from "./team-collab-artifacts";
import { TeamCollabBlockingCategoryBadges } from "./team-collab-blocking-list";
import {
  TeamCollabRunEvalDiffDialog,
  type ConfirmApplyRecommendationParams,
} from "./team-collab-run-eval-diff-dialog";
import { TeamCollabRunEvalRecItem } from "./team-collab-run-eval-rec-item";
import { TeamCollabRunEvalRetroSection } from "./team-collab-run-eval-retro-section";

export interface TeamCollabRunEvalCardProps {
  evalRecord: WorkflowRunEvalRecord | null;
  workflowName?: string;
  telemetry?: readonly WorkflowRunNodeTelemetryRecord[];
  isLoading?: boolean;
  errorMessage?: string | null;
  applyingRecommendationId?: string | null;
  applyErrorById?: Readonly<Record<string, string>>;
  isRecalculating?: boolean;
  recalculateErrorMessage?: string | null;
  isLaunchingManualRetro?: boolean;
  manualRetroErrorMessage?: string | null;
  onApplyRecommendation?: (
    params: ConfirmApplyRecommendationParams,
  ) => Promise<boolean> | boolean | void;
  onPreviewRecommendation?: (
    input: PreviewRunEvalRecommendationInput,
  ) => Promise<RunEvalRecommendationPreview>;
  onRecalculate?: () => void;
  onRetryLoad?: () => void;
  onOpenRetro?: () => void;
  onLaunchManualRetro?: (
    params: Omit<LaunchRunManualRetroInput, "runId">,
  ) => Promise<LaunchRunManualRetroResponse | null>;
}

const DIMENSION_LABEL_KEY: Record<RunEvalDimensionKey, string> = {
  delivery_outcome: "agentsFeature.workflowRun.runEvalDimDeliveryOutcome",
  control_flow: "agentsFeature.workflowRun.runEvalDimControlFlow",
  duration_efficiency: "agentsFeature.workflowRun.runEvalDimDurationEfficiency",
  tool_economy: "agentsFeature.workflowRun.runEvalDimToolEconomy",
  token_economy: "agentsFeature.workflowRun.runEvalDimTokenEconomy",
  error_recovery: "agentsFeature.workflowRun.runEvalDimErrorRecovery",
  delivery_completeness:
    "agentsFeature.workflowRun.runEvalDimDeliveryCompleteness",
};

function formatDurationMs(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  if (safe < 1_000) return `${safe}ms`;
  if (safe < 60_000) return `${(safe / 1_000).toFixed(1)}s`;
  const totalSec = Math.round(safe / 1_000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}m ${secs}s`;
}

function summarizeTelemetry(rows: readonly WorkflowRunNodeTelemetryRecord[]): {
  durationMs: number;
  tokenInput: number;
  tokenOutput: number;
  toolCallsTotal: number;
  toolCallsFailed: number;
  reworks: number;
} {
  let durationMs = 0;
  let tokenInput = 0;
  let tokenOutput = 0;
  let toolCallsTotal = 0;
  let toolCallsFailed = 0;
  let reworks = 0;
  for (const row of rows) {
    durationMs += Math.max(0, row.processingMs);
    tokenInput += Math.max(0, row.tokenInput);
    tokenOutput += Math.max(0, row.tokenOutput);
    toolCallsTotal += Math.max(0, row.toolCallsTotal);
    toolCallsFailed += Math.max(0, row.toolCallsFailed);
    reworks += Math.max(0, row.reworkTriggered);
  }
  return {
    durationMs,
    tokenInput,
    tokenOutput,
    toolCallsTotal,
    toolCallsFailed,
    reworks,
  };
}

const EMPTY_TELEMETRY: readonly WorkflowRunNodeTelemetryRecord[] = [];
const EMPTY_APPLY_ERROR_BY_ID: Readonly<Record<string, string>> = {};

/**
 * 流程级 RunEval 终态评分卡：展示 5 维/历史 6 维评分、准入线徽标、Telemetry 汇总、模板 Diff 建议与定向 Retro 区。
 */
export const TeamCollabRunEvalCard = memo(function TeamCollabRunEvalCard({
  evalRecord,
  workflowName,
  telemetry = EMPTY_TELEMETRY,
  isLoading = false,
  errorMessage = null,
  applyingRecommendationId = null,
  applyErrorById = EMPTY_APPLY_ERROR_BY_ID,
  isRecalculating = false,
  recalculateErrorMessage = null,
  isLaunchingManualRetro = false,
  manualRetroErrorMessage = null,
  onApplyRecommendation,
  onPreviewRecommendation,
  onRecalculate,
  onRetryLoad,
  onOpenRetro,
  onLaunchManualRetro,
}: TeamCollabRunEvalCardProps): ReactElement | null {
  const { t } = useI18n();
  const [activeDiffRecId, setActiveDiffRecId] = useState<string | null>(null);

  const activeDiffRec: RunEvalRecommendation | null = useMemo(() => {
    if (!evalRecord || !activeDiffRecId) return null;
    return (
      evalRecord.recommendations.find((rec) => rec.id === activeDiffRecId) ??
      null
    );
  }, [activeDiffRecId, evalRecord]);

  const handleInspect = useCallback((rec: RunEvalRecommendation) => {
    setActiveDiffRecId(rec.id);
  }, []);

  const handleConfirmApply = useCallback(
    async (params: ConfirmApplyRecommendationParams): Promise<boolean> => {
      if (!onApplyRecommendation) return true;
      const result = await onApplyRecommendation(params);
      return result !== false;
    },
    [onApplyRecommendation],
  );

  const handleDiffDialogOpenChange = useCallback((nextOpen: boolean) => {
    if (!nextOpen) setActiveDiffRecId(null);
  }, []);

  const telSummary = useMemo(() => summarizeTelemetry(telemetry), [telemetry]);
  const blockingCategoryCountsInput = evalRecord?.blockingByCategory;
  const blockingCounts = useMemo(
    () => parseBlockingCategoryCounts(blockingCategoryCountsInput),
    [blockingCategoryCountsInput],
  );

  if (isLoading && !evalRecord) {
    return (
      <p className="tf-feed-notice" role="status">
        {t("agentsFeature.workflowRun.runEvalLoading")}
      </p>
    );
  }

  if (errorMessage && !evalRecord) {
    return (
      <div className="tf-eval-card tf-eval-card--error" role="alert">
        <span>{errorMessage}</span>
        {onRetryLoad ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={onRetryLoad}
          >
            {t("agentsFeature.workflowRun.runEvalRetry")}
          </Button>
        ) : null}
      </div>
    );
  }

  if (!evalRecord) {
    return null;
  }

  const passed = evalRecord.passedThreshold;
  const autoReworkCount = evalRecord.autoReworkCount ?? telSummary.reworks;
  const humanRejectCount = evalRecord.humanRejectCount ?? 0;
  const hasBlockingDistribution = Object.keys(blockingCounts).length > 0;
  const isApplyingAny = applyingRecommendationId !== null;

  return (
    <section
      aria-label={t("agentsFeature.workflowRun.runEvalTitle")}
      className="tf-eval-card"
      data-eval-id={evalRecord.id}
    >
      <div className="tf-eval-card__head">
        <div className="tf-head__left">
          <Award aria-hidden="true" className="size-4 text-muted-foreground" />
          <strong className="tf-author">
            {t("agentsFeature.workflowRun.runEvalTitle")}
          </strong>
          <span className="tf-eval-score" data-testid="run-eval-total-score">
            {evalRecord.totalScore}
          </span>
          <span className="tf-eval-score__max">/ 100</span>
          <Badge
            data-testid="run-eval-threshold-badge"
            data-threshold-passed={passed ? "true" : "false"}
            variant={passed ? "secondary" : "destructive"}
          >
            {t(
              passed
                ? "agentsFeature.workflowRun.runEvalThresholdPass"
                : "agentsFeature.workflowRun.runEvalThresholdWarn",
            )}
          </Badge>
        </div>
        {onRecalculate ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={isRecalculating}
            onClick={onRecalculate}
          >
            <RefreshCw
              aria-hidden="true"
              className={isRecalculating ? "size-3 animate-spin" : "size-3"}
            />
            {t(
              isRecalculating
                ? "agentsFeature.workflowRun.runEvalRecalculatingButton"
                : "agentsFeature.workflowRun.runEvalRecalculateButton",
            )}
          </Button>
        ) : null}
      </div>

      {recalculateErrorMessage ? (
        <p className="tf-directive-card__alert" role="alert">
          {recalculateErrorMessage}
        </p>
      ) : null}

      {evalRecord.summary ? (
        <p className="tf-eval-card__summary">{evalRecord.summary}</p>
      ) : null}

      <div className="tf-eval-telemetry">
        <span>
          {t("agentsFeature.workflowRun.runEvalTelemetryDuration", {
            duration: formatDurationMs(telSummary.durationMs),
          })}
        </span>
        <span>
          {t("agentsFeature.workflowRun.runEvalTelemetryTokens", {
            input: telSummary.tokenInput.toLocaleString("en-US"),
            output: telSummary.tokenOutput.toLocaleString("en-US"),
          })}
        </span>
        <span>
          {t("agentsFeature.workflowRun.runEvalTelemetryTools", {
            total: telSummary.toolCallsTotal,
            failed: telSummary.toolCallsFailed,
          })}
        </span>
        <span>
          {t("agentsFeature.workflowRun.runEvalTelemetryAutoReworks", {
            count: autoReworkCount,
          })}
        </span>
        <span>
          {t("agentsFeature.workflowRun.runEvalTelemetryHumanRejects", {
            count: humanRejectCount,
          })}
        </span>
      </div>

      {hasBlockingDistribution ? (
        <div
          className="tf-eval-blocking"
          data-testid="run-eval-blocking-distribution"
        >
          <span className="tf-eval-blocking__label">
            {t("agentsFeature.workflowRun.runEvalBlockingDistributionLabel")}
          </span>
          <TeamCollabBlockingCategoryBadges counts={blockingCounts} />
        </div>
      ) : null}

      <div className="tf-eval-dimensions">
        {evalRecord.dimensions.map((dim) => {
          const pct = Math.max(0, Math.min(100, dim.score));
          const weightPct = Math.round(dim.weight * 100);
          return (
            <div key={dim.key} className="tf-eval-dim">
              <div className="tf-eval-dim__row">
                <span className="tf-eval-dim__label">
                  {t(DIMENSION_LABEL_KEY[dim.key])}
                </span>
                <span className="tf-eval-dim__meta">
                  {weightPct}% · {dim.score}
                </span>
              </div>
              <div className="tf-eval-dim__track">
                <div
                  className="tf-eval-dim__fill"
                  style={{ width: `${pct}%` }}
                />
              </div>
              {dim.detail ? (
                <p className="tf-eval-dim__detail">{dim.detail}</p>
              ) : null}
            </div>
          );
        })}
      </div>

      <div className="tf-eval-recs">
        <div className="tf-eval-recs__head">
          <span className="tf-eval-recs__title">
            <Sparkles aria-hidden="true" className="size-3.5" />
            {t("agentsFeature.workflowRun.runEvalRecommendationsTitle")}
          </span>
          <span className="tf-eval-recs__hint">
            {t("agentsFeature.workflowRun.runEvalTemplateOnlyHint")}
          </span>
        </div>

        {evalRecord.recommendations.length === 0 ? (
          <p className="tf-feed-notice">
            {t("agentsFeature.workflowRun.runEvalNoRecommendations")}
          </p>
        ) : (
          <ul className="tf-eval-recs__list">
            {evalRecord.recommendations.map((rec) => (
              <TeamCollabRunEvalRecItem
                key={rec.id}
                applyError={applyErrorById[rec.id] ?? null}
                isBusy={isApplyingAny}
                recommendation={rec}
                workflowName={workflowName}
                onInspect={handleInspect}
              />
            ))}
          </ul>
        )}
      </div>

      <TeamCollabRunEvalRetroSection
        errorMessage={manualRetroErrorMessage}
        isLaunching={isLaunchingManualRetro}
        retroAdvice={evalRecord.retroAdvice ?? null}
        onLaunchManualRetro={onLaunchManualRetro}
        onOpenRetro={onOpenRetro}
      />

      <TeamCollabRunEvalDiffDialog
        applyError={
          activeDiffRec ? (applyErrorById[activeDiffRec.id] ?? null) : null
        }
        evalId={evalRecord.id}
        isApplying={
          activeDiffRec !== null &&
          applyingRecommendationId === activeDiffRec.id
        }
        open={activeDiffRec !== null}
        recommendation={activeDiffRec}
        onConfirmApply={handleConfirmApply}
        onOpenChange={handleDiffDialogOpenChange}
        onPreview={onPreviewRecommendation}
      />
    </section>
  );
});
