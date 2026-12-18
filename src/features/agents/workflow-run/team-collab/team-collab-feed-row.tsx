import { memo, useMemo, type ReactElement } from "react";

import type { WorkflowSnapshotMember } from "../../../../shared/commands/workflow-commands";
import type { WorkflowRunNodeRecord } from "../../../../shared/commands/workflow-run-commands";
import type { SessionFileLinks } from "../../message-stream/session-file-links";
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
  projectId: number;
  isActive?: boolean;
  isActiveMember: boolean;
  pendingNodeId: string | null;
  isExpanded: boolean;
  isJustSettled: boolean;
  traceState?: SlotTimelineTraceState;
  sessionFileLinks?: SessionFileLinks;
  isSubmittingRevision: boolean;
  revisionErrorMessage: string | null;
  directiveFallbackNode?: WorkflowRunNodeRecord;
  revisionNodes?: readonly WorkflowRunNodeRecord[];
  revisionMembers?: readonly WorkflowSnapshotMember[];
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
export const TeamCollabFeedRow = memo(function TeamCollabFeedRow({
  item,
  projectId,
  isActive = true,
  isActiveMember,
  pendingNodeId,
  isExpanded,
  isJustSettled,
  traceState,
  sessionFileLinks,
  isSubmittingRevision,
  revisionErrorMessage,
  directiveFallbackNode,
  revisionNodes,
  revisionMembers,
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
  const handleOpenDirectiveSessionTab = useMemo(
    () =>
      onOpenMemberTab && directiveFallbackNode
        ? (sid: number) => onOpenMemberTab(sid, directiveFallbackNode)
        : undefined,
    [directiveFallbackNode, onOpenMemberTab],
  );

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
        onOpenSessionTab={handleOpenDirectiveSessionTab}
      />
    );
  }
  if (item.kind === "plan_revision") {
    return (
      <TeamCollabPlanRevisionCard
        revision={item.revision}
        nodes={revisionNodes}
        members={revisionMembers}
        isSubmitting={isSubmittingRevision}
        errorMessage={revisionErrorMessage}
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

  return (
    <TeamCollabMemberCard
      isActive={isActive}
      isActiveMember={isActiveMember}
      isExpanded={isExpanded}
      isJustSettled={isJustSettled}
      pendingNodeId={pendingNodeId}
      projectId={projectId}
      sessionFileLinks={sessionFileLinks}
      slot={item}
      traceState={traceState}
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
});
