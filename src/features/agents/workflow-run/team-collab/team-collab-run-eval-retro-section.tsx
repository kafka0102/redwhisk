import { ChevronDown, ChevronRight, FileSearch, Play } from "lucide-react";
import { useMemo, useState, type ReactElement } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type {
  LaunchRunManualRetroInput,
  LaunchRunManualRetroResponse,
  RunEvalRetroAdvice,
  RunManualRetroCandidate,
} from "../../../../shared/commands/workflow-eval-commands";
import { useI18n } from "../../../../shared/i18n/i18n";
import {
  RETRO_DIM_LABEL_KEY,
  formatRetroCandidateLabel,
  getCannotResumeReason,
  getFallbackReasonLabel,
  getRetroAdviceReason,
} from "./team-collab-run-eval-retro-copy";

export interface TeamCollabRunEvalRetroSectionProps {
  retroAdvice: RunEvalRetroAdvice | null;
  onOpenRetro?: () => void;
  onLaunchManualRetro?: (
    params: Omit<LaunchRunManualRetroInput, "runId">,
  ) => Promise<LaunchRunManualRetroResponse | null>;
  isLaunching?: boolean;
  errorMessage?: string | null;
}

/**
 * 集成在 RunEval 卡片底部的终态「会话复盘 · Retro」区块，支持高摩擦建议、顺畅态折叠、定向发起与 7 维证据入口。
 */
