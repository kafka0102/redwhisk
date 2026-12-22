import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";

import {
  listAgentSessions,
  setAgentSessionAttention,
  type AgentSessionListItem,
} from "./agent-session-commands";
import {
  applySessionOverlays,
  getSessionTransitionPhase,
} from "./agent-session-overlays";
import type {
  LinkedSessionIssue,
  SessionIssueTransition,
} from "./session-pane/agents-session-pane";
import { markIssueReview } from "../issues/issue-commands";
import type { useI18n } from "../../shared/i18n/i18n";
import type { useAlertDialog } from "@/components/ui/use-alert-dialog";
import type { useConfirmDialog } from "@/components/ui/use-confirm-dialog";
import { useAgentSessionCompletionResolution } from "./use-agent-session-completion-resolution";

type Messages = ReturnType<typeof useI18n>["messages"];
type Translate = ReturnType<typeof useI18n>["t"];
type Locale = ReturnType<typeof useI18n>["locale"];
type Confirm = ReturnType<typeof useConfirmDialog>["confirm"];
type ShowAlert = ReturnType<typeof useAlertDialog>["showAlert"];

interface UseAgentSessionCompletionFlowOptions {
  projectId: number;
  locale: Locale;
  messages: Messages;
  t: Translate;
  allSessions: AgentSessionListItem[];
  setAllSessions: Dispatch<SetStateAction<AgentSessionListItem[]>>;
  refreshSessions: () => Promise<AgentSessionListItem[]>;
  selectedSession: AgentSessionListItem | null;
  linkedIssue: LinkedSessionIssue | null;
  confirm: Confirm;
  showAlert: ShowAlert;
  showCommandErrorAlert: (error: unknown) => void;
  setIsTransitionMenuOpen: Dispatch<SetStateAction<boolean>>;
  isDeletingSession: boolean;
  reviewedIssueIdsRef: MutableRefObject<Set<number>>;
  completedIssueIdsRef: MutableRefObject<Set<number>>;
  closedSessionIdsRef: MutableRefObject<Set<number>>;
  /** 可选：跨项目场景按 sessionId 解析所属 projectId；未传时回退 projectId。 */
  resolveProjectIdForSession?: (sessionId: number) => number | undefined;
  /** 可选：跨项目场景确认 attention 后通过 refreshSessions 刷新全量列表，避免单项目覆盖。 */
  useRefreshSessionsOnAttention?: boolean;
  onSessionCompleted?: (sessionId: number) => void;
  onWorkflowMergeConflictDispatched?: (displaySessionId: number) => void;
  /** 可选：将关联 Issue 退回待办的异步处理函数。 */
  onReturnToBacklog?: () => Promise<void>;
  /** 可选：退回待办流程进行中标记，并入 isTransitionPending。 */
  isReturningToBacklog?: boolean;
}

/**
 * agents-activity 的 issue 完成状态机编排层：attention 确认、mark review、状态转换
 * 入口（review / done）、dirty 三选对话框。完成路径、agent-commit 完成检测、
 * merge-conflict prompt 注入下沉到 useAgentSessionCompletionResolution。列表 state 与
 * 跨簇编排留在容器，经 options 传入；completion dialog 的 JSX 仍在容器。
 */
