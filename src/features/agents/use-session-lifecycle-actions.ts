import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";

import type { useAlertDialog } from "@/components/ui/use-alert-dialog";
import type { useConfirmDialog } from "@/components/ui/use-confirm-dialog";
import type { useI18n } from "../../shared/i18n/i18n";
import type { DirtyWorkspaceOption } from "../../shared/issues/completion-flow-shared";
import type { CompletionProgressDialogProps } from "../../shared/issues/completion-progress-dialog";
import type { DeleteProgressDialogProps } from "../../shared/issues/delete-progress-dialog";
import { isTerminalIssueStatus } from "../../shared/issues/issue-stages";
import type { AgentSessionListItem } from "./agent-session-commands";
import { isSessionCompleted } from "./agent-session-completed";
import { cleanupAndCloseCompletedSessionView } from "./close-completed-session-view";
import type { LinkedSessionIssue } from "./session-pane/agents-session-pane";
import { useAgentSessionCompletionFlow } from "./use-agent-session-completion-flow";
import { useLinkedIssueBacklogReturn } from "./use-linked-issue-backlog-return";
import { useLinkedIssueSessionDelete } from "./use-linked-issue-session-delete";
import {
  useStandaloneSessionCompletion,
  type StandaloneWorktreeConfirmState,
} from "./use-standalone-session-completion";

type Messages = ReturnType<typeof useI18n>["messages"];
type Translate = ReturnType<typeof useI18n>["t"];
type Locale = ReturnType<typeof useI18n>["locale"];
type Confirm = ReturnType<typeof useConfirmDialog>["confirm"];
type ShowAlert = ReturnType<typeof useAlertDialog>["showAlert"];

export interface SessionLifecycleDialogProps {
  isCompletionLoadingDialogOpen: boolean;
  issueCompletionProgress: CompletionProgressDialogProps;
  standaloneCompletionProgress: CompletionProgressDialogProps;
  deleteProgress: DeleteProgressDialogProps;
  onDismissCompletionLoadingDialog: () => void;
  isMergePromptOpen: boolean;
  isSubmittingMergePrompt: boolean;
  onCloseMergePrompt: () => void;
  onConfirmMergePrompt: () => void;
  worktreeConfirmDialog: StandaloneWorktreeConfirmState | null;
  onConfirmWorktreeComplete: () => void;
  onCancelWorktreeComplete: () => void;
  deleteTargetLinkedSession: AgentSessionListItem | null;
  onDeleteLinkedOpenChange: (open: boolean) => void;
  onConfirmDeleteLinked: (syncDeleteHost: boolean) => void;
}

export interface UseSessionLifecycleActionsOptions {
  projectId: number;
  locale: Locale;
  messages: Messages;
  t: Translate;
  allSessions: AgentSessionListItem[];
  setAllSessions: Dispatch<SetStateAction<AgentSessionListItem[]>>;
  refreshSessions: () => Promise<AgentSessionListItem[]>;
  selectedSession: AgentSessionListItem | null;
  linkedIssue: LinkedSessionIssue | null;
  currentSessionId: number | null;
  confirm: Confirm;
  showAlert: ShowAlert;
  showCommandErrorAlert: (error: unknown) => void;
  setIsTransitionMenuOpen: Dispatch<SetStateAction<boolean>>;
  isDeletingStandaloneSession: boolean;
  standaloneDeleteProgress?: DeleteProgressDialogProps;
  reviewedIssueIdsRef: MutableRefObject<Set<number>>;
  completedIssueIdsRef: MutableRefObject<Set<number>>;
  closedSessionIdsRef: MutableRefObject<Set<number>>;
  clearShellTerminalsForSession: (sessionId: number) => void;
  clearToolTabsForSession: (sessionId: number) => void;
  clearSubagentsForSession: (sessionId: number) => void;
  removeCachedSession: (sessionId: number) => void;
  resolveProjectIdForSession?: (sessionId: number) => number | undefined;
  useRefreshSessionsOnAttention?: boolean;
  onSelectSessionAfterCompletion?: (sessionId: number | null) => void;
  onSelectSessionAfterLinkedDelete?: (sessionId: number | null) => void;
  resolveNextSelectedSessionIdAfterLinkedDelete?: (
    refreshedSessions: AgentSessionListItem[],
    deletedSessionId: number,
  ) => number | null;
  onLinkedIssueDeleted?: (projectId: number, issueId: number) => void;
  onLinkedIssueReturnedToBacklog?: (
    projectId: number,
    issueId: number,
    errorMessage?: string | null,
  ) => void;
  onWorkflowMergeConflictDispatched?: (displaySessionId: number) => void;
}

/**
 * 统一编排 Session 页面关联 Issue 流转/完成、独立 Session 完成流与关联 Issue 删除，
 * 合并 DirtyWorkspaceDialog、LoadingDialog 与 MergePromptDialog 状态供单窗口与双行容器共用。
 */