export function TeamCollabRunEvalRetroSection({
  retroAdvice,
  onOpenRetro,
  onLaunchManualRetro,
  isLaunching = false,
  errorMessage = null,
}: TeamCollabRunEvalRetroSectionProps): ReactElement | null {
  const { t } = useI18n();
  const [manualExpanded, setManualExpanded] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [fallbackNotice, setFallbackNotice] = useState<{
    sessionId: number;
    reason: string;
  } | null>(null);

  const candidates = useMemo(
    () => retroAdvice?.candidates ?? [],
    [retroAdvice],
  );
  const defaultTargetId = retroAdvice?.recommendedTargetId ?? "";
  const selectionScope = `${defaultTargetId}:${retroAdvice?.shouldRecommend ?? false}:${retroAdvice?.reasonCode ?? ""}`;
  const [pickedTarget, setPickedTarget] = useState<{
    scope: string;
    targetId: string;
  }>({ scope: selectionScope, targetId: defaultTargetId });
  const selectedTargetId =
    pickedTarget.scope === selectionScope
      ? pickedTarget.targetId
      : defaultTargetId;

  if (!retroAdvice && !onOpenRetro) {
    return null;
  }

  const selectedCandidate: RunManualRetroCandidate | null =
    candidates.find((cand) => cand.targetId === selectedTargetId) ??
    candidates[0] ??
    null;

  const formatCandidateLabel = (cand: RunManualRetroCandidate): string =>
    formatRetroCandidateLabel(cand, t);

  const shouldShowControls =
    retroAdvice !== null && (retroAdvice.shouldRecommend || manualExpanded);
  const willAutoFallback =
    selectedCandidate !== null &&
    selectedCandidate.mode === "resume" &&
    !selectedCandidate.canResume;
  const cannotReasonText = selectedCandidate
    ? getCannotResumeReason(selectedCandidate.cannotResumeReason, t)
    : "";

  const handleConfirmLaunch = async (
    candidate: RunManualRetroCandidate,
    launcher: NonNullable<
      TeamCollabRunEvalRetroSectionProps["onLaunchManualRetro"]
    >,
  ): Promise<void> => {
    setFallbackNotice(null);
    const res = await launcher({
      targetNodeId: candidate.nodeId,
      targetSessionId: candidate.mode === "resume" ? candidate.sessionId : null,
      forceNewSession: candidate.mode === "new",
    });
    if (!res) return;
    if (res.mode === "standalone_fallback" && res.fallbackReason) {
      setFallbackNotice({
        sessionId: res.sessionId,
        reason: res.fallbackReason,
      });
    }
    setConfirmOpen(false);
  };

  return (
    <div
      className={
        retroAdvice?.shouldRecommend
          ? "tf-eval-retro tf-eval-retro--recommend"
          : "tf-eval-retro"
      }
      data-testid="run-eval-retro-section"
    >
      <div className="tf-eval-retro__top">
        <div className="tf-eval-retro__info">
          <div className="tf-eval-retro__headline">
            <strong className="tf-eval-recs__title">
              {t("agentsFeature.workflowRun.runEvalRetroSectionTitle")}
            </strong>
            {retroAdvice ? (
              <Badge
                data-testid="run-eval-retro-badge"
                variant={retroAdvice.shouldRecommend ? "outline" : "secondary"}
              >
                {t(
                  retroAdvice.shouldRecommend
                    ? "agentsFeature.workflowRun.runEvalRetroBadgeRecommend"
                    : "agentsFeature.workflowRun.runEvalRetroBadgeSkip",
                )}
              </Badge>
            ) : null}
            {retroAdvice?.evidenceSummaryByDim.map((item) => (
              <Badge key={item.dimension} variant="outline">
                {t("agentsFeature.workflowRun.runEvalRetroDimHit", {
                  dim: t(RETRO_DIM_LABEL_KEY[item.dimension]),
                  count: item.count,
                })}
              </Badge>
            ))}
          </div>
          {retroAdvice ? (
            <p className="tf-eval-retro__desc">
              {getRetroAdviceReason(retroAdvice, t)}
            </p>
          ) : null}
        </div>

        <div className="tf-eval-retro__head-actions">
          {retroAdvice && !retroAdvice.shouldRecommend ? (
            <Button
              aria-expanded={manualExpanded}
              size="xs"
              type="button"
              variant="ghost"
              onClick={() => setManualExpanded((prev) => !prev)}
            >
              {manualExpanded ? (
                <ChevronDown aria-hidden="true" className="size-3.5" />
              ) : (
                <ChevronRight aria-hidden="true" className="size-3.5" />
              )}
              {t(
                manualExpanded
                  ? "agentsFeature.workflowRun.runEvalRetroCollapseManual"
                  : "agentsFeature.workflowRun.runEvalRetroExpandManual",
              )}
            </Button>
          ) : null}
          {onOpenRetro && !shouldShowControls ? (
            <Button
              size="xs"
              type="button"
              variant="outline"
              onClick={onOpenRetro}
            >
              <FileSearch aria-hidden="true" className="size-3.5" />
              {t("agentsFeature.workflowRun.runEvalRetroEvidenceButton")}
            </Button>
          ) : null}
        </div>
      </div>

      {shouldShowControls ? (
        <div className="tf-eval-retro__controls">
          <div className="tf-eval-retro__target">
            <span className="tf-eval-retro__target-label">
              {t("agentsFeature.workflowRun.runEvalRetroTargetLabel")}
            </span>
            {selectedCandidate ? (
              <Select
                disabled={isLaunching}
                value={selectedCandidate.targetId}
                onValueChange={(nextId) => {
                  if (nextId) {
                    setPickedTarget({
                      scope: selectionScope,
                      targetId: nextId,
                    });
                  }
                }}
              >
                <SelectTrigger
                  aria-label={t(
                    "agentsFeature.workflowRun.runEvalRetroTargetLabel",
                  )}
                  size="sm"
                >
                  <SelectValue>
                    {formatCandidateLabel(selectedCandidate)}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent alignItemWithTrigger={false}>
                  {candidates.map((cand) => (
                    <SelectItem key={cand.targetId} value={cand.targetId}>
                      <div className="tf-eval-select-opt">
                        <span>{formatCandidateLabel(cand)}</span>
                        {cand.mode === "resume" && !cand.canResume ? (
                          <span className="tf-eval-select-opt__desc">
                            {getCannotResumeReason(cand.cannotResumeReason, t)}
                          </span>
                        ) : null}
                      </div>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <span className="tf-eval-retro__desc">
                {t("agentsFeature.workflowRun.runEvalRetroNoCandidates")}
              </span>
            )}
          </div>

          <div className="tf-eval-retro__btns">
            {onOpenRetro ? (
              <Button
                size="xs"
                type="button"
                variant="outline"
                onClick={onOpenRetro}
              >
                <FileSearch aria-hidden="true" className="size-3.5" />
                {t("agentsFeature.workflowRun.runEvalRetroEvidenceButton")}
              </Button>
            ) : null}
            <Button
              disabled={
                !selectedCandidate || !onLaunchManualRetro || isLaunching
              }
              size="xs"
              type="button"
              variant="default"
              onClick={() => setConfirmOpen(true)}
            >
              <Play aria-hidden="true" className="size-3" />
              {t(
                isLaunching
                  ? "agentsFeature.workflowRun.runEvalRetroLaunchingButton"
                  : "agentsFeature.workflowRun.runEvalRetroLaunchButton",
              )}
            </Button>
          </div>
        </div>
      ) : null}

      {shouldShowControls && willAutoFallback && cannotReasonText ? (
        <p className="tf-eval-retro__fallback-hint">
          {t("agentsFeature.workflowRun.runEvalRetroFallbackHint", {
            reason: cannotReasonText,
          })}
        </p>
      ) : null}

      {fallbackNotice ? (
        <p className="tf-eval-retro__fallback-hint" role="status">
          {t("agentsFeature.workflowRun.runEvalRetroFallbackLaunched", {
            sessionId: fallbackNotice.sessionId,
            reason: getFallbackReasonLabel(fallbackNotice.reason, t),
          })}
        </p>
      ) : null}

      {errorMessage && !confirmOpen ? (
        <p className="tf-directive-card__alert" role="alert">
          {errorMessage}
        </p>
      ) : null}

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {t("agentsFeature.workflowRun.runEvalRetroConfirmTitle")}
            </DialogTitle>
            {selectedCandidate ? (
              <DialogDescription>
                {formatCandidateLabel(selectedCandidate)}
              </DialogDescription>
            ) : null}
          </DialogHeader>
          {selectedCandidate ? (
            <div className="tf-eval-retro-confirm">
              <div className="tf-eval-retro-confirm__row">
                <span className="tf-eval-diff-meta__k">
                  {t(
                    "agentsFeature.workflowRun.runEvalRetroConfirmTargetLabel",
                  )}
                </span>
                <span className="tf-eval-diff-meta__v">
                  {selectedCandidate.memberName
                    ? `${selectedCandidate.memberName} (${selectedCandidate.nodeName})`
                    : selectedCandidate.nodeName}
                </span>
              </div>
              <div className="tf-eval-retro-confirm__row">
                <span className="tf-eval-diff-meta__k">
                  {t("agentsFeature.workflowRun.runEvalRetroConfirmModeLabel")}
                </span>
                <span className="tf-eval-diff-meta__v">
                  {t(
                    selectedCandidate.mode === "new"
                      ? "agentsFeature.workflowRun.runEvalRetroConfirmModeNew"
                      : selectedCandidate.canResume
                        ? "agentsFeature.workflowRun.runEvalRetroConfirmModeResume"
                        : "agentsFeature.workflowRun.runEvalRetroConfirmModeFallback",
                  )}
                </span>
              </div>
              {willAutoFallback && cannotReasonText ? (
                <p className="tf-eval-retro__fallback-hint">
                  {t("agentsFeature.workflowRun.runEvalRetroFallbackHint", {
                    reason: cannotReasonText,
                  })}
                </p>
              ) : null}
              <p className="tf-eval-retro-confirm__constraint">
                {t(
                  "agentsFeature.workflowRun.runEvalRetroConfirmReadonlyConstraint",
                )}
              </p>
            </div>
          ) : null}
          {errorMessage ? (
            <p className="tf-directive-card__alert" role="alert">
              {errorMessage}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setConfirmOpen(false)}
            >
              {t("agentsFeature.workflowRun.runEvalDiffCancelButton")}
            </Button>
            <Button
              disabled={isLaunching}
              type="button"
              size="sm"
              variant="default"
              onClick={() => {
                if (selectedCandidate && onLaunchManualRetro) {
                  void handleConfirmLaunch(
                    selectedCandidate,
                    onLaunchManualRetro,
                  );
                }
              }}
            >
              {t(
                isLaunching
                  ? "agentsFeature.workflowRun.runEvalRetroLaunchingButton"
                  : "agentsFeature.workflowRun.runEvalRetroConfirmSubmit",
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
