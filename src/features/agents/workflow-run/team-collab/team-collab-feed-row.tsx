import { memo, useMemo, type ReactElement } from "react";

import type { WorkflowSnapshotMember } from "../../../../shared/commands/workflow-commands";
import type { WorkflowRunNodeRecord } from "../../../../shared/commands/workflow-run-commands";
import type { SessionFileLinks } from "../../message-stream/session-file-links";
import type { SubagentDisplayItem } from "../../message-stream/subagent-roster";
import { TeamCollabChildBarrierCard } from "./team-collab-child-barrier-card";
import { TeamCollabDirectiveCard } from "./team-collab-directive-card";
import { TeamCollabEngineRow } from "./team-collab-engine-row";
import { TeamCollabMemberCard } from "./team-collab-member-card";
import { TeamCollabPlanRevisionCard } from "./team-collab-plan-revision-card";
import type {
  TeamCollabConversationUserTurn,
  TeamCollabFeedItem,
  TeamCollabInitialPromptItem,
  TeamCollabLiveActivity,
  TeamCollabMemberSlotItem,
  TeamCollabUserSteerItem,
} from "./team-collab-types";
import { TeamCollabUserCard } from "./team-collab-user-card";
import type { SlotTimelineTraceState } from "./use-team-collab-fold-trace";

export interface TeamCollabFeedRowProps {
  item: TeamCollabFeedItem;
  projectId: number;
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
  onApproveGate?: (node: WorkflowRunNodeRecord) => void;
  onRetryNode?: (node: WorkflowRunNodeRecord) => void;
  onSkipFailedGate?: (node: WorkflowRunNodeRecord) => void;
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
  onLiveActivityChange: (
    nodeId: string,
    activity: TeamCollabLiveActivity,
  ) => void;
  onSessionSubagentsChange?: (
    sessionId: number,
    subagents: SubagentDisplayItem[],
  ) => void;
  onToggleFold: (slot: TeamCollabMemberSlotItem) => void;
}

function initialPromptToConversationTurn(
  item: TeamCollabInitialPromptItem,
): TeamCollabConversationUserTurn {
  return {
    role: "user",
    id: item.id,
    text: item.text,
    timestamp: item.timestamp > 0 ? item.timestamp : null,
    isInitialIssuePrompt: true,
    isRework: false,
    receiptStatus: "none",
  };
}

function userSteerToConversationTurn(
  item: TeamCollabUserSteerItem,
): TeamCollabConversationUserTurn {
  return {
    role: "user",
    id: item.id,
    text: item.message,
    timestamp: item.timestamp > 0 ? item.timestamp : null,
    isInitialIssuePrompt: false,
    isRework: false,
    receiptStatus:
      item.receiptStatus === "delivered" ? "none" : item.receiptStatus,
    errorMessage: item.errorMessage,
    attachments: item.attachments,
  };
}

/**
 * 渲染单条小队协作时间线条目（顶部任务提示词、成员节点、引擎交接、用户插话回退、Directive、计划修订或子屏障）。
 */
export const TeamCollabFeedRow = memo(function TeamCollabFeedRow({
  item,
  projectId,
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
  onApproveGate,
  onRetryNode,
  onSkipFailedGate,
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
  onLiveActivityChange,
  onSessionSubagentsChange,
  onToggleFold,
}: TeamCollabFeedRowProps): ReactElement {
  const handleOpenDirectiveSessionTab = useMemo(
    () =>
      onOpenMemberTab && directiveFallbackNode
        ? (sid: number) => onOpenMemberTab(sid, directiveFallbackNode)
        : undefined,
    [directiveFallbackNode, onOpenMemberTab],
  );

  if (item.kind === "initial_prompt") {
    return (
      <TeamCollabUserCard
        sessionFileLinks={sessionFileLinks}
        turn={initialPromptToConversationTurn(item)}
      />
    );
  }
  if (item.kind === "engine_handoff") {
    return <TeamCollabEngineRow item={item} />;
  }
  if (item.kind === "user_steer") {
    return (
      <TeamCollabUserCard
        sessionFileLinks={sessionFileLinks}
        turn={userSteerToConversationTurn(item)}
      />
    );
  }
  if (item.kind === "directive") {
    return (
      <TeamCollabDirectiveCard
        item={item}
        projectId={projectId}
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
      isActiveMember={isActiveMember}
      isExpanded={isExpanded}
      isJustSettled={isJustSettled}
      pendingNodeId={pendingNodeId}
      projectId={projectId}
      sessionFileLinks={sessionFileLinks}
      slot={item}
      traceState={traceState}
      onApproveGate={onApproveGate}
      onRetryNode={onRetryNode}
      onSkipFailedGate={onSkipFailedGate}
      onLiveActivityChange={onLiveActivityChange}
      onOpenChangesDrawer={onOpenChangesDrawer}
      onOpenDiffPath={onOpenDiffPath}
      onOpenFilePath={onOpenFilePath}
      onOpenMemberTab={onOpenMemberTab}
      onRejectToUpstream={onRejectToUpstream}
      onRerunNode={onRerunNode}
      onRetryFoldTrace={onRetryFoldTrace}
      onSessionSubagentsChange={onSessionSubagentsChange}
      onToggleFold={onToggleFold}
    />
  );
});
