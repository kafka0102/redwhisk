import { GitBranchPlus } from "lucide-react";
import type { ReactElement } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { WorkflowSnapshotMember } from "../../../../shared/commands/workflow-commands";
import type {
  PlanRevisionOperation,
  PlanRevisionStatus,
  WorkflowPlanRevisionRecord,
} from "../../../../shared/commands/workflow-directive-commands";
import type { WorkflowRunNodeRecord } from "../../../../shared/commands/workflow-run-commands";
import { useI18n } from "../../../../shared/i18n/i18n";
import { WORKFLOW_NODE_TYPE_I18N_KEY } from "../workflow-run-node-labels";

export interface TeamCollabPlanRevisionCardProps {
  revision: WorkflowPlanRevisionRecord;
  nodes?: readonly WorkflowRunNodeRecord[];
  members?: readonly WorkflowSnapshotMember[];
  isSubmitting?: boolean;
  errorMessage?: string | null;
  onApprove?: (revisionId: number) => void;
  onReject?: (revisionId: number) => void;
}

const STATUS_I18N_KEY: Record<PlanRevisionStatus, string> = {
  pending_approval: "agentsFeature.workflowRun.planRevisionStatusPending",
  applied: "agentsFeature.workflowRun.planRevisionStatusApplied",
  rejected: "agentsFeature.workflowRun.planRevisionStatusRejected",
};

function getStatusBadgeVariant(
  status: PlanRevisionStatus,
): "default" | "secondary" | "destructive" {
  if (status === "pending_approval") return "default";
  if (status === "applied") return "secondary";
  return "destructive";
}

function formatOperationLabel(
  op: PlanRevisionOperation,
  nodeNameById: ReadonlyMap<string, string>,
  memberNameById: ReadonlyMap<number, string>,
  t: ReturnType<typeof useI18n>["t"],
): string {
  switch (op.kind) {
    case "insert_node": {
      const typeLabel = t(WORKFLOW_NODE_TYPE_I18N_KEY[op.node.nodeType]);
      return t("agentsFeature.workflowRun.planRevisionOpInsert", {
        name: op.node.name,
        type: typeLabel,
      });
    }
    case "skip_node": {
      const target = nodeNameById.get(op.nodeId) ?? op.nodeId;
      const base = t("agentsFeature.workflowRun.planRevisionOpSkip", {
        target,
      });
      return op.skipReason ? `${base} (${op.skipReason})` : base;
    }
    case "rebind_member": {
      const target = nodeNameById.get(op.nodeId) ?? op.nodeId;
      const member =
        memberNameById.get(op.teamMemberId) ?? `#${op.teamMemberId}`;
      return t("agentsFeature.workflowRun.planRevisionOpRebind", {
        target,
        member,
      });
    }
    case "reorder_pending": {
      const labels = op.nodeIds.map((id) => nodeNameById.get(id) ?? id);
      return t("agentsFeature.workflowRun.planRevisionOpReorder", {
        nodes: labels.join(" → "),
      });
    }
  }
}

/**
 * 展示未执行节点修订提案详情与「确认应用 / 拒绝修订」人工裁决卡片。
 */
export function TeamCollabPlanRevisionCard({
  revision,
  nodes = [],
  members = [],
  isSubmitting = false,
  errorMessage = null,
  onApprove,
  onReject,
}: TeamCollabPlanRevisionCardProps): ReactElement {
  const { t } = useI18n();
  const nodeNameById = new Map(nodes.map((n) => [n.nodeId, n.name]));
  const memberNameById = new Map(
    members.map((m) => [m.member.id, m.member.name]),
  );

  const isPending = revision.status === "pending_approval";

  return (
    <article
      className="tf-revision-card"
      data-revision-id={revision.id}
      data-revision-status={revision.status}
    >
      <div className="tf-directive-card__head">
        <div className="tf-head__left">
          <GitBranchPlus
            aria-hidden="true"
            className="size-3.5 text-muted-foreground"
          />
          <strong className="tf-author">
            {t("agentsFeature.workflowRun.planRevisionTitle")}
          </strong>
          <Badge variant={getStatusBadgeVariant(revision.status)}>
            {t(STATUS_I18N_KEY[revision.status])}
          </Badge>
          <span className="tf-time">
            {t("agentsFeature.workflowRun.planRevisionProposedBy", {
              name: revision.proposedByName,
              base: revision.baseRevision,
            })}
          </span>
          {revision.appliedRevision != null ? (
            <Badge variant="outline">
              {t("agentsFeature.workflowRun.planRevisionAppliedRev", {
                applied: revision.appliedRevision,
              })}
            </Badge>
          ) : null}
        </div>
      </div>

      {revision.reason ? (
        <p className="tf-revision-card__reason">{revision.reason}</p>
      ) : null}

      <ul className="tf-revision-card__ops">
        {revision.operations.map((op, idx) => (
          <li key={`${revision.id}-op-${idx}`}>
            {formatOperationLabel(op, nodeNameById, memberNameById, t)}
          </li>
        ))}
      </ul>

      {!isPending && revision.decisionReason ? (
        <p className="tf-revision-card__decision">{revision.decisionReason}</p>
      ) : null}

      {errorMessage ? (
        <p className="tf-directive-card__alert" role="alert">
          {errorMessage}
        </p>
      ) : null}

      {isPending ? (
        <div className="tf-revision-card__actions">
          <Button
            type="button"
            size="xs"
            disabled={isSubmitting}
            onClick={() => onApprove?.(revision.id)}
          >
            {t("agentsFeature.workflowRun.planRevisionApprove")}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={isSubmitting}
            onClick={() => onReject?.(revision.id)}
          >
            {t("agentsFeature.workflowRun.planRevisionReject")}
          </Button>
        </div>
      ) : null}
    </article>
  );
}