export function useSessionLifecycleActions({
  projectId,
  locale,
  messages,
  t,
  allSessions,
  setAllSessions,
  refreshSessions,
  selectedSession,
  linkedIssue,
  currentSessionId,
  confirm,
  showAlert,
  showCommandErrorAlert,
  setIsTransitionMenuOpen,
  isDeletingStandaloneSession,
  standaloneDeleteProgress,
  reviewedIssueIdsRef,
  completedIssueIdsRef,
  closedSessionIdsRef,
  clearShellTerminalsForSession,
  clearToolTabsForSession,
  clearSubagentsForSession,
  removeCachedSession,
  resolveProjectIdForSession,
  useRefreshSessionsOnAttention = false,
  onSelectSessionAfterCompletion,
  onSelectSessionAfterLinkedDelete,
  resolveNextSelectedSessionIdAfterLinkedDelete,
  onLinkedIssueDeleted,
  onLinkedIssueReturnedToBacklog,
  onWorkflowMergeConflictDispatched,
}: UseSessionLifecycleActionsOptions) {
  // 切换会话或同一 sessionId 经异步刷新变为终态（completed/cancelled 或独立归档）时，立即同步收起受控顶栏菜单。
  const menuResetKey = `${currentSessionId ?? ""}:${
    isSessionCompleted(selectedSession) ||
    isTerminalIssueStatus(selectedSession?.issueStatus)
  }`;
  const [prevMenuResetKey, setPrevMenuResetKey] = useState(menuResetKey);
  if (menuResetKey !== prevMenuResetKey) {
    setPrevMenuResetKey(menuResetKey);
    setIsTransitionMenuOpen(false);
  }

  const linkedIssueDelete = useLinkedIssueSessionDelete({
    selectedSession,
    currentSessionId,
    setAllSessions,
    refreshSessions,
    setIsTransitionMenuOpen,
    showCommandErrorAlert,
    messages,
    clearToolTabsForSession,
    clearSubagentsForSession,
    removeCachedSession,
    onSelectSession: onSelectSessionAfterLinkedDelete,
    resolveNextSelectedSessionId: resolveNextSelectedSessionIdAfterLinkedDelete,
    onLinkedIssueDeleted,
  });

  const linkedIssueBacklogReturn = useLinkedIssueBacklogReturn({
    projectId,
    messages,
    t,
    allSessions,
    setAllSessions,
    refreshSessions,
    selectedSession,
    currentSessionId,
    confirm,
    showCommandErrorAlert,
    setIsTransitionMenuOpen,
    reviewedIssueIdsRef,
    completedIssueIdsRef,
    closedSessionIdsRef,
    clearShellTerminalsForSession,
    clearToolTabsForSession,
    clearSubagentsForSession,
    removeCachedSession,
    resolveProjectIdForSession,
    onSelectSession: onSelectSessionAfterLinkedDelete,
    onLinkedIssueReturnedToBacklog,
  });

  const isDeletingAnySession =
    isDeletingStandaloneSession || linkedIssueDelete.isDeletingLinkedIssue;

  const currentSessionIdRef = useRef<number | null>(currentSessionId);
  useEffect(() => {
    currentSessionIdRef.current = currentSessionId;
  }, [currentSessionId]);

  const handleSessionCompleted = useCallback(
    (completedSessionId: number) => {
      const targetProjectId =
        resolveProjectIdForSession?.(completedSessionId) ?? projectId;
      cleanupAndCloseCompletedSessionView({
        projectId: targetProjectId,
        completedSessionId,
        currentSessionIdRef,
        clearShellTerminalsForSession,
        clearToolTabsForSession,
        clearSubagentsForSession,
        removeCachedSession,
        onSelectSession: onSelectSessionAfterCompletion,
      });
    },
    [
      clearShellTerminalsForSession,
      clearSubagentsForSession,
      clearToolTabsForSession,
      onSelectSessionAfterCompletion,
      projectId,
      removeCachedSession,
      resolveProjectIdForSession,
    ],
  );

  const issueCompletion = useAgentSessionCompletionFlow({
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
    isDeletingSession: isDeletingAnySession,
    reviewedIssueIdsRef,
    completedIssueIdsRef,
    closedSessionIdsRef,
    resolveProjectIdForSession,
    useRefreshSessionsOnAttention,
    onSessionCompleted: handleSessionCompleted,
    onWorkflowMergeConflictDispatched,
    onReturnToBacklog: linkedIssueBacklogReturn.handleReturnToBacklog,
    isReturningToBacklog: linkedIssueBacklogReturn.isReturningToBacklog,
  });

  const standaloneCompletion = useStandaloneSessionCompletion({
    locale,
    messages,
    t,
    confirm,
    setAllSessions,
    refreshSessions,
    showCommandErrorAlert,
    setIsTransitionMenuOpen,
    closedSessionIdsRef,
    resolveProjectIdForSession,
    onSessionCompleted: handleSessionCompleted,
  });

  const dirtyWorkspaceDialog =
    standaloneCompletion.dirtyWorkspaceDialog ??
    issueCompletion.dirtyWorkspaceDialog;

  function resolveDirtyWorkspaceDecision(
    decision: DirtyWorkspaceOption,
    branchName: string | null,
  ) {
    if (standaloneCompletion.dirtyWorkspaceDialog !== null) {
      standaloneCompletion.resolveDirtyWorkspaceDecision(decision, branchName);
      return;
    }
    issueCompletion.resolveDirtyWorkspaceDecision(decision, branchName);
  }

  const isCompletionLoadingDialogOpen =
    issueCompletion.isCompletionLoadingDialogOpen ||
    standaloneCompletion.isCompletionLoadingDialogOpen;

  function dismissCompletionLoadingDialog() {
    if (issueCompletion.isCompletionLoadingDialogOpen) {
      issueCompletion.dismissCompletionProgress();
    }
    if (standaloneCompletion.isCompletionLoadingDialogOpen) {
      standaloneCompletion.dismissStandaloneProgress();
    }
  }

  const isStandaloneMergePromptActive =
    standaloneCompletion.mergePromptSessionId !== null;
  const isMergePromptOpen =
    isStandaloneMergePromptActive || issueCompletion.isMergePromptOpen;
  const isSubmittingMergePrompt = isStandaloneMergePromptActive
    ? standaloneCompletion.isSubmittingMergePrompt
    : issueCompletion.isSubmittingMergePrompt;

  function handleConfirmMergePrompt() {
    if (isStandaloneMergePromptActive) {
      void standaloneCompletion.handleConfirmMergePrompt();
      return;
    }
    void issueCompletion.handleConfirmMergePrompt();
  }

  function handleCloseMergePrompt() {
    if (isStandaloneMergePromptActive) {
      standaloneCompletion.handleCloseMergePrompt();
      return;
    }
    issueCompletion.handleCloseMergePrompt();
  }

  function handleCompleteStandaloneSession() {
    void standaloneCompletion.requestStandaloneCompletion(selectedSession);
  }

  const isTransitionPending =
    issueCompletion.isTransitionPending ||
    standaloneCompletion.isCompletingStandalone ||
    linkedIssueDelete.isDeletingLinkedIssue;

  const deleteProgress = standaloneDeleteProgress?.open
    ? standaloneDeleteProgress
    : linkedIssueDelete.deleteProgressDialogProps;

  const dialogProps: SessionLifecycleDialogProps = {
    isCompletionLoadingDialogOpen,
    issueCompletionProgress: issueCompletion.issueCompletionProgress,
    standaloneCompletionProgress:
      standaloneCompletion.standaloneCompletionProgress,
    deleteProgress,
    onDismissCompletionLoadingDialog: dismissCompletionLoadingDialog,
    isMergePromptOpen,
    isSubmittingMergePrompt,
    onCloseMergePrompt: handleCloseMergePrompt,
    onConfirmMergePrompt: handleConfirmMergePrompt,
    worktreeConfirmDialog: standaloneCompletion.worktreeConfirmDialog,
    onConfirmWorktreeComplete: standaloneCompletion.confirmWorktreeComplete,
    onCancelWorktreeComplete: standaloneCompletion.cancelWorktreeComplete,
    deleteTargetLinkedSession: linkedIssueDelete.deleteTargetLinkedSession,
    onDeleteLinkedOpenChange: (nextOpen) => {
      if (!nextOpen) {
        linkedIssueDelete.setDeleteTargetLinkedSession(null);
      }
    },
    onConfirmDeleteLinked: (syncDeleteHost) => {
      if (linkedIssueDelete.deleteTargetLinkedSession) {
        void linkedIssueDelete.executeDeleteLinkedIssue(
          linkedIssueDelete.deleteTargetLinkedSession,
          syncDeleteHost,
        );
      }
      linkedIssueDelete.setDeleteTargetLinkedSession(null);
    },
  };

  return {
    isDeletingAnySession,
    isCompletingStandalone: standaloneCompletion.isCompletingStandalone,
    isTransitionPending,
    canRenderTransitionButton: issueCompletion.canRenderTransitionButton,
    canRenderTransitionMenu: issueCompletion.canRenderTransitionMenu,
    transitionButtonLabel: issueCompletion.transitionButtonLabel,
    transitionMenuOptions: issueCompletion.transitionMenuOptions,
    sessionTransitionPhase: issueCompletion.sessionTransitionPhase,
    acknowledgeSessionAttention: issueCompletion.acknowledgeSessionAttention,
    handleTransitionAction: issueCompletion.handleTransitionAction,
    handleTransitionMainAction: issueCompletion.handleTransitionMainAction,
    handleCompleteStandaloneSession,
    dirtyWorkspaceDialog,
    closeoutDialog: issueCompletion.closeoutDialog,
    remoteCloseRetryDialog: issueCompletion.remoteCloseRetryDialog,
    resolveDirtyWorkspaceDecision,
    resolveCloseoutDecision: issueCompletion.resolveCloseoutDecision,
    resolveRemoteCloseRetryDecision:
      issueCompletion.resolveRemoteCloseRetryDecision,
    handleRequestDeleteLinkedIssue:
      linkedIssueDelete.handleRequestDeleteLinkedIssue,
    dialogProps,
  };
}
