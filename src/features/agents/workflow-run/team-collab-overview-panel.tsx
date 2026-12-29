import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactElement,
} from "react";

import type { DispatchWorkflowDirectiveResponse } from "../../../shared/commands/workflow-directive-commands";
import type {
  WorkflowRunDetail,
  WorkflowRunNodeRecord,
} from "../../../shared/commands/workflow-run-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import type { AgentSessionListItem } from "../agent-session-commands";
import type { SessionFileLinks } from "../message-stream/session-file-links";
import type { SubagentDisplayItem } from "../message-stream/subagent-roster";
import { RetroReportDialog } from "./retro-report-dialog";
import { assembleTeamCollabFeed } from "./team-collab/team-collab-assembler";
import { TeamCollabComposer } from "./team-collab/team-collab-composer";
import { splitFeedAtRunCompletion } from "./team-collab/team-collab-feed-reconcile";
import { TeamCollabFeedRow } from "./team-collab/team-collab-feed-row";
import {
  TeamCollabHeader,
  TeamCollabStickyStatus,
} from "./team-collab/team-collab-header";
import { liveActivityReducer } from "./team-collab/team-collab-live-activity";
import { TeamCollabRunEvalCard } from "./team-collab/team-collab-run-eval-card";
import {
  resolveTeamCollabComposerState,
  resolveTeamCollabStickyTarget,
} from "./team-collab/team-collab-steps-and-composer";
import type {
  TeamCollabFeedItem,
  TeamCollabLiveActivity,
  TeamCollabMemberSlotItem,
} from "./team-collab/team-collab-types";
import { useTeamCollabDirectives } from "./team-collab/use-team-collab-directives";
import { useTeamCollabEvents } from "./team-collab/use-team-collab-events";
import { useTeamCollabFoldTrace } from "./team-collab/use-team-collab-fold-trace";
import { useTeamCollabReturnScroll } from "./team-collab/use-team-collab-return-scroll";
import {
  isTerminalWorkflowRunStatus,
  useWorkflowRunEval,
} from "./team-collab/use-workflow-run-eval";
import { WorkflowRunStepper } from "./workflow-run-stepper";
import "./workflow-run.css";

export interface TeamCollabOverviewPanelProps {
  detail: WorkflowRunDetail;
  sessions?: readonly AgentSessionListItem[];
  activeMemberSessionId?: number | null;
  pendingNodeId?: string | null;
  isActive?: boolean;
  isWaitingConfirmation?: boolean;
  onOpenMemberTab?: (sessionId: number, node: WorkflowRunNodeRecord) => void;
  onCompleteInteractiveNode?: (node: WorkflowRunNodeRecord) => void;
  onApproveGate?: (node: WorkflowRunNodeRecord) => void;
  onRetryNode?: (node: WorkflowRunNodeRecord) => void;
  onSkipFailedGate?: (node: WorkflowRunNodeRecord) => void;
  onRerunNode?: (node: WorkflowRunNodeRecord) => void;
  onRejectToUpstream?: (node: WorkflowRunNodeRecord) => void;
  onReturnToStage?: (node: WorkflowRunNodeRecord, reviewMode: boolean) => void;
  onOpenFilePath?: (filePath: string, sourceSessionId?: number | null) => void;
  onOpenDiffPath?: (filePath: string, sourceSessionId?: number | null) => void;
  onOpenChangesDrawer?: () => void;
  onRefreshRun?: () => void;
  onOpenChildRun?: (childRunId: number) => void;
  onOpenChildIssue?: (issueId: number) => void;
  onOpenRetroDeepDiveSession?: (sessionId: number) => void;
  onNoticeError?: (message: string) => void;
  onSessionSubagentsChange?: (
    sessionId: number,
    subagents: SubagentDisplayItem[],
  ) => void;
}

const EMPTY_SESSIONS: readonly AgentSessionListItem[] = [];

/**
 * 「小队协作」默认主 Tab：顶部步骤条、顶栏、吸顶实时状态条、顺序对话流与底部统一 Composer。
 */
