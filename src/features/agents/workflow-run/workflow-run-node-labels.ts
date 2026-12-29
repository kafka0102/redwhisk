import type { WorkflowNodeType } from "../../../shared/commands/workflow-commands";
import type {
  WorkflowRunNodeRecord,
  WorkflowRunNodeStatus,
  WorkflowRunStatus,
} from "../../../shared/commands/workflow-run-commands";
import type { useI18n } from "../../../shared/i18n/i18n";
import { formatAgentTypeLabel } from "../agent-visuals";

type Translate = ReturnType<typeof useI18n>["t"];

export const WORKFLOW_NODE_TYPE_I18N_KEY: Record<WorkflowNodeType, string> = {
  interactive: "agentsFeature.workflowRun.nodeTypeInteractive",
  agent: "agentsFeature.workflowRun.nodeTypeAgent",
  script: "agentsFeature.workflowRun.nodeTypeScript",
  approval: "agentsFeature.workflowRun.nodeTypeApproval",
  sub_workflow: "agentsFeature.workflowRun.nodeTypeSubWorkflow",
  child_issues: "agentsFeature.workflowRun.nodeTypeChildIssues",
};

export const WORKFLOW_NODE_STATUS_I18N_KEY: Record<
  WorkflowRunNodeStatus,
  string
> = {
  pending: "agentsFeature.workflowRun.nodeStatusPending",
  running: "agentsFeature.workflowRun.nodeStatusRunning",
  waiting_approval: "agentsFeature.workflowRun.nodeStatusWaitingApproval",
  waiting_children: "agentsFeature.workflowRun.nodeStatusWaitingChildren",
  succeeded: "agentsFeature.workflowRun.nodeStatusSucceeded",
  skipped: "agentsFeature.workflowRun.nodeStatusSkipped",
  stale: "agentsFeature.workflowRun.nodeStatusStale",
  failed: "agentsFeature.workflowRun.nodeStatusFailed",
};

export const WORKFLOW_RUN_STATUS_I18N_KEY: Record<WorkflowRunStatus, string> = {
  running: "agentsFeature.workflowRun.runStatusRunning",
  waiting_approval: "agentsFeature.workflowRun.runStatusWaitingApproval",
  failed: "agentsFeature.workflowRun.runStatusFailed",
  completed: "agentsFeature.workflowRun.runStatusCompleted",
  cancelled: "agentsFeature.workflowRun.runStatusCancelled",
};

export const WORKFLOW_REASON_I18N_KEY: Record<string, string> = {
  disabled_in_template: "agentsFeature.workflowRun.skipReasonDisabled",
  skipped_at_launch: "agentsFeature.workflowRun.skipReasonLaunch",
  approval_gate: "agentsFeature.workflowRun.waitApprovalGate",
  require_confirm_after: "agentsFeature.workflowRun.waitRequireConfirm",
  agent_human: "agentsFeature.workflowRun.waitAgentHuman",
  rework_limit_exceeded: "agentsFeature.workflowRun.waitReworkLimit",
  invalid_reject_target: "agentsFeature.workflowRun.waitInvalidReject",
  agent_fail: "agentsFeature.workflowRun.waitAgentFail",
  gate_result_missing: "agentsFeature.workflowRun.waitGateMissing",
  agent_turn_failed: "agentsFeature.workflowRun.waitTurnFailed",
  agent_turn_canceled: "agentsFeature.workflowRun.waitTurnCanceled",
  agent_process_exited: "agentsFeature.workflowRun.waitProcessExited",
  script_nonzero_exit: "agentsFeature.workflowRun.waitScriptNonzero",
  script_timeout: "agentsFeature.workflowRun.waitScriptTimeout",
  script_error: "agentsFeature.workflowRun.waitScriptError",
  app_restarted: "agentsFeature.workflowRun.waitAppRestarted",
  directive_circuit_breaker:
    "agentsFeature.workflowRun.waitDirectiveCircuitBreaker",
  subworkflow_failed: "agentsFeature.workflowRun.waitSubworkflowFailed",
  subworkflow_cancelled: "agentsFeature.workflowRun.waitSubworkflowCancelled",
};

