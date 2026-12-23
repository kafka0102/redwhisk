import { Suspense, useCallback, useMemo, useState } from "react";

import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import {
  completeWorkflowInteractiveNode,
  decideWorkflowGate,
  type WorkflowRunDetail,
  type WorkflowRunNodeRecord,
  type WorkflowRunNodeStatus,
} from "../../../shared/commands/workflow-run-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import type { AgentSessionListItem } from "../agent-session-commands";
import type {
  SessionWorkspaceMemberTab,
  SessionWorkspaceMemberTabStatus,
} from "../session-workspace/session-workspace-tabs";
import { makeMemberWorkspaceTab } from "../session-workspace/session-workspace-types";
import type {
  MemberTabRenderContext,
  TeamCollabWorkspaceActions,
} from "../single-window/single-window-sessions-pane-props";
import {
  PromoteToWorkflowDialog,
  type PromoteTargetIssueOption,
} from "./promote-to-workflow-dialog";
import {
  TeamCollabOverviewPanel,
  WorkflowMemberTabHost,
} from "./workflow-bridge-lazy-views";
import {
  WorkflowGateDialogs,
  type WorkflowGateDialogKind,
} from "./workflow-gate-dialogs";

function mapMemberTabStatus(
  status: WorkflowRunNodeStatus | undefined,
): SessionWorkspaceMemberTabStatus {
  if (status === "waiting_approval" || status === "running") return status;
  return status === "succeeded" ? "completed" : "stopped";
}

interface GateDialogState {
  detail: WorkflowRunDetail;
  kind: WorkflowGateDialogKind;
  targetNode: WorkflowRunNodeRecord;
  reviewMode: boolean;
}

function findWaitingNode(
  detail: WorkflowRunDetail,
): WorkflowRunNodeRecord | null {
  return (
    detail.nodes.find(
      (n) => n.status === "waiting_approval" || n.status === "failed",
    ) ?? null
  );
}

function findReviewAnchorNode(
  detail: WorkflowRunDetail,
): WorkflowRunNodeRecord | null {
  const ordered = [...detail.nodes].sort((a, b) => a.nodeOrder - b.nodeOrder);
  for (let i = ordered.length - 1; i >= 0; i -= 1) {
    if (ordered[i].status !== "skipped") return ordered[i];
  }
  return null;
}

export interface UseWorkflowBridgeActionsOptions {
  runsByDisplaySessionId: Readonly<Record<number, WorkflowRunDetail>>;
  openMemberSessionIdsByRunId: Readonly<Record<number, number[]>>;
  sessionsById: ReadonlyMap<number, AgentSessionListItem>;
  selectedDisplaySessionId: number | null;
  externalWaitingConfirmSessionIds?: ReadonlySet<number>;
  onOpenMemberTab: (displaySessionId: number, memberSessionId: number) => void;
  onSelectSessionId: (sessionId: number | null) => void;
  onActivateSessionsView: () => void;
  refreshRuns: () => Promise<WorkflowRunDetail[]>;
  refreshSessions: () => Promise<AgentSessionListItem[]>;
  loadLocalIssues: (projectId: number) => Promise<PromoteTargetIssueOption[]>;
  onNoticeError: (message: string) => void;
}

/**
 * 封装工作台工作流操作与弹窗：小队协作主 Tab 面板、门禁三动作、review 打回与「转为工作流」弹窗。
 */
