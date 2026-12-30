import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { useI18n } from "../../../shared/i18n/i18n";
import type { AgentSessionListItem } from "../agent-session-commands";
import type { ExecutionAttentionContext } from "../single-window/execution-attention";
import type { ExecutionDisplayMeta } from "../single-window/execution-card-model";
import {
  isSessionInProjectScope,
  type SingleWindowProjectScope,
} from "../single-window/single-window-session-grouping";
import type { PromoteTargetIssueOption } from "./promote-to-workflow-dialog";
import { useWorkflowBridgeActions } from "./use-workflow-bridge-actions";
import { useWorkflowCompletionAttention } from "./use-workflow-completion-attention";
import { useWorkflowRunsWorkbench } from "./use-workflow-runs-workbench";
import { createReadSyntheticIdsStore } from "./workflow-bridge-stores";
import { isSyntheticWorkflowSessionId } from "./workflow-run-projection";

export interface UseSingleWindowWorkflowBridgeOptions {
  projects: readonly { id: number; hiddenInAll?: boolean }[];
  allSessions: AgentSessionListItem[];
  selectedSessionId: number | null;
  activeView: string;
  isDraftActive: boolean;
  projectScope: SingleWindowProjectScope;
  unreadAttentionSessionIds: ReadonlySet<number>;
  attentionBadgeCount: number;
  attentionContext?: ExecutionAttentionContext;
  pendingPermissionSessionIds?: ReadonlySet<number>;
  externalExecutionMetaBySessionId?: Readonly<
    Record<number, ExecutionDisplayMeta>
  >;
  setSelectedSessionId: (sessionId: number | null) => void;
  onSelectRealSession: (session: AgentSessionListItem) => void;
  onOpenRealSessionById: (sessionId: number) => Promise<void>;
  onActivateSessionsView: () => void;
  onClearDraftSession?: () => void;
  onResetProjectScopeToAll?: () => void;
  onTouchProjectMru: (projectId: number) => void;
  refreshSessions: () => Promise<AgentSessionListItem[]>;
  loadLocalIssues: (projectId: number) => Promise<PromoteTargetIssueOption[]>;
  onNoticeError: (message: string) => void;
}

/**
 * 封装单窗口工作台与工作流运行态总桥接：单卡归并、非 AI 首节点 `-run.id`
 * 选中与迁移、待确认角标同步、成员保活 Tab 与工作流动作/弹窗拼装。
 */
