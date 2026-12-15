import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useState,
  type ReactElement,
} from "react";

import { Badge } from "@/components/ui/badge";
import type {
  WorkflowRunDetail,
  WorkflowRunNodeRecord,
} from "../../../shared/commands/workflow-run-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import type { AgentSessionListItem } from "../agent-session-commands";
import type { SessionFileLinks } from "../message-stream/session-file-links";
import { formatSubagentElapsed } from "../message-stream/subagent-roster";
import { assembleTeamCollabFeed } from "./team-collab/team-collab-assembler";
import { TeamCollabComposer } from "./team-collab/team-collab-composer";
import { TeamCollabEngineRow } from "./team-collab/team-collab-engine-row";
import { TeamCollabMemberCard } from "./team-collab/team-collab-member-card";
import { TeamCollabSteerRow } from "./team-collab/team-collab-steer-row";
import { resolveTeamCollabComposerState } from "./team-collab/team-collab-steps-and-composer";
import type { TeamCollabMemberSlotItem } from "./team-collab/team-collab-types";
import { useTeamCollabEvents } from "./team-collab/use-team-collab-events";
import { useTeamCollabFoldTrace } from "./team-collab/use-team-collab-fold-trace";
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
  onOpenMemberTab?: (sessionId: number, node: WorkflowRunNodeRecord) => void;
  onCompleteInteractiveNode?: (node: WorkflowRunNodeRecord) => void;
  onApproveGate?: (node: WorkflowRunNodeRecord) => void;
  onRerunNode?: (node: WorkflowRunNodeRecord) => void;
  onRejectToUpstream?: (node: WorkflowRunNodeRecord) => void;
  onOpenFilePath?: (filePath: string, sourceSessionId?: number | null) => void;
  onOpenDiffPath?: (filePath: string, sourceSessionId?: number | null) => void;
  onOpenChangesDrawer?: () => void;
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
    onOpenMemberTab,
    onCompleteInteractiveNode,
    onApproveGate,
    onRerunNode,
    onRejectToUpstream,
    onOpenFilePath,
    onOpenDiffPath,
    onOpenChangesDrawer,
    onNoticeError,
  } = props;
  const { t } = useI18n();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [runningTurnByNodeId, dispatchRunningTurn] = useReducer(
    runningTurnReducer,
    {},
  );

  useEffect(() => {
    dispatchRunningTurn({ type: "prune", runId: detail.run.id });
  }, [detail.run.id]);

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
  });

  const feed = useMemo(
    () =>
      assembleTeamCollabFeed({
        detail,
        events,
        sessions,
        pendingSteers,
      }),
    [detail, events, pendingSteers, sessions],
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

  const hasStreaming = slots.some(
    (s) => s.phase === "streaming" && s.startedAt != null,
  );
  useEffect(() => {
    if (!hasStreaming) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => window.clearInterval(id);
  }, [hasStreaming]);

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
            feed.map((item) => {
              if (item.kind === "engine_handoff") {
                return <TeamCollabEngineRow key={item.id} item={item} />;
              }
              if (item.kind === "user_steer") {
                return <TeamCollabSteerRow key={item.id} item={item} />;
              }
              const elapsed = formatSubagentElapsed(
                item.startedAt,
                item.finishedAt,
                nowMs,
              );
              const sid = item.sessionId;
              return (
                <TeamCollabMemberCard
                  key={item.id}
                  elapsed={elapsed}
                  isActiveMember={
                    activeMemberSessionId != null &&
                    sid === activeMemberSessionId
                  }
                  isExpanded={expandedSlotIds.has(item.id)}
                  isJustSettled={justSettledSlotId === item.id}
                  pendingNodeId={pendingNodeId}
                  projectId={detail.run.projectId}
                  sessionFileLinks={
                    sid != null ? fileLinksBySessionId.get(sid) : undefined
                  }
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
                  onRetryFoldTrace={retrySlot}
                  onRunningTurnChange={handleRunningTurnChange}
                  onToggleFold={toggleSlot}
                />
              );
            })
          )}
        </div>

        <TeamCollabComposer
          key={detail.run.id}
          activeSlotAttempt={activeSlotAttempt}
          composerState={composerState}
          projectId={detail.run.projectId}
          runId={detail.run.id}
          onNoticeError={onNoticeError}
          onPendingSteerAdd={addPendingSteer}
          onPendingSteerConfirm={mergeConfirmedEvent}
          onPendingSteerFail={markPendingSteerFailed}
        />
      </div>
    </div>
  );
}