export function TeamCollabOverviewPanel(
  props: TeamCollabOverviewPanelProps,
): ReactElement {
  const {
    detail,
    sessions = EMPTY_SESSIONS,
    activeMemberSessionId = null,
    pendingNodeId = null,
    isActive = true,
    isWaitingConfirmation = false,
    onOpenMemberTab,
    onCompleteInteractiveNode,
    onApproveGate,
    onRetryNode,
    onSkipFailedGate,
    onRerunNode,
    onRejectToUpstream,
    onReturnToStage,
    onOpenFilePath,
    onOpenDiffPath,
    onOpenChangesDrawer,
    onRefreshRun,
    onOpenChildRun,
    onOpenChildIssue,
    onOpenRetroDeepDiveSession,
    onNoticeError,
    onSessionSubagentsChange,
  } = props;
  const { t } = useI18n();
  const [retroOpen, setRetroOpen] = useState(false);
  const [liveActivityByNodeId, dispatchLiveActivity] = useReducer(
    liveActivityReducer,
    {},
  );
  useEffect(() => {
    dispatchLiveActivity({ type: "prune", runId: detail.run.id });
  }, [detail.run.id]);

  const {
    planRevisions,
    childIssues,
    submittingRevisionId,
    revisionErrorById,
    approvePlanRevision,
    rejectPlanRevision,
    handleProgressEvent,
  } = useTeamCollabDirectives({
    projectId: detail.run.projectId,
    runId: detail.run.id,
    issueId: detail.run.issueId,
    onRefreshRun,
  });

  const {
    events,
    pendingSteers,
    isLoading,
    isInitialized: eventsInitialized,
    errorMessage: eventsError,
    addPendingSteer,
    markPendingSteerFailed,
    mergeConfirmedEvent,
  } = useTeamCollabEvents({
    projectId: detail.run.projectId,
    runId: detail.run.id,
    onProgressEvent: handleProgressEvent,
  });

  const feed = useMemo(
    () =>
      assembleTeamCollabFeed({
        detail,
        events,
        sessions,
        pendingSteers,
        planRevisions,
        childIssues,
      }),
    [childIssues, detail, events, pendingSteers, planRevisions, sessions],
  );
  const { preEvalFeed, postEvalFeed } = useMemo(
    () => splitFeedAtRunCompletion(feed, events, detail),
    [detail, events, feed],
  );
  const slots = useMemo(
    () =>
      feed.filter(
        (item): item is TeamCollabMemberSlotItem => item.kind === "member_slot",
      ),
    [feed],
  );

  const {
    expandedSlotIds,
    justSettledSlotId,
    traceBySlotId,
    toggleSlot,
    retrySlot,
  } = useTeamCollabFoldTrace({
    projectId: detail.run.projectId,
    runId: detail.run.id,
    slots,
  });
  const handleLiveActivityChange = useCallback(
    (nodeId: string, activity: TeamCollabLiveActivity) => {
      dispatchLiveActivity({
        type: "set",
        runId: detail.run.id,
        nodeId,
        activity,
      });
    },
    [detail.run.id],
  );

  const runningNode = detail.nodes.find((n) => n.status === "running");
  const runningKey = runningNode
    ? `${detail.run.id}:${runningNode.nodeId}`
    : null;
  const activeTurnBusy =
    runningKey !== null && liveActivityByNodeId[runningKey] !== undefined
      ? liveActivityByNodeId[runningKey].isTurnRunning
      : undefined;

  const issueStatus =
    sessions.find((s) => s.issueId === detail.run.issueId)?.issueStatus ?? null;
  const composerState = useMemo(
    () =>
      resolveTeamCollabComposerState({
        detail,
        feed,
        sessions,
        activeTurnBusy,
        issueStatus,
      }),
    [activeTurnBusy, detail, feed, issueStatus, sessions],
  );
  const activeSessionEffort =
    runningKey !== null &&
    runningNode?.teamMemberId != null &&
    composerState.pickerMember?.id === runningNode.teamMemberId
      ? (liveActivityByNodeId[runningKey]?.effort ?? null)
      : null;

  const activeSlotAttempt = useMemo(() => {
    if (!composerState.targetNodeId) return 1;
    const matched = slots.find(
      (s) => s.phase === "streaming" && s.nodeId === composerState.targetNodeId,
    );
    return matched ? matched.attempt : 1;
  }, [composerState.targetNodeId, slots]);

  const liveStreamReceivingLabel = t(
    "agentsFeature.workflowRun.liveStreamReceiving",
  );
  const scriptRunningLabel = t("agentsFeature.workflowRun.scriptRunningStatus");
  const stickyTarget = useMemo(
    () =>
      resolveTeamCollabStickyTarget({
        detail,
        slots,
        liveActivityByNodeId,
        liveStreamReceivingLabel,
        scriptRunningLabel,
      }),
    [
      detail,
      liveActivityByNodeId,
      liveStreamReceivingLabel,
      scriptRunningLabel,
      slots,
    ],
  );
  const fileLinksBySessionId = useMemo(() => {
    const map = new Map<number, SessionFileLinks>();
    if (!onOpenFilePath) return map;
    for (const slot of slots) {
      const sid = slot.sessionId;
      if (sid == null || sid <= 0 || map.has(sid)) continue;
      map.set(sid, {
        projectId: detail.run.projectId,
        sessionId: sid,
        workspacePath: detail.run.workspacePath,
        homePath: null,
        verifyFileLinks: slot.phase !== "streaming",
        openFilePath: (filePath) => onOpenFilePath(filePath, sid),
      });
    }
    return map;
  }, [detail.run.projectId, detail.run.workspacePath, onOpenFilePath, slots]);

  const firstFileLinks = useMemo(
    () => fileLinksBySessionId.values().next().value,
    [fileLinksBySessionId],
  );

  const orderedNodes = useMemo(
    () => [...detail.nodes].sort((a, b) => a.nodeOrder - b.nodeOrder),
    [detail.nodes],
  );
  const isTerminalRun = isTerminalWorkflowRunStatus(detail.run.status);
  const runEval = useWorkflowRunEval({
    runId: detail.run.id,
    status: detail.run.status,
    onManualRetroLaunched: onOpenRetroDeepDiveSession,
  });
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentVersion = `${detail.run.id}:${detail.run.status}:${eventsInitialized}:${events.length}:${events[events.length - 1]?.seq ?? 0}:${feed.length}:${feed[feed.length - 1]?.id ?? ""}:${pendingSteers.length}:${runEval.isLoading}`;
  const { handleScroll } = useTeamCollabReturnScroll({
    scrollRef,
    runId: detail.run.id,
    isActive,
    isRunning: detail.run.status === "running",
    isWaitingConfirmation,
    isInitialized: eventsInitialized,
    isSyncing: isLoading,
    contentVersion,
  });

  const handleOpenRetro = useCallback(() => setRetroOpen(true), []);
  const handleApproveRevision = useCallback(
    (revId: number) => void approvePlanRevision(revId),
    [approvePlanRevision],
  );
  const handleRejectRevision = useCallback(
    (revId: number) => void rejectPlanRevision(revId),
    [rejectPlanRevision],
  );
  const { recalculate } = runEval;
  const handleRecalculateEval = useCallback(
    () => void recalculate(),
    [recalculate],
  );
  const handleDirectiveDispatched = useCallback(
    (res: DispatchWorkflowDirectiveResponse) => {
      mergeConfirmedEvent(res.event);
      onRefreshRun?.();
    },
    [mergeConfirmedEvent, onRefreshRun],
  );
  const renderFeedItem = (item: TeamCollabFeedItem): ReactElement => {
    const isSlot = item.kind === "member_slot";
    const isRevision = item.kind === "plan_revision";
    const sessionFileLinks =
      item.kind === "initial_prompt"
        ? ((item.sourceSessionId != null
            ? fileLinksBySessionId.get(item.sourceSessionId)
            : undefined) ?? firstFileLinks)
        : isSlot && item.sessionId != null
          ? fileLinksBySessionId.get(item.sessionId)
          : undefined;
    return (
      <TeamCollabFeedRow
        key={item.id}
        directiveFallbackNode={
          item.kind === "directive" ? detail.nodes[0] : undefined
        }
        isActiveMember={
          isSlot &&
          activeMemberSessionId != null &&
          item.sessionId === activeMemberSessionId
        }
        isExpanded={expandedSlotIds.has(item.id)}
        isJustSettled={justSettledSlotId === item.id}
        isSubmittingRevision={
          isRevision && submittingRevisionId === item.revision.id
        }
        item={item}
        pendingNodeId={
          isSlot && pendingNodeId === item.nodeId ? pendingNodeId : null
        }
        projectId={detail.run.projectId}
        revisionErrorMessage={
          isRevision ? (revisionErrorById[item.revision.id] ?? null) : null
        }
        revisionMembers={
          isRevision ? detail.run.snapshot.execution.members : undefined
        }
        revisionNodes={isRevision ? detail.nodes : undefined}
        sessionFileLinks={sessionFileLinks}
        traceState={traceBySlotId[item.id]}
        onApproveGate={onApproveGate}
        onRetryNode={onRetryNode}
        onSkipFailedGate={onSkipFailedGate}
        onApproveRevision={handleApproveRevision}
        onLiveActivityChange={handleLiveActivityChange}
        onOpenChangesDrawer={onOpenChangesDrawer}
        onOpenChildIssue={onOpenChildIssue}
        onOpenChildRun={onOpenChildRun}
        onOpenDiffPath={onOpenDiffPath}
        onOpenFilePath={onOpenFilePath}
        onOpenMemberTab={onOpenMemberTab}
        onRejectRevision={handleRejectRevision}
        onRejectToUpstream={onRejectToUpstream}
        onRerunNode={onRerunNode}
        onRetryFoldTrace={retrySlot}
        onSessionSubagentsChange={onSessionSubagentsChange}
        onToggleFold={toggleSlot}
      />
    );
  };

  return (
    <div className="wf-overview">
      <WorkflowRunStepper
        activeNodeId={detail.run.activeNodeId}
        nodes={orderedNodes}
        onOpenMemberTab={onOpenMemberTab}
      />
      <TeamCollabHeader
        detail={detail}
        issueStatus={issueStatus}
        pendingNodeId={pendingNodeId}
        onCompleteInteractiveNode={onCompleteInteractiveNode}
        onReturnToStage={
          onReturnToStage ??
          (onRejectToUpstream ? (node) => onRejectToUpstream(node) : undefined)
        }
      />
      {stickyTarget ? (
        <TeamCollabStickyStatus
          target={stickyTarget}
          onOpenMemberTab={onOpenMemberTab}
        />
      ) : null}

      <div className="room-layout">
        <div
          ref={scrollRef}
          className="room-stream team-feed"
          onScroll={(event) => handleScroll(event.currentTarget)}
        >
          {eventsError ? (
            <p className="wf-node-card__alert" role="alert">
              {t("agentsFeature.workflowRun.feedLoadError", {
                error: eventsError,
              })}
            </p>
          ) : null}
          {feed.length === 0 ? (
            <p className="tf-feed-notice" role="status">
              {t("agentsFeature.workflowRun.feedEmpty")}
            </p>
          ) : (
            preEvalFeed.map(renderFeedItem)
          )}
          {isTerminalRun ? (
            <TeamCollabRunEvalCard
              evalRecord={runEval.evalRecord}
              workflowName={detail.run.workflowNameSnapshot}
              telemetry={runEval.telemetry}
              isLoading={runEval.isLoading}
              errorMessage={runEval.errorMessage}
              applyingRecommendationId={runEval.applyingRecommendationId}
              applyErrorById={runEval.applyErrorById}
              isRecalculating={runEval.isRecalculating}
              recalculateErrorMessage={runEval.recalculateErrorMessage}
              isLaunchingManualRetro={runEval.isLaunchingManualRetro}
              manualRetroErrorMessage={runEval.manualRetroErrorMessage}
              onApplyRecommendation={runEval.applyRecommendation}
              onPreviewRecommendation={runEval.previewRecommendation}
              onRecalculate={handleRecalculateEval}
              onRetryLoad={runEval.reload}
              onOpenRetro={handleOpenRetro}
              onLaunchManualRetro={runEval.launchManualRetro}
            />
          ) : null}
          {postEvalFeed.length > 0 ? (
            <>
              <div className="tf-stage-divider tf-eval-post-divider">
                <span aria-hidden="true" className="tf-stage-divider__line" />
                <span className="tf-stage-divider__text">
                  {t(
                    "agentsFeature.workflowRun.postCompletionDirectivesDivider",
                  )}
                </span>
                <span aria-hidden="true" className="tf-stage-divider__line" />
              </div>
              {postEvalFeed.map(renderFeedItem)}
            </>
          ) : null}
        </div>

        <TeamCollabComposer
          key={detail.run.id}
          activeSessionEffort={activeSessionEffort}
          activeSlotAttempt={activeSlotAttempt}
          composerState={composerState}
          projectId={detail.run.projectId}
          runId={detail.run.id}
          onNoticeError={onNoticeError}
          onDirectiveDispatched={handleDirectiveDispatched}
          onPendingSteerAdd={addPendingSteer}
          onPendingSteerConfirm={mergeConfirmedEvent}
          onPendingSteerFail={markPendingSteerFailed}
        />
      </div>
      <RetroReportDialog
        open={retroOpen}
        onOpenChange={setRetroOpen}
        scope="single_run"
        projectId={detail.run.projectId}
        workflowDefinitionId={detail.run.workflowDefinitionId}
        runId={detail.run.id}
        onOpenDeepDiveSession={onOpenRetroDeepDiveSession}
      />
    </div>
  );
}