export function useSingleWindowWorkflowBridge({
  projects,
  allSessions,
  selectedSessionId,
  activeView,
  isDraftActive,
  projectScope,
  unreadAttentionSessionIds,
  attentionBadgeCount,
  attentionContext,
  pendingPermissionSessionIds,
  externalExecutionMetaBySessionId,
  setSelectedSessionId,
  onSelectRealSession,
  onOpenRealSessionById,
  onActivateSessionsView,
  onClearDraftSession,
  onResetProjectScopeToAll,
  onTouchProjectMru,
  refreshSessions,
  loadLocalIssues,
  onNoticeError,
}: UseSingleWindowWorkflowBridgeOptions) {
  const { t } = useI18n();
  const projectScopeRef = useRef(projectScope);
  useLayoutEffect(() => {
    projectScopeRef.current = projectScope;
  }, [projectScope]);
  const hiddenProjectIds = useMemo(
    () => new Set(projects.filter((p) => p.hiddenInAll).map((p) => p.id)),
    [projects],
  );
  const [syntheticSelectedId, setSyntheticSelectedId] = useState<number | null>(
    null,
  );
  const [readSyntheticStore] = useState(() => createReadSyntheticIdsStore());
  const readSyntheticIds = useSyncExternalStore(
    readSyntheticStore.subscribe,
    readSyntheticStore.getSnapshot,
    readSyntheticStore.getSnapshot,
  );
  const memberTabSeqRef = useRef(0);
  const [requestedMemberTab, setRequestedMemberTab] = useState<{
    displaySessionId: number;
    memberSessionId: number;
    seq: number;
  } | null>(null);
  const effectiveSelectedSessionId = isDraftActive
    ? null
    : (syntheticSelectedId ?? selectedSessionId);
  const handleSelectSessionId = useCallback(
    (nextId: number | null) => {
      const syn = isSyntheticWorkflowSessionId(nextId);
      setSyntheticSelectedId(syn ? nextId : null);
      setSelectedSessionId(syn ? null : nextId);
    },
    [setSelectedSessionId],
  );

  const wf = useWorkflowRunsWorkbench({
    sessions: allSessions,
    selectedSessionId: effectiveSelectedSessionId,
    onSelectSessionId: handleSelectSessionId,
    pendingPermissionSessionIds,
  });

  const {
    externalWaitingConfirmSessionIds,
    hiddenSessionIds,
    projectedSessions,
    runsByDisplaySessionId,
    openMemberSessionIdsByRunId,
    openMemberTab,
    closeMemberTab,
    refreshRuns,
    resolveDisplaySessionId,
  } = wf;
  const runsByDisplaySessionIdRef = useRef(runsByDisplaySessionId);
  useLayoutEffect(() => {
    runsByDisplaySessionIdRef.current = runsByDisplaySessionId;
  }, [runsByDisplaySessionId]);
  const focusedSessionId =
    activeView === "sessions" && !isDraftActive
      ? effectiveSelectedSessionId
      : null;
  const focusedSyntheticId = isSyntheticWorkflowSessionId(focusedSessionId)
    ? focusedSessionId
    : null;
  const completionAttention = useWorkflowCompletionAttention({
    runsByDisplaySessionId,
    projectedSessions,
    allSessions,
    focusedSessionId,
  });
  const {
    completedSoftTriggerSessionIds,
    softUnreadSyntheticIds,
    acknowledgeCompleted,
  } = completionAttention;

  useLayoutEffect(() => {
    readSyntheticStore.sync(
      externalWaitingConfirmSessionIds,
      focusedSyntheticId,
    );
  }, [
    externalWaitingConfirmSessionIds,
    focusedSyntheticId,
    readSyntheticStore,
  ]);

  const waitingSyntheticSessions = useMemo(
    () =>
      projectedSessions.filter(
        (s) =>
          isSyntheticWorkflowSessionId(s.sessionId) &&
          externalWaitingConfirmSessionIds.has(s.sessionId),
      ),
    [externalWaitingConfirmSessionIds, projectedSessions],
  );

  const unreadSyntheticSessions = useMemo(
    () =>
      waitingSyntheticSessions.filter(
        (s) =>
          !readSyntheticIds.has(s.sessionId) &&
          s.sessionId !== focusedSyntheticId,
      ),
    [focusedSyntheticId, readSyntheticIds, waitingSyntheticSessions],
  );

  const mergedUnreadAttentionSessionIds = useMemo(() => {
    if (
      unreadSyntheticSessions.length === 0 &&
      softUnreadSyntheticIds.size === 0
    ) {
      return unreadAttentionSessionIds;
    }
    return new Set([
      ...unreadAttentionSessionIds,
      ...unreadSyntheticSessions.map((s) => s.sessionId),
      ...softUnreadSyntheticIds,
    ]);
  }, [
    softUnreadSyntheticIds,
    unreadAttentionSessionIds,
    unreadSyntheticSessions,
  ]);

  const mergedAttentionContext = useMemo<
    ExecutionAttentionContext | undefined
  >(() => {
    if (!attentionContext || softUnreadSyntheticIds.size === 0) {
      return attentionContext;
    }
    return {
      ...attentionContext,
      unreadSoftConfirmSessionIds: new Set([
        ...(attentionContext.unreadSoftConfirmSessionIds ?? []),
        ...softUnreadSyntheticIds,
      ]),
    };
  }, [attentionContext, softUnreadSyntheticIds]);

  const mergedAttentionBadgeCount = useMemo(() => {
    const scopedSyntheticIds = new Set<number>();
    for (const session of projectedSessions) {
      if (!isSyntheticWorkflowSessionId(session.sessionId)) {
        continue;
      }
      const isBadgeTarget =
        externalWaitingConfirmSessionIds.has(session.sessionId) ||
        softUnreadSyntheticIds.has(session.sessionId);
      if (
        isBadgeTarget &&
        isSessionInProjectScope(session, projectScope) &&
        !(projectScope === "all" && hiddenProjectIds.has(session.projectId))
      ) {
        scopedSyntheticIds.add(session.sessionId);
      }
    }
    return attentionBadgeCount + scopedSyntheticIds.size;
  }, [
    attentionBadgeCount,
    externalWaitingConfirmSessionIds,
    hiddenProjectIds,
    projectScope,
    projectedSessions,
    softUnreadSyntheticIds,
  ]);

  const executionMetaBySessionId = useMemo(() => {
    if (
      !externalExecutionMetaBySessionId ||
      Object.keys(externalExecutionMetaBySessionId).length === 0
    ) {
      return wf.executionMetaBySessionId;
    }
    return {
      ...wf.executionMetaBySessionId,
      ...externalExecutionMetaBySessionId,
    };
  }, [externalExecutionMetaBySessionId, wf.executionMetaBySessionId]);
  const sessionsById = useMemo(
    () => new Map(allSessions.map((s) => [s.sessionId, s])),
    [allSessions],
  );
  const effectiveSelectedSession = useMemo(() => {
    const matched =
      effectiveSelectedSessionId === null
        ? null
        : (projectedSessions.find(
            (s) => s.sessionId === effectiveSelectedSessionId,
          ) ?? null);
    return matched && isSessionInProjectScope(matched, projectScope)
      ? matched
      : null;
  }, [effectiveSelectedSessionId, projectScope, projectedSessions]);

  const requestActivateMemberTab = useCallback(
    (displaySessionId: number, memberSessionId: number) => {
      memberTabSeqRef.current += 1;
      setRequestedMemberTab({
        displaySessionId,
        memberSessionId,
        seq: memberTabSeqRef.current,
      });
    },
    [],
  );

  const handleOpenMemberTab = useCallback(
    (displaySessionId: number, memberSessionId: number) => {
      const detail = runsByDisplaySessionIdRef.current[displaySessionId];
      if (!detail) return;
      openMemberTab(detail.run.id, memberSessionId);
      requestActivateMemberTab(displaySessionId, memberSessionId);
    },
    [openMemberTab, requestActivateMemberTab],
  );

  const handleCloseMemberTab = useCallback(
    (displaySessionId: number, memberSessionId: number) => {
      const detail = runsByDisplaySessionIdRef.current[displaySessionId];
      if (detail) closeMemberTab(detail.run.id, memberSessionId);
    },
    [closeMemberTab],
  );

  const handleSelectSession = useCallback(
    (session: AgentSessionListItem) => {
      acknowledgeCompleted(session.sessionId);
      if (!isSyntheticWorkflowSessionId(session.sessionId)) {
        setSyntheticSelectedId(null);
        onSelectRealSession(session);
        return;
      }
      setSyntheticSelectedId(session.sessionId);
      setSelectedSessionId(null);
      readSyntheticStore.markRead(session.sessionId);
      onTouchProjectMru(session.projectId);
      onActivateSessionsView();
    },
    [
      acknowledgeCompleted,
      onActivateSessionsView,
      onSelectRealSession,
      onTouchProjectMru,
      readSyntheticStore,
      setSelectedSessionId,
    ],
  );

  const handleOpenSessionById = useCallback(
    async (targetSessionId: number) => {
      const { displaySessionId, runId, memberSessionIdToOpen } =
        resolveDisplaySessionId(targetSessionId);
      if (runId !== null && memberSessionIdToOpen !== null) {
        openMemberTab(runId, memberSessionIdToOpen);
        requestActivateMemberTab(displaySessionId, memberSessionIdToOpen);
      }
      if (isSyntheticWorkflowSessionId(displaySessionId)) {
        let detail = runsByDisplaySessionIdRef.current[displaySessionId];
        if (!detail) {
          const refreshedRuns = await refreshRuns();
          const matchedRun = refreshedRuns.find(
            (item) => item.run.id === -displaySessionId,
          );
          if (matchedRun) {
            if (matchedRun.run.anchorSessionId != null) {
              setSyntheticSelectedId(null);
              acknowledgeCompleted(matchedRun.run.anchorSessionId);
              await onOpenRealSessionById(matchedRun.run.anchorSessionId);
              return;
            }
            detail = matchedRun;
          }
        } else {
          void refreshRuns();
        }
        if (!detail) {
          onNoticeError(
            t("singleWindow.openSessionNotFound", {
              sessionId: displaySessionId,
            }),
          );
          return;
        }
        onClearDraftSession?.();
        if (
          projectScopeRef.current !== "all" &&
          projectScopeRef.current !== detail.run.projectId
        ) {
          projectScopeRef.current = "all";
          onResetProjectScopeToAll?.();
        }
        setSyntheticSelectedId(displaySessionId);
        setSelectedSessionId(null);
        readSyntheticStore.markRead(displaySessionId);
        acknowledgeCompleted(displaySessionId);
        onTouchProjectMru(detail.run.projectId);
        onActivateSessionsView();
        return;
      }
      acknowledgeCompleted(displaySessionId);
      setSyntheticSelectedId(null);
      await onOpenRealSessionById(displaySessionId);
    },
    [
      acknowledgeCompleted,
      onActivateSessionsView,
      onClearDraftSession,
      onNoticeError,
      onOpenRealSessionById,
      onResetProjectScopeToAll,
      onTouchProjectMru,
      openMemberTab,
      readSyntheticStore,
      refreshRuns,
      requestActivateMemberTab,
      resolveDisplaySessionId,
      setSelectedSessionId,
      t,
    ],
  );

  const paneSessions = useMemo(() => {
    const syn = projectedSessions.filter((s) =>
      isSyntheticWorkflowSessionId(s.sessionId),
    );
    return syn.length > 0 ? [...syn, ...allSessions] : allSessions;
  }, [allSessions, projectedSessions]);

  const actions = useWorkflowBridgeActions({
    runsByDisplaySessionId,
    openMemberSessionIdsByRunId,
    sessionsById,
    selectedDisplaySessionId: effectiveSelectedSession?.sessionId ?? null,
    externalWaitingConfirmSessionIds,
    onOpenMemberTab: handleOpenMemberTab,
    onSelectSessionId: handleSelectSessionId,
    onActivateSessionsView,
    refreshRuns,
    refreshSessions,
    loadLocalIssues,
    onNoticeError,
  });

  const activeWorkflowRunId =
    activeView === "sessions" && effectiveSelectedSession !== null
      ? (runsByDisplaySessionId[effectiveSelectedSession.sessionId]?.run.id ??
        null)
      : null;

  return {
    runs: wf.runs,
    activeWorkflowRunId,
    projectedSessions,
    hiddenSessionIds,
    runsByDisplaySessionId,
    resolveDisplaySessionId,
    executionMetaBySessionId,
    externalWaitingConfirmSessionIds,
    completedSoftTriggerSessionIds,
    softUnreadSyntheticIds,
    attentionContext: mergedAttentionContext,
    unreadAttentionSessionIds: mergedUnreadAttentionSessionIds,
    attentionBadgeCount: mergedAttentionBadgeCount,
    effectiveSelectedSessionId,
    effectiveSelectedSession,
    acknowledgeCompleted,
    handleSelectSession,
    handleOpenSessionById,
    sessionsPaneProps: {
      allSessions: paneSessions,
      selectedSession: effectiveSelectedSession,
      executionMetaBySessionId,
      renderTeamCollabContent: actions.renderTeamCollabContent,
      renderMemberTabContent: actions.renderMemberTabContent,
      memberTabsBySessionId: actions.memberTabsBySessionId,
      teamMembersBySessionId: wf.teamMembersBySessionId,
      canRerunReviewWorkflow: actions.canRerunReviewWorkflow,
      requestedMemberTab,
      onSelectSession: handleSelectSessionId,
      onPromoteToWorkflow: actions.handlePromoteToWorkflow,
      onApproveTeamGate: actions.handleApproveTeamGate,
      onRetryTeamGate: actions.handleRetryTeamGate,
      onRerunTeamNote: actions.handleRerunTeamNote,
      onSkipFailedTeamGate: actions.handleSkipFailedTeamGate,
      onCancelWorkflow: actions.handleCancelWorkflow,
      onRerunTeamUpstream: actions.handleRerunTeamUpstream,
      onRerunReviewWorkflow: actions.handleRerunReviewWorkflow,
      onOpenMemberTab: handleOpenMemberTab,
      onCloseMemberTab: handleCloseMemberTab,
    },
    dialogsNode: actions.dialogsNode,
  };
}
