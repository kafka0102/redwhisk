import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useState,
  type ReactElement,
} from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type {
  WorkflowRunDetail,
  WorkflowRunNodeRecord,
} from "../../../shared/commands/workflow-run-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import { useWindowFocus } from "../../../shared/window/use-window-focus";
import { useConditionalPolling } from "../../../shared/workspace/use-conditional-polling";
import type { AgentSessionListItem } from "../agent-session-commands";
import type { SessionFileLinks } from "../message-stream/session-file-links";
import { RetroReportDialog } from "./retro-report-dialog";
import { assembleTeamCollabFeed } from "./team-collab/team-collab-assembler";
import { TeamCollabComposer } from "./team-collab/team-collab-composer";
import { TeamCollabFeedRow } from "./team-collab/team-collab-feed-row";
import { TeamCollabRunEvalCard } from "./team-collab/team-collab-run-eval-card";
import { resolveTeamCollabComposerState } from "./team-collab/team-collab-steps-and-composer";
import type { TeamCollabMemberSlotItem } from "./team-collab/team-collab-types";
import { useTeamCollabDirectives } from "./team-collab/use-team-collab-directives";
import { useTeamCollabEvents } from "./team-collab/use-team-collab-events";
import { useTeamCollabFoldTrace } from "./team-collab/use-team-collab-fold-trace";
import {
  isTerminalWorkflowRunStatus,
  useWorkflowRunEval,
} from "./team-collab/use-workflow-run-eval";
import {
  WORKFLOW_RUN_STATUS_I18N_KEY,
  getWorkflowStatusBadgeVariant,
} from "./workflow-run-node-labels";
import { WorkflowRunStepper } from "./workflow-run-stepper";
import "./workflow-run.css";

export interface TeamCollabOverviewPanelProps {
  detail: WorkflowRunDetail;
  sessions?: readonly AgentSessionListItem[];
  activeMemberSessionId?: number | null;
  pendingNodeId?: string | null;
  isActive?: boolean;
  onOpenMemberTab?: (sessionId: number, node: WorkflowRunNodeRecord) => void;
  onCompleteInteractiveNode?: (node: WorkflowRunNodeRecord) => void;
  onApproveGate?: (node: WorkflowRunNodeRecord) => void;
  onRerunNode?: (node: WorkflowRunNodeRecord) => void;
  onRejectToUpstream?: (node: WorkflowRunNodeRecord) => void;
  onOpenFilePath?: (filePath: string, sourceSessionId?: number | null) => void;
  onOpenDiffPath?: (filePath: string, sourceSessionId?: number | null) => void;
  onOpenChangesDrawer?: () => void;
  onRefreshRun?: () => void;
  onOpenChildRun?: (childRunId: number) => void;
  onOpenChildIssue?: (issueId: number) => void;
  onOpenRetroDeepDiveSession?: (sessionId: number) => void;
  onNoticeError?: (message: string) => void;
}

const EMPTY_SESSIONS: readonly AgentSessionListItem[] = [];

type RunningTurnAction =
  | { type: "prune"; runId: number }
  | { type: "set"; runId: number; nodeId: string; isRunning: boolean };

function runningTurnReducer(
  prev: Record<string, boolean>,
  action: RunningTurnAction,
): Record<string, boolean> {
  if (action.type === "prune") {
    const prefix = `${action.runId}:`;
    const next: Record<string, boolean> = {};
    let changed = false;
    for (const [key, val] of Object.entries(prev)) {
      if (key.startsWith(prefix)) {
        next[key] = val;
      } else {
        changed = true;
      }
    }
    return changed ? next : prev;
  }
  const key = `${action.runId}:${action.nodeId}`;
  return prev[key] === action.isRunning
    ? prev
    : { ...prev, [key]: action.isRunning };
}

