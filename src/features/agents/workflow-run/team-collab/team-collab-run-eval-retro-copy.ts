import type {
  RetroDimensionKey,
  RunEvalRetroAdvice,
  RunManualRetroCandidate,
} from "../../../../shared/commands/workflow-eval-commands";

type TranslateFn = (
  key: string,
  params?: Record<string, string | number>,
) => string;

export const RETRO_DIM_LABEL_KEY: Record<RetroDimensionKey, string> = {
  navigation: "agentsFeature.workflowRun.retroDimNavigation",
  automation_checks: "agentsFeature.workflowRun.retroDimAutomationChecks",
  conventions: "agentsFeature.workflowRun.retroDimConventions",
  agents_md: "agentsFeature.workflowRun.retroDimAgentsMd",
  tool_economy: "agentsFeature.workflowRun.retroDimToolEconomy",
  gate_config: "agentsFeature.workflowRun.retroDimGateConfig",
  error_recovery: "agentsFeature.workflowRun.retroDimErrorRecovery",
};

const RETRO_REASON_KEY: Record<string, string> = {
  circuit_breaker_tripped:
    "agentsFeature.workflowRun.runEvalRetroReasonCircuitBreaker",
  node_failed: "agentsFeature.workflowRun.runEvalRetroReasonNodeFailed",
  rework_triggered: "agentsFeature.workflowRun.runEvalRetroReasonRework",
  clean_run: "agentsFeature.workflowRun.runEvalRetroReasonClean",
};

const CANNOT_RESUME_REASON_KEY: Record<string, string> = {
  missing_session: "agentsFeature.workflowRun.runEvalRetroCannotMissingSession",
  missing_provider_session_id:
    "agentsFeature.workflowRun.runEvalRetroCannotMissingProvider",
  non_json_display_mode: "agentsFeature.workflowRun.runEvalRetroCannotNonJson",
  workspace_missing:
    "agentsFeature.workflowRun.runEvalRetroCannotWorkspaceMissing",
  issue_not_resumable:
    "agentsFeature.workflowRun.runEvalRetroCannotIssueNotResumable",
};

const FALLBACK_REASON_KEY: Record<string, string> = {
  ...CANNOT_RESUME_REASON_KEY,
  force_new_session: "agentsFeature.workflowRun.runEvalRetroFallbackForceNew",
  resume_failed: "agentsFeature.workflowRun.runEvalRetroFallbackResumeFailed",
};

export function getRetroAdviceReason(
  advice: RunEvalRetroAdvice,
  t: TranslateFn,
): string {
  if (advice.reasonCode === "high_friction_detected") {
    return t("agentsFeature.workflowRun.runEvalRetroReasonHighFriction", {
      count: advice.highFrictionSessionCount,
    });
  }
  const key = RETRO_REASON_KEY[advice.reasonCode];
  return key ? t(key) : advice.reason;
}

export function getCannotResumeReason(
  reason: string | null,
  t: TranslateFn,
): string {
  if (!reason) return "";
  const key = CANNOT_RESUME_REASON_KEY[reason];
  return key ? t(key) : reason;
}

export function getFallbackReasonLabel(
  reason: string | null,
  t: TranslateFn,
): string {
  if (!reason) return "";
  const key = FALLBACK_REASON_KEY[reason];
  return key ? t(key) : reason;
}

export function formatRetroCandidateLabel(
  cand: RunManualRetroCandidate,
  t: TranslateFn,
): string {
  const actor = cand.memberName
    ? `${cand.memberName} · ${cand.nodeName}`
    : cand.nodeName;
  const modeTag = t(
    cand.mode === "resume"
      ? "agentsFeature.workflowRun.runEvalRetroModeResumeTag"
      : "agentsFeature.workflowRun.runEvalRetroModeNewTag",
  );
  const attemptPart =
    cand.attempt !== null
      ? ` · ${t("agentsFeature.workflowRun.runEvalRetroAttemptTag", { attempt: cand.attempt })}`
      : "";
  return `${actor} (${modeTag})${attemptPart}`;
}
