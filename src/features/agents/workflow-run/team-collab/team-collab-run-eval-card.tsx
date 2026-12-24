import { Award, CheckCircle2, RefreshCw, Sparkles } from "lucide-react";
import type { ReactElement } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type {
  RunEvalDimensionKey,
  RunEvalRecommendationKind,
  WorkflowRunEvalRecord,
  WorkflowRunNodeTelemetryRecord,
} from "../../../../shared/commands/workflow-eval-commands";
import { useI18n } from "../../../../shared/i18n/i18n";
import { parseBlockingCategoryCounts } from "./team-collab-artifacts";
import { TeamCollabBlockingCategoryBadges } from "./team-collab-blocking-list";

export interface TeamCollabRunEvalCardProps {
  evalRecord: WorkflowRunEvalRecord | null;
  telemetry?: readonly WorkflowRunNodeTelemetryRecord[];
  isLoading?: boolean;
  errorMessage?: string | null;
  applyingRecommendationId?: string | null;
  applyErrorById?: Readonly<Record<string, string>>;
  isRecalculating?: boolean;
  recalculateErrorMessage?: string | null;
  onApplyRecommendation?: (recommendationId: string) => void;
  onRecalculate?: () => void;
  onRetryLoad?: () => void;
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

const RECOMMENDATION_KIND_KEY: Record<RunEvalRecommendationKind, string> = {
  increase_max_reworks: "agentsFeature.workflowRun.runEvalRecKindMaxReworks",
  enable_require_confirm_after:
    "agentsFeature.workflowRun.runEvalRecKindConfirmAfter",
  append_node_instruction:
    "agentsFeature.workflowRun.runEvalRecKindAppendInstruction",
  adjust_team_max_dispatch_rounds:
    "agentsFeature.workflowRun.runEvalRecKindMaxDispatchRounds",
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

/**
 * 流程级 RunEval 终态评分卡：展示 5 维/历史 6 维评分、准入线徽标、Telemetry 汇总、阻塞分布与一键重算。
 */
export function TeamCollabRunEvalCard({
  evalRecord,
  telemetry = [],
  isLoading = false,
  errorMessage = null,
  applyingRecommendationId = null,
  applyErrorById = {},
  isRecalculating = false,
  recalculateErrorMessage = null,
  onApplyRecommendation,
  onRecalculate,
  onRetryLoad,
}: TeamCollabRunEvalCardProps): ReactElement | null {
  const { t } = useI18n();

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
  const telSummary = summarizeTelemetry(telemetry);
  const autoReworkCount = evalRecord.autoReworkCount ?? telSummary.reworks;
  const humanRejectCount = evalRecord.humanRejectCount ?? 0;
  const blockingCounts = parseBlockingCategoryCounts(
    evalRecord.blockingByCategory,
  );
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
            {evalRecord.recommendations.map((rec) => {
              const isApplyingThis = applyingRecommendationId === rec.id;
              const recError = applyErrorById[rec.id];
              return (
                <li
                  key={rec.id}
                  className="tf-eval-rec"
                  data-recommendation-id={rec.id}
                >
                  <div className="tf-eval-rec__main">
                    <div className="tf-eval-rec__meta">
                      <Badge variant="outline">
                        {t(RECOMMENDATION_KIND_KEY[rec.kind])}
                      </Badge>
                      {rec.targetNodeId ? (
                        <span className="tf-eval-rec__target">
                          {t("agentsFeature.workflowRun.runEvalRecTargetNode", {
                            nodeId: rec.targetNodeId,
                          })}
                        </span>
                      ) : null}
                    </div>
                    <strong className="tf-eval-rec__title">{rec.title}</strong>
                    {rec.description ? (
                      <p className="tf-eval-rec__desc">{rec.description}</p>
                    ) : null}
                    {rec.applied ? (
                      <p className="tf-eval-rec__applied-note">
                        {t(
                          "agentsFeature.workflowRun.runEvalAppliedSnapshotNote",
                        )}
                      </p>
                    ) : null}
                    {recError ? (
                      <p className="tf-directive-card__alert" role="alert">
                        {recError}
                      </p>
                    ) : null}
                  </div>
                  <div className="tf-eval-rec__action">
                    {rec.applied ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="secondary"
                        data-applied="true"
                        disabled
                      >
                        <CheckCircle2 aria-hidden="true" className="size-3.5" />
                        {t("agentsFeature.workflowRun.runEvalAppliedButton")}
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={isApplyingAny}
                        onClick={() => onApplyRecommendation?.(rec.id)}
                      >
                        {isApplyingThis
                          ? t("agentsFeature.workflowRun.runEvalApplyingButton")
                          : t("agentsFeature.workflowRun.runEvalApplyButton")}
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
