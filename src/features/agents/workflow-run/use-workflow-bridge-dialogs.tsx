import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";

import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import {
  decideWorkflowGate,
  type WorkflowRunDetail,
  type WorkflowRunNodeRecord,
} from "../../../shared/commands/workflow-run-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import type { AgentSessionListItem } from "../agent-session-commands";
import {
  PromoteToWorkflowDialog,
  type PromoteTargetIssueOption,
} from "./promote-to-workflow-dialog";
import {
  EMPTY_WORKFLOW_NODES,
  type GateDialogState,
} from "./workflow-bridge-stores";
import { WorkflowGateDialogs } from "./workflow-gate-dialogs";

export interface UseWorkflowBridgeDialogsOptions {
  loadLocalIssues: (projectId: number) => Promise<PromoteTargetIssueOption[]>;
  onSelectSessionId: (sessionId: number | null) => void;
  onActivateSessionsView: () => void;
  refreshRuns: () => Promise<WorkflowRunDetail[]>;
  refreshSessions: () => Promise<AgentSessionListItem[]>;
}

/** 封装工作流门禁弹窗与「转为工作流」弹窗的状态、稳定回调与按需 memoized 节点。 */
export function useWorkflowBridgeDialogs({
  loadLocalIssues,
  onSelectSessionId,
  onActivateSessionsView,
  refreshRuns,
  refreshSessions,
}: UseWorkflowBridgeDialogsOptions) {
  const { t } = useI18n();
  const [gateDialog, setGateDialog] = useState<GateDialogState | null>(null);
  const [gateSubmitting, setGateSubmitting] = useState(false);
  const [gateError, setGateError] = useState<string | null>(null);
  const [promoteSession, setPromoteSession] =
    useState<AgentSessionListItem | null>(null);

  const callbacksRef = useRef({
    onSelectSessionId,
    onActivateSessionsView,
    refreshRuns,
    refreshSessions,
  });
  useLayoutEffect(() => {
    callbacksRef.current = {
      onSelectSessionId,
      onActivateSessionsView,
      refreshRuns,
      refreshSessions,
    };
  }, [onActivateSessionsView, onSelectSessionId, refreshRuns, refreshSessions]);

  const openGateDialog = useCallback((next: GateDialogState) => {
    setGateError(null);
    setGateDialog(next);
  }, []);

  const openPromoteDialog = useCallback((session: AgentSessionListItem) => {
    setPromoteSession(session);
  }, []);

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

  const handleConfirmRejectTo = useCallback(
    async (
      node: WorkflowRunNodeRecord,
      targetNodeId: string,
      reason: string | null,
    ) => {
      await submitGate({
        runId: node.runId,
        nodeId: node.nodeId,
        action: "reject_to",
        targetNodeId,
        reason,
      });
    },
    [submitGate],
  );

  const handleConfirmRerun = useCallback(
    async (node: WorkflowRunNodeRecord, reason: string) => {
      await submitGate({
        runId: node.runId,
        nodeId: node.nodeId,
        action: "rerun",
        reason,
      });
    },
    [submitGate],
  );

  const handleGateDialogOpenChange = useCallback((nextOpen: boolean) => {
    if (!nextOpen) {
      setGateDialog(null);
      setGateError(null);
    }
  }, []);

  const handlePromoteDialogOpenChange = useCallback((nextOpen: boolean) => {
    if (!nextOpen) setPromoteSession(null);
  }, []);

  const handlePromoted = useCallback((detail: WorkflowRunDetail) => {
    callbacksRef.current.onSelectSessionId(
      detail.run.anchorSessionId ?? -detail.run.id,
    );
    callbacksRef.current.onActivateSessionsView();
    void callbacksRef.current.refreshRuns();
    void callbacksRef.current.refreshSessions();
  }, []);

  const dialogsNode = useMemo(() => {
    if (gateDialog === null && promoteSession === null) {
      return null;
    }
    return (
      <>
        {gateDialog !== null ? (
          <WorkflowGateDialogs
            errorMessage={gateError}
            isSubmitting={gateSubmitting}
            kind={gateDialog.kind}
            nodes={gateDialog.detail.nodes ?? EMPTY_WORKFLOW_NODES}
            open
            reviewMode={gateDialog.reviewMode}
            targetNode={gateDialog.targetNode}
            onConfirmRejectTo={handleConfirmRejectTo}
            onConfirmRerun={handleConfirmRerun}
            onOpenChange={handleGateDialogOpenChange}
          />
        ) : null}
        {promoteSession !== null ? (
          <PromoteToWorkflowDialog
            loadLocalIssues={loadLocalIssues}
            open
            session={promoteSession}
            onOpenChange={handlePromoteDialogOpenChange}
            onPromoted={handlePromoted}
          />
        ) : null}
      </>
    );
  }, [
    gateDialog,
    gateError,
    gateSubmitting,
    handleConfirmRejectTo,
    handleConfirmRerun,
    handleGateDialogOpenChange,
    handlePromoteDialogOpenChange,
    handlePromoted,
    loadLocalIssues,
    promoteSession,
  ]);

  return {
    openGateDialog,
    openPromoteDialog,
    dialogsNode,
  };
}