/**
 * 「小队协作」默认主 Tab：顶部步骤条 + 多 Agent 评论式统一协作流 + 底部统一 Composer。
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
    onOpenMemberTab,
    onCompleteInteractiveNode,
    onApproveGate,
    onRerunNode,
    onRejectToUpstream,
    onOpenFilePath,
    onOpenDiffPath,
    onOpenChangesDrawer,
    onRefreshRun,
    onOpenChildRun,
    onOpenChildIssue,
    onOpenRetroDeepDiveSession,
    onNoticeError,
  } = props;
  const { t } = useI18n();
  const [retroOpen, setRetroOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [runningTurnByNodeId, dispatchRunningTurn] = useReducer(
    runningTurnReducer,
    {},
  );

  useEffect(() => {
    dispatchRunningTurn({ type: "prune", runId: detail.run.id });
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

  const isWindowFocused = useWindowFocus();
  const hasStreaming = slots.some(
    (s) => s.phase === "streaming" && s.startedAt != null,
  );
  const refreshNow = useCallback(() => {
    setNowMs(Date.now());
  }, []);
  useConditionalPolling({
    refresh: refreshNow,
    intervalMs: 1_000,
    isActive: hasStreaming && isActive && isWindowFocused,
  });

  const handleRunningTurnChange = useCallback(
    (nodeId: string, isRunning: boolean) => {
      dispatchRunningTurn({
        type: "set",
        runId: detail.run.id,
        nodeId,
        isRunning,
      });
    },
    [detail.run.id],
  );

  const runningNode = detail.nodes.find((n) => n.status === "running");
  const runningKey = runningNode
    ? `${detail.run.id}:${runningNode.nodeId}`
    : null;
  const activeTurnBusy =
    runningKey !== null && runningTurnByNodeId[runningKey] !== undefined
      ? runningTurnByNodeId[runningKey]
      : undefined;

  const composerState = useMemo(
    () =>
      resolveTeamCollabComposerState({
        detail,
        feed,
        sessions,
        activeTurnBusy,
      }),
    [activeTurnBusy, detail, feed, sessions],
  );

  const activeSlotAttempt = useMemo(() => {
    if (!composerState.targetNodeId) return 1;
    const matched = slots.find(
      (s) => s.phase === "streaming" && s.nodeId === composerState.targetNodeId,
    );
    return matched ? matched.attempt : 1;
  }, [composerState.targetNodeId, slots]);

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

  const orderedNodes = useMemo(
    () => [...detail.nodes].sort((a, b) => a.nodeOrder - b.nodeOrder),
    [detail.nodes],
  );
  const isTerminalRun = isTerminalWorkflowRunStatus(detail.run.status);
  const runEval = useWorkflowRunEval({
    runId: detail.run.id,
    status: detail.run.status,
  });

  return (
    <div className="wf-overview">
      <WorkflowRunStepper
        activeNodeId={detail.run.activeNodeId}
        nodes={orderedNodes}
        onOpenMemberTab={onOpenMemberTab}
      />
      <div className="wf-overview__header wf-overview__header--bar">
        <div className="wf-overview__identity">
          <h2 className="wf-overview__title">
            {detail.run.workflowNameSnapshot}
          </h2>
          <span className="wf-overview__team">
            {detail.run.teamNameSnapshot}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => setRetroOpen(true)}
          >
            {t("agentsFeature.workflowRun.retroOpenButton")}
          </Button>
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

      <div className="room-layout">
        <div className="room-stream team-feed">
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
            feed.map((item) => (
              <TeamCollabFeedRow
                key={item.id}
                activeMemberSessionId={activeMemberSessionId}
                detail={detail}
                expandedSlotIds={expandedSlotIds}
                fileLinksBySessionId={fileLinksBySessionId}
                item={item}
                justSettledSlotId={justSettledSlotId}
                nowMs={nowMs}
                pendingNodeId={pendingNodeId}
                revisionErrorById={revisionErrorById}
                submittingRevisionId={submittingRevisionId}
                traceBySlotId={traceBySlotId}
                onApproveGate={onApproveGate}
                onApproveRevision={(revId) => void approvePlanRevision(revId)}
                onCompleteInteractiveNode={onCompleteInteractiveNode}
                onOpenChangesDrawer={onOpenChangesDrawer}
                onOpenChildIssue={onOpenChildIssue}
                onOpenChildRun={onOpenChildRun}
                onOpenDiffPath={onOpenDiffPath}
                onOpenFilePath={onOpenFilePath}
                onOpenMemberTab={onOpenMemberTab}
                onRejectRevision={(revId) => void rejectPlanRevision(revId)}
                onRejectToUpstream={onRejectToUpstream}
                onRerunNode={onRerunNode}
                onRetryFoldTrace={retrySlot}
                onRunningTurnChange={handleRunningTurnChange}
                onToggleFold={toggleSlot}
              />
            ))
          )}
          {isTerminalRun ? (
            <TeamCollabRunEvalCard
              evalRecord={runEval.evalRecord}
              telemetry={runEval.telemetry}
              isLoading={runEval.isLoading}
              errorMessage={runEval.errorMessage}
              applyingRecommendationId={runEval.applyingRecommendationId}
              applyErrorById={runEval.applyErrorById}
              onApplyRecommendation={(id) =>
                void runEval.applyRecommendation(id)
              }
              onRetryLoad={runEval.reload}
            />
          ) : null}
        </div>

        <TeamCollabComposer
          key={detail.run.id}
          activeSlotAttempt={activeSlotAttempt}
          composerState={composerState}
          projectId={detail.run.projectId}
          runId={detail.run.id}
          onNoticeError={onNoticeError}
          onDirectiveDispatched={(res) => {
            mergeConfirmedEvent(res.event);
            onRefreshRun?.();
          }}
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
