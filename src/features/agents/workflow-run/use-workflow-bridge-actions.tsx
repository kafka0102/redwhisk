import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";

import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import {
  completeWorkflowInteractiveNode,
  decideWorkflowGate,
  type WorkflowRunDetail,
  type WorkflowRunNodeRecord,
} from "../../../shared/commands/workflow-run-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import type { AgentSessionListItem } from "../agent-session-commands";
import type {
  MemberTabRenderContext,
  TeamCollabWorkspaceActions,
} from "../single-window/single-window-sessions-pane-props";
import type { PromoteTargetIssueOption } from "./promote-to-workflow-dialog";
import { useWorkflowBridgeDialogs } from "./use-workflow-bridge-dialogs";
import {
  buildTeamTopbarGateHandlers,
  createMemberTabsProjector,
  createSessionByIdStore,
  createTeamSessionsStore,
  findReviewAnchorNode,
  findWaitingNode,
  selectTeamCollabSessions,
} from "./workflow-bridge-stores";
import {
  TeamCollabOverviewPanel,
  WorkflowMemberTabHost,
} from "./workflow-bridge-lazy-views";
import {
  TeamCollabPanelBridge,
  WorkflowMemberTabBridge,
} from "./workflow-bridge-panels";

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
  const { openGateDialog, openRecoveryDialog, openPromoteDialog, dialogsNode } =
    useWorkflowBridgeDialogs({
      loadLocalIssues,
      onSelectSessionId,
      onActivateSessionsView,
      refreshRuns,
      refreshSessions,
    });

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
  const isSelectedWaitingConfirmation =
    selectedDisplaySessionId !== null &&
    (externalWaitingConfirmSessionIds?.has(selectedDisplaySessionId) ?? false);

  const [sessionsStore] = useState(() => createSessionByIdStore(sessionsById));
  const [teamSessionsStore] = useState(() =>
    createTeamSessionsStore(
      selectTeamCollabSessions(selectedRun, sessionsById, []),
    ),
  );
  const [projectMemberTabs] = useState(() => createMemberTabsProjector());

  const latestRef = useRef({
    selectedRun,
    selectedDisplaySessionId,
    sessionsById,
    runNodeMutation,
    refreshRuns,
    refreshSessions,
    onOpenMemberTab,
    onSelectSessionId,
    onActivateSessionsView,
  });

  useLayoutEffect(() => {
    latestRef.current = {
      selectedRun,
      selectedDisplaySessionId,
      sessionsById,
      runNodeMutation,
      refreshRuns,
      refreshSessions,
      onOpenMemberTab,
      onSelectSessionId,
      onActivateSessionsView,
    };
    sessionsStore.sync(sessionsById);
    teamSessionsStore.sync(
      selectTeamCollabSessions(
        selectedRun,
        sessionsById,
        teamSessionsStore.getSnapshot(),
      ),
    );
  }, [
    onActivateSessionsView,
    onOpenMemberTab,
    onSelectSessionId,
    refreshRuns,
    refreshSessions,
    runNodeMutation,
    selectedDisplaySessionId,
    selectedRun,
    sessionsById,
    sessionsStore,
    teamSessionsStore,
  ]);

  const handleApproveGate = useCallback((node: WorkflowRunNodeRecord) => {
    const { selectedRun: currentRun, runNodeMutation: mutate } =
      latestRef.current;
    if (!currentRun) return;
    void mutate(node.nodeId, () =>
      decideWorkflowGate({
        runId: currentRun.run.id,
        nodeId: node.nodeId,
        action: "approve",
      }),
    );
  }, []);

  const handleRetryNode = useCallback((node: WorkflowRunNodeRecord) => {
    const { selectedRun: currentRun, runNodeMutation: mutate } =
      latestRef.current;
    if (!currentRun) return;
    void mutate(node.nodeId, () =>
      decideWorkflowGate({
        runId: currentRun.run.id,
        nodeId: node.nodeId,
        action: "rerun",
        reason: null,
      }),
    );
  }, []);

  const handleSkipFailedGate = useCallback(
    (node: WorkflowRunNodeRecord) => {
      const currentRun = latestRef.current.selectedRun;
      if (!currentRun) return;
      openRecoveryDialog({
        kind: "skip_failed",
        detail: currentRun,
        targetNode: node,
      });
    },
    [openRecoveryDialog],
  );

  const handleCompleteInteractiveNode = useCallback(
    (node: WorkflowRunNodeRecord) => {
      const { selectedRun: currentRun, runNodeMutation: mutate } =
        latestRef.current;
      if (!currentRun) return;
      void mutate(node.nodeId, () =>
        completeWorkflowInteractiveNode({
          runId: currentRun.run.id,
          nodeId: node.nodeId,
        }),
      );
    },
    [],
  );

  const handleRefreshRun = useCallback(() => {
    void latestRef.current.refreshRuns();
    void latestRef.current.refreshSessions();
  }, []);

  const handleOpenMemberTabFromPanel = useCallback((memberId: number) => {
    const { selectedDisplaySessionId: displayId, onOpenMemberTab: openTab } =
      latestRef.current;
    if (displayId === null) return;
    openTab(displayId, memberId);
  }, []);

  const handleOpenRetroDeepDiveSession = useCallback((sessionId: number) => {
    latestRef.current.onSelectSessionId(sessionId);
    latestRef.current.onActivateSessionsView();
  }, []);

  const handleRejectToUpstream = useCallback(
    (node: WorkflowRunNodeRecord) => {
      const currentRun = latestRef.current.selectedRun;
      if (!currentRun) return;
      openGateDialog({
        detail: currentRun,
        kind: "reject_to",
        targetNode: node,
        reviewMode: false,
      });
    },
    [openGateDialog],
  );

  const handleReturnToStage = useCallback(
    (node: WorkflowRunNodeRecord, reviewMode: boolean) => {
      const currentRun = latestRef.current.selectedRun;
      if (!currentRun) return;
      openGateDialog({
        detail: currentRun,
        kind: "reject_to",
        targetNode: node,
        reviewMode,
      });
    },
    [openGateDialog],
  );

  const handleRerunNode = useCallback(
    (node: WorkflowRunNodeRecord) => {
      const currentRun = latestRef.current.selectedRun;
      if (!currentRun) return;
      openGateDialog({
        detail: currentRun,
        kind: "rerun",
        targetNode: node,
        reviewMode: false,
      });
    },
    [openGateDialog],
  );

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
            <TeamCollabPanelBridge
              Panel={TeamCollabOverviewPanel}
              detail={selectedRun}
              isActive={actions.isActive ?? true}
              isWaitingConfirmation={isSelectedWaitingConfirmation}
              pendingNodeId={pendingNodeId}
              teamSessionsStore={teamSessionsStore}
              onApproveGate={handleApproveGate}
              onRetryNode={handleRetryNode}
              onSkipFailedGate={handleSkipFailedGate}
              onCompleteInteractiveNode={handleCompleteInteractiveNode}
              onNoticeError={onNoticeError}
              onOpenChangesDrawer={actions.onOpenChangesDrawer}
              onOpenDiffPath={actions.onOpenDiffPath}
              onOpenFilePath={actions.onOpenFilePath}
              onOpenMemberTab={handleOpenMemberTabFromPanel}
              onOpenRetroDeepDiveSession={handleOpenRetroDeepDiveSession}
              onRefreshRun={handleRefreshRun}
              onRejectToUpstream={handleRejectToUpstream}
              onReturnToStage={handleReturnToStage}
              onRerunNode={handleRerunNode}
              onSessionSubagentsChange={actions.onSessionSubagentsChange}
            />
          )
        : undefined,
    [
      handleApproveGate,
      handleRetryNode,
      handleSkipFailedGate,
      handleCompleteInteractiveNode,
      handleOpenMemberTabFromPanel,
      handleOpenRetroDeepDiveSession,
      handleRefreshRun,
      handleRejectToUpstream,
      handleReturnToStage,
      handleRerunNode,
      isSelectedWaitingConfirmation,
      onNoticeError,
      pendingNodeId,
      selectedDisplaySessionId,
      selectedRun,
      teamSessionsStore,
    ],
  );

  const topbarGateHandlers = useMemo(
    () =>
      buildTeamTopbarGateHandlers({
        selectedRun,
        waitingNode,
        reviewAnchorNode,
        runNodeMutation,
        decideGate: decideWorkflowGate,
        openGateDialog,
        openRecoveryDialog,
      }),
    [
      openGateDialog,
      openRecoveryDialog,
      reviewAnchorNode,
      runNodeMutation,
      selectedRun,
      waitingNode,
    ],
  );

  const handlePromoteToWorkflow = useCallback(
    (sessionId: number) => {
      const target = latestRef.current.sessionsById.get(sessionId);
      if (target) openPromoteDialog(target);
    },
    [openPromoteDialog],
  );

  const memberTabsBySessionId = useMemo(
    () =>
      projectMemberTabs(
        runsByDisplaySessionId,
        openMemberSessionIdsByRunId,
        (memberSessionId) => (
          <WorkflowMemberTabBridge
            Host={WorkflowMemberTabHost}
            memberSessionId={memberSessionId}
            sessionsStore={sessionsStore}
          />
        ),
      ),
    [
      openMemberSessionIdsByRunId,
      projectMemberTabs,
      runsByDisplaySessionId,
      sessionsStore,
    ],
  );

  const renderMemberTabContent = useCallback(
    (memberSessionId: number, context: MemberTabRenderContext) => (
      <WorkflowMemberTabBridge
        Host={WorkflowMemberTabHost}
        activeSubagentId={context.activeSubagentId}
        isActive={context.isActive}
        memberSessionId={memberSessionId}
        sessionsStore={sessionsStore}
        onOpenFilePath={context.onOpenFilePath}
        onOpenSubagentTab={context.onOpenSubagentTab}
        onSessionSubagentsChange={
          streamingJsonSessionIds.has(memberSessionId)
            ? undefined
            : context.onSessionSubagentsChange
        }
      />
    ),
    [sessionsStore, streamingJsonSessionIds],
  );

  return {
    canRerunReviewWorkflow,
    renderTeamCollabContent,
    renderMemberTabContent,
    memberTabsBySessionId,
    ...topbarGateHandlers,
    handlePromoteToWorkflow,
    dialogsNode,
  };
}
