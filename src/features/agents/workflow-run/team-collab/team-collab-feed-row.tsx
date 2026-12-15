import type { ReactElement } from "react";

import type {
  WorkflowRunDetail,
  WorkflowRunNodeRecord,
} from "../../../../shared/commands/workflow-run-commands";
import type { SessionFileLinks } from "../../message-stream/session-file-links";
import { formatSubagentElapsed } from "../../message-stream/subagent-roster";
import { TeamCollabChildBarrierCard } from "./team-collab-child-barrier-card";
import { TeamCollabDirectiveCard } from "./team-collab-directive-card";
import { TeamCollabEngineRow } from "./team-collab-engine-row";
import { TeamCollabMemberCard } from "./team-collab-member-card";
import { TeamCollabPlanRevisionCard } from "./team-collab-plan-revision-card";
import { TeamCollabSteerRow } from "./team-collab-steer-row";
import type {
  TeamCollabFeedItem,
  TeamCollabMemberSlotItem,
} from "./team-collab-types";
import type { SlotTimelineTraceState } from "./use-team-collab-fold-trace";

export interface TeamCollabFeedRowProps {
  item: TeamCollabFeedItem;
  detail: WorkflowRunDetail;
  nowMs: number;
  activeMemberSessionId: number | null;
  pendingNodeId: string | null;
  expandedSlotIds: ReadonlySet<string>;
  justSettledSlotId: string | null;
  traceBySlotId: Readonly<Record<string, SlotTimelineTraceState>>;
  fileLinksBySessionId: ReadonlyMap<number, SessionFileLinks>;
  submittingRevisionId: number | null;
  revisionErrorById: Readonly<Record<number, string>>;
  onOpenMemberTab?: (sessionId: number, node: WorkflowRunNodeRecord) => void;
  onCompleteInteractiveNode?: (node: WorkflowRunNodeRecord) => void;
  onApproveGate?: (node: WorkflowRunNodeRecord) => void;
  onRerunNode?: (node: WorkflowRunNodeRecord) => void;
  onRejectToUpstream?: (node: WorkflowRunNodeRecord) => void;
  onOpenFilePath?: (filePath: string, sourceSessionId?: number | null) => void;
  onOpenDiffPath?: (filePath: string, sourceSessionId?: number | null) => void;
  onOpenChangesDrawer?: () => void;
  onOpenChildRun?: (childRunId: number) => void;
  onOpenChildIssue?: (issueId: number) => void;
  onApproveRevision: (revisionId: number) => void;
  onRejectRevision: (revisionId: number) => void;
  onRetryFoldTrace: (slot: TeamCollabMemberSlotItem) => void;
  onRunningTurnChange: (nodeId: string, isRunning: boolean) => void;
  onToggleFold: (slot: TeamCollabMemberSlotItem) => void;
}

/**
 * 渲染单条小队协作时间线条目（成员节点、引擎交接、用户插话、Directive、计划修订或子屏障）。
 */
export function TeamCollabFeedRow({
  item,
  detail,
  nowMs,
  activeMemberSessionId,
  pendingNodeId,
  expandedSlotIds,
  justSettledSlotId,
  traceBySlotId,
  fileLinksBySessionId,
  submittingRevisionId,
  revisionErrorById,
  onOpenMemberTab,
  onCompleteInteractiveNode,
  onApproveGate,
  onRerunNode,
  onRejectToUpstream,
  onOpenFilePath,
  onOpenDiffPath,
  onOpenChangesDrawer,
  onOpenChildRun,
  onOpenChildIssue,
  onApproveRevision,
  onRejectRevision,
  onRetryFoldTrace,
  onRunningTurnChange,
  onToggleFold,
}: TeamCollabFeedRowProps): ReactElement {
  if (item.kind === "engine_handoff") {
    return <TeamCollabEngineRow item={item} />;
  }
  if (item.kind === "user_steer") {
    return <TeamCollabSteerRow item={item} />;
  }
  if (item.kind === "directive") {
    return (
      <TeamCollabDirectiveCard
        item={item}
        onOpenSessionTab={
          onOpenMemberTab && detail.nodes[0]
            ? (sid) => onOpenMemberTab(sid, detail.nodes[0])
            : undefined
        }
      />
    );
  }
  if (item.kind === "plan_revision") {
    return (
      <TeamCollabPlanRevisionCard
        revision={item.revision}
        nodes={detail.nodes}
        members={detail.run.snapshot.execution.members}
        isSubmitting={submittingRevisionId === item.revision.id}
        errorMessage={revisionErrorById[item.revision.id] ?? null}
        onApprove={onApproveRevision}
        onReject={onRejectRevision}
      />
    );
  }
  if (item.kind === "child_barrier") {
    return (
      <TeamCollabChildBarrierCard
        item={item}
        onOpenChildRun={onOpenChildRun}
        onOpenChildIssue={onOpenChildIssue}
      />
    );
  }

  const elapsed = formatSubagentElapsed(item.startedAt, item.finishedAt, nowMs);
  const sid = item.sessionId;
  return (
    <TeamCollabMemberCard
      elapsed={elapsed}
      isActiveMember={
        activeMemberSessionId != null && sid === activeMemberSessionId
      }
      isExpanded={expandedSlotIds.has(item.id)}
      isJustSettled={justSettledSlotId === item.id}
      pendingNodeId={pendingNodeId}
      projectId={detail.run.projectId}
      sessionFileLinks={sid != null ? fileLinksBySessionId.get(sid) : undefined}
      slot={item}
      traceState={traceBySlotId[item.id]}
      onApproveGate={onApproveGate}
      onCompleteInteractiveNode={onCompleteInteractiveNode}
      onOpenChangesDrawer={onOpenChangesDrawer}
      onOpenDiffPath={onOpenDiffPath}
      onOpenFilePath={onOpenFilePath}
      onOpenMemberTab={onOpenMemberTab}
      onRejectToUpstream={onRejectToUpstream}
      onRerunNode={onRerunNode}
      onRetryFoldTrace={onRetryFoldTrace}
      onRunningTurnChange={onRunningTurnChange}
      onToggleFold={onToggleFold}
    />
  );
}