export function useWorkflowBridgeActions({
  runsByDisplaySessionId,
  openMemberSessionIdsByRunId,
  sessionsById,
  selectedDisplaySessionId,
  externalWaitingConfirmSessionIds,
  onOpenMemberTab,
  onSelectSessionId,
  onActivateSessionsView,
  refreshRuns,
  refreshSessions,
  loadLocalIssues,
  onNoticeError,
}: UseWorkflowBridgeActionsOptions) {
  const { t } = useI18n();
  const [pendingNodeId, setPendingNodeId] = useState<string | null>(null);
  const [gateDialog, setGateDialog] = useState<GateDialogState | null>(null);
  const [gateSubmitting, setGateSubmitting] = useState(false);
  const [gateError, setGateError] = useState<string | null>(null);
  const [promoteSession, setPromoteSession] =
    useState<AgentSessionListItem | null>(null);

  const runNodeMutation = useCallback(
    async (nodeId: string, task: () => Promise<unknown>) => {
      setPendingNodeId(nodeId);
      try {
        await task();
        await refreshRuns();
        await refreshSessions();
      } catch (error: unknown) {
        onNoticeError(getCommandErrorMessage(error, t));
      } finally {
        setPendingNodeId(null);
      }
    },
    [onNoticeError, refreshRuns, refreshSessions, t],
  );

  const selectedRun =
    selectedDisplaySessionId !== null
      ? (runsByDisplaySessionId[selectedDisplaySessionId] ?? null)
      : null;
  const waitingNode = selectedRun ? findWaitingNode(selectedRun) : null;
  const reviewAnchorNode =
    selectedRun?.run.status === "completed"
      ? findReviewAnchorNode(selectedRun)
      : null;
  const canRerunReviewWorkflow = reviewAnchorNode !== null;

  const sessions = useMemo(() => [...sessionsById.values()], [sessionsById]);

  const streamingJsonSessionKey = useMemo(() => {
    if (!selectedRun) return "";
    const ids: number[] = [];
    for (const node of selectedRun.nodes) {
      const session =
        node.sessionId != null ? sessionsById.get(node.sessionId) : undefined;
      if (
        node.status === "running" &&
        node.nodeType !== "script" &&
        session?.displayMode === "json"
      ) {
        ids.push(session.sessionId);
      }
    }
    ids.sort((a, b) => a - b);
    return ids.join(",");
  }, [selectedRun, sessionsById]);

  const streamingJsonSessionIds = useMemo(
    () =>
      new Set(
        streamingJsonSessionKey
          ? streamingJsonSessionKey.split(",").map(Number)
          : [],
      ),
    [streamingJsonSessionKey],
  );

  const renderTeamCollabContent = useMemo(
    () =>
      selectedRun && selectedDisplaySessionId !== null
        ? (actions: TeamCollabWorkspaceActions) => (
            <Suspense fallback={null}>
              <TeamCollabOverviewPanel
                key={selectedRun.run.id}
                detail={selectedRun}
                isActive={actions.isActive ?? true}
                isWaitingConfirmation={
                  externalWaitingConfirmSessionIds?.has(
                    selectedDisplaySessionId,
                  ) ?? false
                }
                pendingNodeId={pendingNodeId}
                sessions={sessions}
                onNoticeError={onNoticeError}
                onApproveGate={(node) => {
                  void runNodeMutation(node.nodeId, () =>
                    decideWorkflowGate({
                      runId: selectedRun.run.id,
                      nodeId: node.nodeId,
                      action: "approve",
                    }),
                  );
                }}
                onCompleteInteractiveNode={(node) => {
                  void runNodeMutation(node.nodeId, () =>
                    completeWorkflowInteractiveNode({
                      runId: selectedRun.run.id,
                      nodeId: node.nodeId,
                    }),
                  );
                }}
                onOpenChangesDrawer={actions.onOpenChangesDrawer}
                onOpenDiffPath={actions.onOpenDiffPath}
                onOpenFilePath={actions.onOpenFilePath}
                onSessionSubagentsChange={actions.onSessionSubagentsChange}
                onRefreshRun={() => {
                  void refreshRuns();
                  void refreshSessions();
                }}
                onOpenMemberTab={(memberId) => {
                  onOpenMemberTab(selectedDisplaySessionId, memberId);
                }}
                onOpenRetroDeepDiveSession={(sessionId) => {
                  onSelectSessionId(sessionId);
                  onActivateSessionsView();
                }}
                onRejectToUpstream={(node) => {
                  setGateError(null);
                  setGateDialog({
                    detail: selectedRun,
                    kind: "reject_to",
                    targetNode: node,
                    reviewMode: false,
                  });
                }}
                onRerunNode={(node) => {
                  setGateError(null);
                  setGateDialog({
                    detail: selectedRun,
                    kind: "rerun",
                    targetNode: node,
                    reviewMode: false,
                  });
                }}
              />
            </Suspense>
          )
        : undefined,
    [
      externalWaitingConfirmSessionIds,
      onActivateSessionsView,
      onNoticeError,
      onOpenMemberTab,
      onSelectSessionId,
      pendingNodeId,
      refreshRuns,
      refreshSessions,
      runNodeMutation,
      selectedDisplaySessionId,
      selectedRun,
      sessions,
    ],
  );

  const handleApproveTeamGate = useMemo(
    () =>
      selectedRun && waitingNode
        ? () => {
            void runNodeMutation(waitingNode.nodeId, () =>
              decideWorkflowGate({
                runId: selectedRun.run.id,
                nodeId: waitingNode.nodeId,
                action: "approve",
              }),
            );
          }
        : undefined,
    [runNodeMutation, selectedRun, waitingNode],
  );

  const handleRerunTeamUpstream = useMemo(
    () =>
      selectedRun && waitingNode
        ? () => {
            setGateError(null);
            setGateDialog({
              detail: selectedRun,
              kind: "reject_to",
              targetNode: waitingNode,
              reviewMode: false,
            });
          }
        : undefined,
    [selectedRun, waitingNode],
  );

  const handleRerunReviewWorkflow = useMemo(
    () =>
      selectedRun && reviewAnchorNode
        ? () => {
            setGateError(null);
            setGateDialog({
              detail: selectedRun,
              kind: "reject_to",
              targetNode: reviewAnchorNode,
              reviewMode: true,
            });
          }
        : undefined,
    [reviewAnchorNode, selectedRun],
  );

  const handlePromoteToWorkflow = useCallback(
    (sessionId: number) => {
      const target = sessionsById.get(sessionId);
      if (target) setPromoteSession(target);
    },
    [sessionsById],
  );

  const submitGate = useCallback(
    async (input: Parameters<typeof decideWorkflowGate>[0]) => {
      setGateSubmitting(true);
      setGateError(null);
      try {
        await decideWorkflowGate(input);
        await refreshRuns();
        await refreshSessions();
      } catch (error: unknown) {
        setGateError(getCommandErrorMessage(error, t));
        throw error;
      } finally {
        setGateSubmitting(false);
      }
    },
    [refreshRuns, refreshSessions, t],
  );

  const dialogsNode = (
    <>
      <WorkflowGateDialogs
        errorMessage={gateError}
        isSubmitting={gateSubmitting}
        kind={gateDialog?.kind ?? null}
        nodes={gateDialog?.detail.nodes ?? []}
        open={gateDialog !== null}
        reviewMode={gateDialog?.reviewMode ?? false}
        targetNode={gateDialog?.targetNode ?? null}
        onConfirmRejectTo={async (node, targetNodeId, reason) => {
          await submitGate({
            runId: node.runId,
            nodeId: node.nodeId,
            action: "reject_to",
            targetNodeId,
            reason,
          });
        }}
        onConfirmRerun={async (node, reason) => {
          await submitGate({
            runId: node.runId,
            nodeId: node.nodeId,
            action: "rerun",
            reason,
          });
        }}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setGateDialog(null);
            setGateError(null);
          }
        }}
      />
      <PromoteToWorkflowDialog
        loadLocalIssues={loadLocalIssues}
        open={promoteSession !== null}
        session={promoteSession}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPromoteSession(null);
        }}
        onPromoted={(detail) => {
          onSelectSessionId(detail.run.anchorSessionId ?? -detail.run.id);
          onActivateSessionsView();
          void refreshRuns();
          void refreshSessions();
        }}
      />
    </>
  );

  const memberTabsBySessionId = useMemo<
    Record<number, SessionWorkspaceMemberTab[]>
  >(() => {
    const result: Record<number, SessionWorkspaceMemberTab[]> = {};
    for (const [key, detail] of Object.entries(runsByDisplaySessionId)) {
      const openIds = openMemberSessionIdsByRunId[detail.run.id];
      if (!openIds || openIds.length === 0) continue;
      result[Number(key)] = openIds.map((memberId) => {
        const node = detail.nodes.find((n) => n.sessionId === memberId);
        return {
          id: makeMemberWorkspaceTab(memberId),
          sessionId: memberId,
          label: node?.memberNameSnapshot ?? `#${memberId}`,
          status: mapMemberTabStatus(node?.status),
          content: (
            <Suspense fallback={null}>
              <WorkflowMemberTabHost
                session={sessionsById.get(memberId) ?? null}
              />
            </Suspense>
          ),
        };
      });
    }
    return result;
  }, [openMemberSessionIdsByRunId, runsByDisplaySessionId, sessionsById]);

  const renderMemberTabContent = useCallback(
    (memberSessionId: number, context: MemberTabRenderContext) => (
      <Suspense fallback={null}>
        <WorkflowMemberTabHost
          activeSubagentId={context.activeSubagentId}
          isActive={context.isActive}
          session={sessionsById.get(memberSessionId) ?? null}
          onOpenFilePath={context.onOpenFilePath}
          onOpenSubagentTab={context.onOpenSubagentTab}
          onSessionSubagentsChange={
            streamingJsonSessionIds.has(memberSessionId)
              ? undefined
              : context.onSessionSubagentsChange
          }
        />
      </Suspense>
    ),
    [sessionsById, streamingJsonSessionIds],
  );

  return {
    canRerunReviewWorkflow,
    renderTeamCollabContent,
    renderMemberTabContent,
    memberTabsBySessionId,
    handleApproveTeamGate,
    handleRerunTeamUpstream,
    handleRerunReviewWorkflow,
    handlePromoteToWorkflow,
    dialogsNode,
  };
}
