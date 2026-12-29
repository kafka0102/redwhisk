import { ScrollText, Terminal } from "lucide-react";
import type { CSSProperties, ReactElement, ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type {
  WorkflowRunDetail,
  WorkflowRunNodeRecord,
} from "../../../../shared/commands/workflow-run-commands";
import { useI18n } from "../../../../shared/i18n/i18n";
import type { IssueStatus } from "../../agent-session-commands";
import {
  WORKFLOW_RUN_STATUS_I18N_KEY,
  buildRejectSelectItems,
  getWorkflowStatusBadgeVariant,
} from "../workflow-run-node-labels";
import {
  SLOT_DOT_CLASS_BY_PHASE,
  type TeamCollabStickyTarget,
} from "./team-collab-steps-and-composer";
import type { TeamCollabMemberSlotItem } from "./team-collab-types";

type OpenMemberTabHandler = (
  sessionId: number,
  node: WorkflowRunNodeRecord,
) => void;

export interface TeamCollabHeaderProps {
  detail: WorkflowRunDetail;
  pendingNodeId?: string | null;
  issueStatus?: IssueStatus | null;
  onCompleteInteractiveNode?: (node: WorkflowRunNodeRecord) => void;
  onReturnToStage?: (node: WorkflowRunNodeRecord, reviewMode: boolean) => void;
}

function resolveHeaderReturnTarget(
  detail: WorkflowRunDetail,
  issueStatus: IssueStatus | null | undefined,
): { node: WorkflowRunNodeRecord; reviewMode: boolean } | null {
  const { status } = detail.run;
  if (status === "failed" || status === "waiting_approval") {
    const target = detail.nodes.find(
      (n) => n.status === "waiting_approval" || n.status === "failed",
    );
    return target ? { node: target, reviewMode: false } : null;
  }
  const isTerminalIssue =
    issueStatus === "completed" || issueStatus === "cancelled";
  if (status === "completed" && !isTerminalIssue) {
    const ordered = [...detail.nodes].sort((a, b) => a.nodeOrder - b.nodeOrder);
    for (let i = ordered.length - 1; i >= 0; i -= 1) {
      if (ordered[i].status !== "skipped") {
        return { node: ordered[i], reviewMode: true };
      }
    }
  }
  return null;
}

/** 小队协作顶栏：标题紧邻运行状态徽标，随后依次展示小队名、可选轮次与右侧操作按钮。 */
export function TeamCollabHeader({
  detail,
  pendingNodeId = null,
  issueStatus = null,
  onCompleteInteractiveNode,
  onReturnToStage,
}: TeamCollabHeaderProps): ReactElement {
  const { t } = useI18n();
  const { run, nodes } = detail;
  const interactiveNode = nodes.find(
    (n) => n.status === "running" && n.nodeType === "interactive",
  );
  const returnTarget = resolveHeaderReturnTarget(detail, issueStatus);
  const canShowReturnToStage =
    returnTarget !== null &&
    buildRejectSelectItems(nodes, returnTarget.node, returnTarget.reviewMode, t)
      .length > 0;
  const { workflowNameSnapshot, status, teamNameSnapshot, revision } = run;

  return (
    <div className="wf-overview__header wf-overview__header--bar">
      <div className="wf-overview__identity">
        <div className="wf-overview__title-group">
          <h2 className="wf-overview__title">{workflowNameSnapshot}</h2>
          <Badge variant={getWorkflowStatusBadgeVariant(status)}>
            {t(WORKFLOW_RUN_STATUS_I18N_KEY[status])}
          </Badge>
        </div>
        <span className="wf-overview__team">{teamNameSnapshot}</span>
        {revision > 1 ? (
          <Badge variant="outline">
            {t("agentsFeature.workflowRun.revisionBadge", { revision })}
          </Badge>
        ) : null}
      </div>
      <div className="wf-overview__actions flex items-center gap-1.5">
        {canShowReturnToStage && returnTarget ? (
          <Button
            disabled={pendingNodeId === returnTarget.node.nodeId}
            size="xs"
            type="button"
            variant="outline"
            onClick={() =>
              onReturnToStage?.(returnTarget.node, returnTarget.reviewMode)
            }
          >
            {t("agentsFeature.workflowRun.rejectToStageGate")}
          </Button>
        ) : null}
        {interactiveNode ? (
          <Button
            disabled={pendingNodeId === interactiveNode.nodeId}
            size="xs"
            type="button"
            variant="default"
            onClick={() => onCompleteInteractiveNode?.(interactiveNode)}
          >
            {t("agentsFeature.workflowRun.completeStage")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function OpenMemberTabButton({
  sessionId,
  node,
  label,
  onOpenMemberTab,
}: {
  sessionId: number;
  node: WorkflowRunNodeRecord;
  label: string;
  onOpenMemberTab?: OpenMemberTabHandler;
}): ReactElement {
  return (
    <button
      aria-label={label}
      className="tf-log-btn"
      title={label}
      type="button"
      onClick={() => onOpenMemberTab?.(sessionId, node)}
    >
      <ScrollText aria-hidden="true" size={14} strokeWidth={2} />
    </button>
  );
}

/** 顶栏下方固定吸顶「正在处理」单行状态条，无计时器数字。 */
export function TeamCollabStickyStatus({
  target,
  onOpenMemberTab,
}: {
  target: TeamCollabStickyTarget;
  onOpenMemberTab?: OpenMemberTabHandler;
}): ReactElement {
  const { t } = useI18n();
  const sep = (
    <span aria-hidden="true" className="tf-sticky-status__sep">
      ·
    </span>
  );

  return (
    <div aria-live="polite" className="tf-sticky-status" role="status">
      <div className="tf-sticky-status__left">
        <span className="tf-sticky-status__label">
          <span aria-hidden="true" className="tf-sticky-status__dot" />
          <Terminal aria-hidden="true" size={12} strokeWidth={2} />
          <span>{t("agentsFeature.workflowRun.liveTraceHead")}</span>
        </span>
        {sep}
        <span className="tf-sticky-status__member">{target.label}</span>
        {sep}
        <span className="tf-sticky-status__summary">{target.summary}</span>
      </div>
      {target.sessionId !== null ? (
        <OpenMemberTabButton
          label={t("agentsFeature.workflowRun.openMemberTab")}
          node={target.node}
          sessionId={target.sessionId}
          onOpenMemberTab={onOpenMemberTab}
        />
      ) : null}
    </div>
  );
}

export function TeamCollabMemberAvatar({
  slot,
}: {
  slot: TeamCollabMemberSlotItem;
}): ReactElement {
  return (
    <div
      className="tf-avatar"
      style={{ "--tf-avatar-bg": slot.avatarColor } as CSSProperties}
      title={slot.memberName}
    >
      <span>{slot.abbr}</span>
      <span
        aria-hidden="true"
        className={`tf-avatar__dot ${SLOT_DOT_CLASS_BY_PHASE[slot.phase]}`}
      />
    </div>
  );
}

/** 小队成员 Agent 卡片外框：头像状态点、成员名、阶段/门禁徽标、时间与 Tab 跳转按钮。 */
export function TeamCollabAgentCardShell({
  slot,
  timeText,
  className = "tf-row tf-row--agent",
  badge = null,
  slotData = false,
  onOpenMemberTab,
  children,
}: {
  slot: TeamCollabMemberSlotItem;
  timeText: string;
  className?: string;
  badge?: ReactElement | null;
  slotData?: boolean;
  onOpenMemberTab?: OpenMemberTabHandler;
  children: ReactNode;
}): ReactElement {
  const { t } = useI18n();
  const validSessionId =
    slot.sessionId != null && slot.sessionId > 0 ? slot.sessionId : null;

  return (
    <article
      className={className}
      {...(slotData
        ? {
            "data-node-id": slot.nodeId,
            "data-slot-id": slot.id,
            "data-slot-phase": slot.phase,
          }
        : undefined)}
    >
      <div className="tf-row__aside">
        <TeamCollabMemberAvatar slot={slot} />
      </div>

      <div className="tf-row__main">
        <div className="tf-head">
          <div className="tf-head__left">
            <strong className="tf-author">{slot.memberName}</strong>
            {slot.node.name !== slot.memberName ? (
              <Badge variant="outline">{slot.node.name}</Badge>
            ) : null}
            {timeText ? <span className="tf-time">{timeText}</span> : null}
            {badge}
          </div>
          {validSessionId !== null ? (
            <div className="tf-head__actions">
              <OpenMemberTabButton
                label={t("agentsFeature.workflowRun.openMemberTab")}
                node={slot.node}
                sessionId={validSessionId}
                onOpenMemberTab={onOpenMemberTab}
              />
            </div>
          ) : null}
        </div>
        {children}
      </div>
    </article>
  );
}
