import { Clock, ExternalLink } from "lucide-react";
import { useEffect, useState, type ReactElement } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type {
  WorkflowRunDetail,
  WorkflowRunNodeRecord,
} from "../../../shared/commands/workflow-run-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import { formatSubagentElapsed } from "../message-stream/subagent-roster";
import {
  WORKFLOW_NODE_STATUS_I18N_KEY,
  WORKFLOW_NODE_TYPE_I18N_KEY,
  WORKFLOW_REASON_I18N_KEY,
  WORKFLOW_RUN_STATUS_I18N_KEY,
  buildWorkflowNodeMeta,
  getWorkflowStatusBadgeVariant,
} from "./workflow-run-node-labels";
import { WorkflowRunStepper } from "./workflow-run-stepper";
import "./workflow-run.css";

export interface TeamCollabOverviewPanelProps {
  detail: WorkflowRunDetail;
  activeMemberSessionId?: number | null;
  pendingNodeId?: string | null;
  onOpenMemberTab?: (sessionId: number, node: WorkflowRunNodeRecord) => void;
  onCompleteInteractiveNode?: (node: WorkflowRunNodeRecord) => void;
  onApproveGate?: (node: WorkflowRunNodeRecord) => void;
  onRerunNode?: (node: WorkflowRunNodeRecord) => void;
  onRejectToUpstream?: (node: WorkflowRunNodeRecord) => void;
  onOpenFilePath?: (filePath: string, sourceSessionId?: number | null) => void;
  onOpenDiffPath?: (filePath: string, sourceSessionId?: number | null) => void;
  onOpenChangesDrawer?: () => void;
}

/**
 * 「小队协作」默认主 Tab MVP：步骤条 + 有序节点卡 + 阶段完成 / 门禁三动作条。
 */