export function useAgentSessionCompletionFlow({
  projectId,
  locale,
  messages,
  t,
  allSessions,
  setAllSessions,
  refreshSessions,
  selectedSession,
  linkedIssue,
  confirm,
  showAlert,
  showCommandErrorAlert,
  setIsTransitionMenuOpen,
  isDeletingSession,
  reviewedIssueIdsRef,
  completedIssueIdsRef,
  closedSessionIdsRef,
  resolveProjectIdForSession,
  useRefreshSessionsOnAttention = false,
  onSessionCompleted,
  onWorkflowMergeConflictDispatched,
  onReturnToBacklog,
  isReturningToBacklog = false,
}: UseAgentSessionCompletionFlowOptions) {
  const [isUpdatingAttention, setIsUpdatingAttention] = useState(false);
  const [isMarkingReview, setIsMarkingReview] = useState(false);
  const [
    isCompletionLoadingDialogDismissed,
    setIsCompletionLoadingDialogDismissed,
  ] = useState(false);

  const {
    isCompletingClean,
    isDetectingAgentCommitCompletion,
    isSubmittingMergePrompt,
    dirtyWorkspaceDialog,
    closeoutDialog,
    remoteCloseRetryDialog,
    mergePromptSessionId,
    isMergePromptOpen,
    mergePromptContent,
    completeLinkedIssueClean,
    resolveDirtyWorkspaceDecision,
    resolveCloseoutDecision,
    resolveRemoteCloseRetryDecision,
    handleConfirmMergePrompt,
    handleCloseMergePrompt,
  } = useAgentSessionCompletionResolution({
    projectId,
    locale,
    messages,
    t,
    confirm,
    setAllSessions,
    refreshSessions,
    selectedSession,
    linkedIssue,
    showAlert,
    showCommandErrorAlert,
    setIsTransitionMenuOpen,
    reviewedIssueIdsRef,
    completedIssueIdsRef,
    closedSessionIdsRef,
    resolveProjectIdForSession,
    onSessionCompleted,
    onWorkflowMergeConflictDispatched,
  });

  const sessionTransitionPhase = getSessionTransitionPhase(selectedSession);
  const transitionButtonLabel =
    sessionTransitionPhase === "running"
      ? messages.agentsFeature.markReview
      : sessionTransitionPhase === "review"
        ? messages.agentsFeature.markDone
        : null;
  const transitionMenuOptions: Array<{
    action: SessionIssueTransition;
    label: string;
  }> =
    sessionTransitionPhase === "running"
      ? [
          { action: "backlog", label: messages.issues.backlog },
          { action: "review", label: messages.agentsFeature.review },
          { action: "done", label: messages.agentsFeature.done },
        ]
      : sessionTransitionPhase === "review"
        ? [{ action: "backlog", label: messages.issues.backlog }]
        : [];
  const canRenderTransitionButton = transitionButtonLabel !== null;
  const canRenderTransitionMenu =
    sessionTransitionPhase === "running" || sessionTransitionPhase === "review";
  const isTransitionPending =
    isMarkingReview ||
    isCompletingClean ||
    isDetectingAgentCommitCompletion ||
    isSubmittingMergePrompt ||
    isReturningToBacklog ||
    isDeletingSession;
  const isCompletionCheckPending =
    isCompletingClean ||
    isDetectingAgentCommitCompletion ||
    isSubmittingMergePrompt;
  const isCompletionLoadingDialogOpen =
    isCompletionCheckPending &&
    !isCompletionLoadingDialogDismissed &&
    remoteCloseRetryDialog === null;

  const [prevCompletionCheckPending, setPrevCompletionCheckPending] = useState(
    isCompletionCheckPending,
  );
  if (isCompletionCheckPending !== prevCompletionCheckPending) {
    setPrevCompletionCheckPending(isCompletionCheckPending);
    if (!isCompletionCheckPending) {
      setIsCompletionLoadingDialogDismissed(false);
    }
  }

  const attentionContextRef = useRef({
    allSessions,
    isUpdatingAttention,
    projectId,
    resolveProjectIdForSession,
    useRefreshSessionsOnAttention,
    refreshSessions,
    setAllSessions,
    showCommandErrorAlert,
  });
  useEffect(() => {
    attentionContextRef.current = {
      allSessions,
      isUpdatingAttention,
      projectId,
      resolveProjectIdForSession,
      useRefreshSessionsOnAttention,
      refreshSessions,
      setAllSessions,
      showCommandErrorAlert,
    };
  });

  const acknowledgeSessionAttention = useCallback(
    async (sessionId: number) => {
      const ctx = attentionContextRef.current;
      const targetSession = ctx.allSessions.find(
        (session) => session.sessionId === sessionId,
      );
      if (targetSession == null || targetSession.status !== "running") {
        return;
      }

      if (targetSession.attention === "requested") {
        if (ctx.isUpdatingAttention) {
          return;
        }

        setIsUpdatingAttention(true);

        try {
          const targetProjectId =
            ctx.resolveProjectIdForSession?.(sessionId) ?? ctx.projectId;
          await setAgentSessionAttention({
            projectId: targetProjectId,
            sessionId,
            attention: "none",
          });
          if (ctx.useRefreshSessionsOnAttention) {
            await ctx.refreshSessions();
          } else {
            const response = await listAgentSessions(ctx.projectId);
            const nextSessions = applySessionOverlays(
              response.sessions,
              reviewedIssueIdsRef.current,
              completedIssueIdsRef.current,
              closedSessionIdsRef.current,
            );
            ctx.setAllSessions(nextSessions);
          }
        } catch (error) {
          ctx.showCommandErrorAlert(error);
        } finally {
          setIsUpdatingAttention(false);
        }

        return;
      }
    },
    [closedSessionIdsRef, completedIssueIdsRef, reviewedIssueIdsRef],
  );

  async function markLinkedIssueReview(
    issue: LinkedSessionIssue,
  ): Promise<AgentSessionListItem[] | null> {
    setIsTransitionMenuOpen(false);
    setIsMarkingReview(true);

    let reviewedIssueId: number | null = null;

    try {
      const targetProjectId =
        (selectedSession
          ? resolveProjectIdForSession?.(selectedSession.sessionId)
          : undefined) ?? projectId;
      const reviewedIssue = await markIssueReview({
        projectId: targetProjectId,
        issueId: issue.issueId,
      });
      reviewedIssueId = reviewedIssue.id;
      reviewedIssueIdsRef.current.add(reviewedIssue.id);
      setAllSessions((currentSessions) =>
        currentSessions.map((session) =>
          session.issueId === reviewedIssue.id
            ? {
                ...session,
                issueStatus: reviewedIssue.status,
                lastActiveAt: Math.max(
                  session.lastActiveAt,
                  reviewedIssue.updatedAt,
                ),
              }
            : session,
        ),
      );
    } catch (error) {
      showCommandErrorAlert(error);
      try {
        await refreshSessions();
      } catch {
        // Keep the command failure visible; future session events can retry refresh.
      }
    } finally {
      if (reviewedIssueId == null) {
        setIsMarkingReview(false);
      }
    }

    if (reviewedIssueId == null) {
      return null;
    }

    try {
      return await refreshSessions();
    } catch (error) {
      showCommandErrorAlert(error);
      return null;
    } finally {
      setIsMarkingReview(false);
    }
  }

  async function handleMarkReview() {
    if (!linkedIssue) {
      return;
    }

    await markLinkedIssueReview(linkedIssue);
  }

  async function handleMarkDone() {
    if (!linkedIssue || !selectedSession) {
      return;
    }

    const currentSession =
      allSessions.find(
        (session: AgentSessionListItem) =>
          session.sessionId === selectedSession.sessionId,
      ) ?? selectedSession;

    // 打开 / 关闭 session 均统一进入 complete_issue_flow；
    // dirty 时由 requestDirtyDecision 弹出三选对话框。
    await completeLinkedIssueClean(linkedIssue, currentSession);
  }

  async function handleTransitionAction(action: SessionIssueTransition) {
    if (action === "backlog") {
      await onReturnToBacklog?.();
      return;
    }

    if (action === "review") {
      await handleMarkReview();
      return;
    }

    await handleMarkDone();
  }

  // 直接点击状态转换主按钮（非下拉菜单）时走此入口：
  // - 「待验收」：仅当前 Session 仍有进行中轮次（isTurnRunning）时二次确认；
  //   轮次已结束（agent 空闲等待）或 session 已关闭则直接标记。
  //   注意：session.status === "running" 对所有未关闭 session 均成立，
  //   不能据此判断 agent 是否正在执行，须用 isTurnRunning。
  // - 「完成」：直接执行。
  // 下拉菜单选项仍走 handleTransitionAction，不弹确认。
  async function handleTransitionMainAction(action: SessionIssueTransition) {
    setIsTransitionMenuOpen(false);

    if (action === "review") {
      const currentSession = selectedSession
        ? (allSessions.find(
            (session: AgentSessionListItem) =>
              session.sessionId === selectedSession.sessionId,
          ) ?? selectedSession)
        : null;
      const isTurnRunning =
        currentSession?.status === "running" &&
        currentSession.isTurnRunning === true;

      if (isTurnRunning) {
        const confirmed = await confirm({
          cancelLabel: messages.agentsFeature.confirmMarkReviewNo,
          confirmLabel: messages.agentsFeature.confirmMarkReviewYes,
          message: messages.agentsFeature.confirmMarkReview,
        });
        if (!confirmed) {
          return;
        }
      }
    }

    await handleTransitionAction(action);
  }

  return {
    isUpdatingAttention,
    isMarkingReview,
    isCompletionLoadingDialogDismissed,
    setIsCompletionLoadingDialogDismissed,
    dirtyWorkspaceDialog,
    closeoutDialog,
    remoteCloseRetryDialog,
    mergePromptSessionId,
    isMergePromptOpen,
    mergePromptContent,
    isSubmittingMergePrompt,
    sessionTransitionPhase,
    transitionButtonLabel,
    transitionMenuOptions,
    canRenderTransitionButton,
    canRenderTransitionMenu,
    isTransitionPending,
    isCompletionLoadingDialogOpen,
    acknowledgeSessionAttention,
    handleMarkReview,
    handleMarkDone,
    handleTransitionAction,
    handleTransitionMainAction,
    resolveDirtyWorkspaceDecision,
    resolveCloseoutDecision,
    resolveRemoteCloseRetryDecision,
    handleConfirmMergePrompt,
    handleCloseMergePrompt,
  };
}