const WORKFLOW_SKIP_REASON_DISABLED_IN_TEMPLATE = "disabled_in_template";

export function isTemplateDisabledReason(
  skipReason: string | null | undefined,
): boolean {
  return skipReason === WORKFLOW_SKIP_REASON_DISABLED_IN_TEMPLATE;
}

export function isTemplateDisabledNode(
  node: Pick<WorkflowRunNodeRecord, "status" | "skipReason">,
): boolean {
  return node.status === "skipped" && isTemplateDisabledReason(node.skipReason);
}

export function getWorkflowStatusBadgeVariant(
  status: WorkflowRunNodeStatus | WorkflowRunStatus,
): "default" | "secondary" | "destructive" | "outline" {
  if (status === "failed") return "destructive";
  if (
    status === "running" ||
    status === "waiting_approval" ||
    status === "waiting_children"
  ) {
    return "default";
  }
  return status === "succeeded" || status === "completed"
    ? "secondary"
    : "outline";
}

export function buildWorkflowNodeMeta(
  node: WorkflowRunNodeRecord,
  profiles: ReadonlyMap<number, string>,
  locale: string,
  t: Translate,
): string[] {
  const profile =
    (node.teamMemberId != null ? profiles.get(node.teamMemberId) : undefined) ??
    (node.agentTypeSnapshot
      ? formatAgentTypeLabel(node.agentTypeSnapshot)
      : null);
  const formatTime = (ms: number | null) =>
    ms != null && Number.isFinite(ms) && ms > 0
      ? new Date(ms).toLocaleTimeString(locale === "zh" ? "zh-CN" : "en-US", {
          hour12: false,
        })
      : null;
  const startedLabel = formatTime(node.startedAt);
  const finishedLabel = formatTime(node.finishedAt);
  const hasRework = node.maxReworks > 0 || node.reworkCount > 0;
  return [
    node.memberNameSnapshot,
    profile,
    t("agentsFeature.workflowRun.attemptMeta", { attempt: node.attempt }),
    hasRework
      ? t("agentsFeature.workflowRun.reworkMeta", {
          count: node.reworkCount,
          max: node.maxReworks,
        })
      : null,
    startedLabel
      ? t("agentsFeature.workflowRun.startedAtMeta", { time: startedLabel })
      : null,
    finishedLabel
      ? t("agentsFeature.workflowRun.finishedAtMeta", { time: finishedLabel })
      : null,
  ].filter((item): item is string => Boolean(item));
}

export function resolveRerunAncestor(
  nodes: readonly WorkflowRunNodeRecord[],
  targetNode: WorkflowRunNodeRecord,
): WorkflowRunNodeRecord | null {
  if (targetNode.nodeType !== "approval") return targetNode;
  return (
    nodes
      .filter(
        (n) =>
          n.nodeOrder < targetNode.nodeOrder &&
          n.status !== "skipped" &&
          n.nodeType !== "approval",
      )
      .sort((a, b) => b.nodeOrder - a.nodeOrder)[0] ?? null
  );
}

export function buildRejectSelectItems(
  nodes: readonly WorkflowRunNodeRecord[],
  targetNode: WorkflowRunNodeRecord,
  reviewMode: boolean,
  t: Translate,
): Array<{ value: string; label: string }> {
  return [...nodes]
    .filter((n) =>
      reviewMode
        ? n.status !== "skipped"
        : n.nodeOrder <= targetNode.nodeOrder && n.status !== "skipped",
    )
    .sort((a, b) => a.nodeOrder - b.nodeOrder)
    .map((c) => ({
      value: c.nodeId,
      label: `#${c.nodeOrder + 1} ${c.name} (${t(WORKFLOW_NODE_TYPE_I18N_KEY[c.nodeType])})`,
    }));
}