export function TeamCollabOverviewPanel(
  props: TeamCollabOverviewPanelProps,
): ReactElement {
  const {
    detail,
    activeMemberSessionId = null,
    pendingNodeId = null,
    onOpenMemberTab,
  } = props;
  const { locale, t } = useI18n();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const hasRunning = detail.nodes.some(
    (n) => n.status === "running" && n.startedAt != null,
  );

  useEffect(() => {
    if (!hasRunning) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => window.clearInterval(id);
  }, [hasRunning]);

  const ordered = [...detail.nodes].sort((a, b) => a.nodeOrder - b.nodeOrder);
  const profiles = new Map(
    detail.run.snapshot.execution.members.flatMap((m) =>
      m.agentProfile ? [[m.member.id, m.agentProfile.name]] : [],
    ),
  );

  return (
    <div className="wf-overview">
      <WorkflowRunStepper
        activeNodeId={detail.run.activeNodeId}
        nodes={ordered}
        onOpenMemberTab={onOpenMemberTab}
      />
      <div className="wf-overview__body">
        <div className="wf-overview__header">
          <div className="wf-overview__identity">
            <h2 className="wf-overview__title">
              {detail.run.workflowNameSnapshot}
            </h2>
            <span className="wf-overview__team">
              {detail.run.teamNameSnapshot}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            {detail.run.revision > 1 && (
              <Badge variant="outline">
                {t("agentsFeature.workflowRun.revisionBadge", {
                  revision: detail.run.revision,
                })}
              </Badge>
            )}
            <Badge variant={getWorkflowStatusBadgeVariant(detail.run.status)}>
              {t(WORKFLOW_RUN_STATUS_I18N_KEY[detail.run.status])}
            </Badge>
          </div>
        </div>
        <div className="wf-node-list">
          {ordered.map((node) => {
            const sid = node.sessionId;
            const active =
              detail.run.activeNodeId === node.nodeId ||
              (activeMemberSessionId != null && sid === activeMemberSessionId);
            const canDecide =
              node.status === "waiting_approval" || node.status === "failed";
            const waitText = node.waitingReason
              ? t(
                  WORKFLOW_REASON_I18N_KEY[node.waitingReason] ??
                    node.waitingReason,
                )
              : null;
            const reasonLine = canDecide
              ? [waitText, node.gateReason].filter(Boolean).join(" · ")
              : "";
            const skipText =
              node.status === "skipped" && node.skipReason
                ? t(
                    WORKFLOW_REASON_I18N_KEY[node.skipReason] ??
                      node.skipReason,
                  )
                : null;
            const elapsed = formatSubagentElapsed(
              node.startedAt,
              node.finishedAt,
              nowMs,
            );
            const statusMod =
              node.status === "failed"
                ? " wf-node-card--failed"
                : node.status === "skipped"
                  ? " wf-node-card--skipped"
                  : "";
            const actions =
              node.nodeType === "interactive" && node.status === "running"
                ? ([
                    [
                      "default",
                      "agentsFeature.workflowRun.completeStage",
                      props.onCompleteInteractiveNode,
                    ],
                  ] as const)
                : canDecide
                  ? ([
                      [
                        "default",
                        "agentsFeature.workflowRun.approveGate",
                        props.onApproveGate,
                      ],
                      [
                        "secondary",
                        "agentsFeature.workflowRun.rerunGate",
                        props.onRerunNode,
                      ],
                      [
                        "outline",
                        "agentsFeature.workflowRun.rejectUpstreamGate",
                        props.onRejectToUpstream,
                      ],
                    ] as const)
                  : [];
            return (
              <article
                key={node.nodeId}
                className={`wf-node-card${active ? " wf-node-card--active" : ""}${statusMod}`}
                data-node-id={node.nodeId}
                data-node-status={node.status}
              >
                <div className="wf-node-card__head">
                  <div className="wf-node-card__title-group">
                    <span className="wf-node-card__order">
                      #{node.nodeOrder + 1}
                    </span>
                    <h3 className="wf-node-card__name">{node.name}</h3>
                    <Badge variant="outline">
                      {t(WORKFLOW_NODE_TYPE_I18N_KEY[node.nodeType])}
                    </Badge>
                    <Badge variant={getWorkflowStatusBadgeVariant(node.status)}>
                      {t(WORKFLOW_NODE_STATUS_I18N_KEY[node.status])}
                    </Badge>
                  </div>
                  {sid != null && (
                    <Button
                      size="sm"
                      type="button"
                      variant="ghost"
                      onClick={() => onOpenMemberTab?.(sid, node)}
                    >
                      <ExternalLink aria-hidden="true" size={13} />
                      {t("agentsFeature.workflowRun.openMemberTab")}
                    </Button>
                  )}
                </div>
                <div className="wf-node-card__meta">
                  {buildWorkflowNodeMeta(node, profiles, locale, t).map(
                    (text, idx) => (
                      <span
                        key={`${idx}:${text}`}
                        className="wf-node-card__mono"
                      >
                        {text}
                      </span>
                    ),
                  )}
                  {elapsed && (
                    <span className="wf-node-card__mono inline-flex items-center gap-1">
                      <Clock aria-hidden="true" size={11} strokeWidth={1.8} />
                      {elapsed}
                    </span>
                  )}
                </div>
                {[skipText, node.summary].filter(Boolean).map((text, idx) => (
                  <p key={idx} className="wf-node-card__summary">
                    {text}
                  </p>
                ))}
                {reasonLine && (
                  <p
                    className={
                      node.status === "failed"
                        ? "wf-node-card__alert"
                        : "wf-node-card__waiting"
                    }
                    role="status"
                  >
                    {reasonLine}
                  </p>
                )}
                {actions.length > 0 && (
                  <div className="wf-node-card__actions">
                    {actions.map(([variant, key, fn]) => (
                      <Button
                        key={key}
                        disabled={pendingNodeId === node.nodeId}
                        size="sm"
                        type="button"
                        variant={variant}
                        onClick={() => fn?.(node)}
                      >
                        {t(key)}
                      </Button>
                    ))}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      </div>
    </div>
  );
}
