import { AlertCircle, AlertTriangle, Check } from "lucide-react";
import type { ReactElement } from "react";

import type {
  WorkflowRunNodeRecord,
  WorkflowRunNodeStatus,
} from "../../../shared/commands/workflow-run-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import {
  WORKFLOW_NODE_STATUS_I18N_KEY,
  isTemplateDisabledNode,
} from "./workflow-run-node-labels";
import "./workflow-run.css";

export interface WorkflowRunStepperProps {
  nodes: readonly WorkflowRunNodeRecord[];
  activeNodeId?: string | null;
  onOpenMemberTab?: (sessionId: number, node: WorkflowRunNodeRecord) => void;
}

function renderStepDot(status: WorkflowRunNodeStatus): ReactElement {
  if (status === "succeeded") {
    return (
      <span aria-hidden="true" className="wf-step-dot wf-step-dot--succeeded">
        <Check size={9} strokeWidth={3} />
      </span>
    );
  }
  if (status === "failed") {
    return (
      <span aria-hidden="true" className="wf-step-dot wf-step-dot--failed">
        <AlertTriangle size={9} strokeWidth={2.5} />
      </span>
    );
  }
  if (status === "waiting_approval") {
    return (
      <span
        aria-hidden="true"
        className="wf-step-dot wf-step-dot--waiting_approval"
      >
        <AlertCircle size={9} strokeWidth={2.5} />
      </span>
    );
  }
  return (
    <span aria-hidden="true" className={`wf-step-dot wf-step-dot--${status}`} />
  );
}

function stepPillClass(status: WorkflowRunNodeStatus, active: boolean): string {
  const tone =
    status === "waiting_approval"
      ? " step-pill--wait"
      : status === "failed"
        ? " step-pill--failed"
        : status === "skipped" || status === "stale"
          ? " step-pill--skip"
          : "";
  return `step-pill${active ? " step-pill--active" : ""}${tone}`;
}

/**
 * 小队协作顶部横向步骤条：点击带 `sessionId` 节点打开成员 Tab，无会话节点禁用。
 */
export function WorkflowRunStepper({
  nodes,
  activeNodeId = null,
  onOpenMemberTab,
}: WorkflowRunStepperProps): ReactElement | null {
  const { t } = useI18n();
  const ordered = nodes
    .filter((node) => !isTemplateDisabledNode(node))
    .sort((a, b) => a.nodeOrder - b.nodeOrder);
  if (ordered.length === 0) {
    return null;
  }

  return (
    <div
      aria-label={t("agentsFeature.workflowRun.stepperLabel")}
      className="stepper-strip"
      role="region"
    >
      <div className="stepper-strip__nodes">
        {ordered.map((node, index) => {
          const isActive = activeNodeId != null && node.nodeId === activeNodeId;
          const sid = node.sessionId;
          const statusLabel = t(WORKFLOW_NODE_STATUS_I18N_KEY[node.status]);
          const title =
            sid != null
              ? t("agentsFeature.workflowRun.openMemberTab")
              : t("agentsFeature.workflowRun.nodeNoSessionHint", {
                  name: node.name,
                });
          return (
            <span
              key={node.nodeId}
              className="inline-flex shrink-0 items-center gap-1.5"
            >
              {index > 0 ? (
                <span aria-hidden="true" className="step-arrow">
                  →
                </span>
              ) : null}
              <button
                aria-current={isActive ? "step" : undefined}
                aria-label={`${node.name} (${statusLabel})`}
                className={stepPillClass(node.status, isActive)}
                data-node-id={node.nodeId}
                data-node-status={node.status}
                disabled={sid == null}
                title={title}
                type="button"
                onClick={
                  sid != null ? () => onOpenMemberTab?.(sid, node) : undefined
                }
              >
                {renderStepDot(node.status)}
                <span>{node.name}</span>
              </button>
            </span>
          );
        })}
      </div>
    </div>
  );
}
