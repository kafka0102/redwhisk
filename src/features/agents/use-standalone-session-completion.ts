import {
  useCallback,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";

import type { useConfirmDialog } from "@/components/ui/use-confirm-dialog";
import type { useI18n } from "../../shared/i18n/i18n";
import {
  buildWorktreeMergeConflictPrompt,
  CompletionCancelledError,
  CompletionFlowBlockedError,
  WorktreeMergeConflictError,
  type DirtyWorkspaceDecisionResolver,
  type DirtyWorkspaceDialogState,
  type WorktreeMergeConflictSessionDetail,
} from "../../shared/issues/completion-flow-shared";
import { toast } from "../../shared/toast";
import type { AgentSessionListItem } from "./agent-session-commands";
import { injectSessionPromptWithResume } from "./inject-session-prompt-with-resume";
import { runStandaloneCompletionFlow } from "./standalone-completion-client";
import type {
  CompleteStandaloneAgentSessionResult,
  StandaloneDirtyWorkspaceOption,
} from "./standalone-session-complete-commands";

type Messages = ReturnType<typeof useI18n>["messages"];
type Translate = ReturnType<typeof useI18n>["t"];
type Locale = ReturnType<typeof useI18n>["locale"];
type Confirm = ReturnType<typeof useConfirmDialog>["confirm"];

export interface StandaloneWorktreeConfirmState {
  sessionId: number;
  workspaceBranch: string | null;
  targetBranch: string | null;
}

interface UseStandaloneSessionCompletionOptions {
  locale: Locale;
  messages: Messages;
  t: Translate;
  confirm: Confirm;
  setAllSessions: Dispatch<SetStateAction<AgentSessionListItem[]>>;
  refreshSessions: () => Promise<AgentSessionListItem[]>;
  showCommandErrorAlert: (error: unknown) => void;
  setIsTransitionMenuOpen?: Dispatch<SetStateAction<boolean>>;
  closedSessionIdsRef?: MutableRefObject<Set<number>>;
  resolveProjectIdForSession?: (sessionId: number) => number | undefined;
  onSessionCompleted?: (sessionId: number) => void;
}

/**
 * 独立 Session 完成流程适配层：
 * - 无 Worktree：不弹窗，直接走独立归档完成；
 * - 有 Worktree：先弹分支确认窗，确认后再驱动多轮完成、dirty 三选、auto-commit 与合并冲突注入。
 */
export function useStandaloneSessionCompletion({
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
  onSessionCompleted,
}: UseStandaloneSessionCompletionOptions) {
  const [isCompletingStandalone, setIsCompletingStandalone] = useState(false);
  const [isBackendLoading, setIsBackendLoading] = useState(false);
  const [
    isDetectingStandaloneCommitCompletion,
    setIsDetectingStandaloneCommitCompletion,
  ] = useState(false);
  const [isSubmittingMergePrompt, setIsSubmittingMergePrompt] = useState(false);
  const [
    isCompletionLoadingDialogDismissed,
    setIsCompletionLoadingDialogDismissed,
  ] = useState(false);
  const [worktreeConfirmDialog, setWorktreeConfirmDialog] =
    useState<StandaloneWorktreeConfirmState | null>(null);
  const worktreeConfirmResolverRef = useRef<
    ((confirmed: boolean) => void) | null
  >(null);
  const [dirtyWorkspaceDialog, setDirtyWorkspaceDialog] =
    useState<DirtyWorkspaceDialogState | null>(null);
  const dirtyWorkspaceDecisionRef =
    useRef<DirtyWorkspaceDecisionResolver | null>(null);
  const isCompletionInFlightRef = useRef(false);
  const [mergePromptSessionId, setMergePromptSessionId] = useState<
    number | null
  >(null);
  const [mergePromptProjectId, setMergePromptProjectId] = useState<
    number | null
  >(null);
  const [mergePromptContent, setMergePromptContent] = useState<string | null>(
    null,
  );

  const isLoadingCheckPending = isBackendLoading || isSubmittingMergePrompt;
  const isCompletionLoadingDialogOpen =
    isLoadingCheckPending && !isCompletionLoadingDialogDismissed;
  const [prevLoadingCheckPending, setPrevLoadingCheckPending] = useState(
    isLoadingCheckPending,
  );
  if (isLoadingCheckPending !== prevLoadingCheckPending) {
    setPrevLoadingCheckPending(isLoadingCheckPending);
    if (!isLoadingCheckPending) {
      setIsCompletionLoadingDialogDismissed(false);
    }
  }

  function requestWorktreeCompleteConfirmation(
    session: AgentSessionListItem,
  ): Promise<boolean> {
    return new Promise((resolve) => {
      worktreeConfirmResolverRef.current = resolve;
      setWorktreeConfirmDialog({
        sessionId: session.sessionId,
        workspaceBranch: session.workspaceBranch,
        targetBranch: session.targetBranch ?? session.originBranch,
      });
    });
  }

  const confirmWorktreeComplete = useCallback(() => {
    worktreeConfirmResolverRef.current?.(true);
    worktreeConfirmResolverRef.current = null;
    setWorktreeConfirmDialog(null);
  }, []);

  const cancelWorktreeComplete = useCallback(() => {
    worktreeConfirmResolverRef.current?.(false);
    worktreeConfirmResolverRef.current = null;
    setWorktreeConfirmDialog(null);
  }, []);

  function requestDirtyWorkspaceDecision(
    result: CompleteStandaloneAgentSessionResult,
  ): Promise<{
    decision: StandaloneDirtyWorkspaceOption;
    branchName: string | null;
  }> {
    return new Promise((resolve) => {
      dirtyWorkspaceDecisionRef.current = (decision, branchName) =>
        resolve({ decision, branchName });
      const prefill = result.workspaceBranch ?? result.targetBranch;
      setDirtyWorkspaceDialog({
        issueId: null,
        branchName: prefill,
        branchNameEditable: result.drifted || prefill == null,
      });
    });
  }

  const resolveDirtyWorkspaceDecision = useCallback(
    (decision: StandaloneDirtyWorkspaceOption, branchName: string | null) => {
      dirtyWorkspaceDecisionRef.current?.(decision, branchName);
      dirtyWorkspaceDecisionRef.current = null;
      setDirtyWorkspaceDialog(null);
    },
    [],
  );

  function openMergePromptFromConflict(
    detail: WorktreeMergeConflictSessionDetail,
    fallbackSessionId: number,
    targetProjectId: number,
  ) {
    const sessionId = detail.sessionId ?? fallbackSessionId;
    setMergePromptSessionId(sessionId);
    setMergePromptProjectId(targetProjectId);
    setMergePromptContent(
      buildWorktreeMergeConflictPrompt(
        {
          message: detail.message,
          targetBranch: detail.targetBranch,
          workspaceBranch: detail.workspaceBranch,
          workspacePath: detail.workspacePath,
        },
        locale,
      ),
    );
  }

  function applyCompletedStandaloneSession(
    targetSessionId: number,
    archiveLogPath: string | null,
  ) {
    const now = Date.now();
    closedSessionIdsRef?.current.add(targetSessionId);
    onSessionCompleted?.(targetSessionId);
    setAllSessions((currentSessions) =>
      currentSessions.map((session) =>
        session.sessionId === targetSessionId
          ? {
              ...session,
              status: "closed" as const,
              isTurnRunning: false,
              logPath: archiveLogPath ?? session.logPath,
              closedAt: Math.max(session.closedAt ?? 0, now),
              lastActiveAt: Math.max(session.lastActiveAt, now),
            }
          : session,
      ),
    );
  }

  async function executeStandaloneCompletion(session: AgentSessionListItem) {
    const targetSessionId = session.sessionId;
    const targetProjectId =
      resolveProjectIdForSession?.(targetSessionId) ?? session.projectId;
    setIsCompletingStandalone(true);

    let completed = false;

    try {
      const result = await runStandaloneCompletionFlow(
        { projectId: targetProjectId, sessionId: targetSessionId },
        {
          onLoadingChange: setIsBackendLoading,
          onWaitingAutoCommitChange: setIsDetectingStandaloneCommitCompletion,
          requestDirtyDecision: requestDirtyWorkspaceDecision,
          confirmContinueAfterCommit: () =>
            confirm({
              title: messages.issues.completionContinueAfterCommitTitle,
              message: messages.issues.completionContinueAfterCommitMessage,
              confirmLabel: messages.issues.completionContinueLabel,
              cancelLabel: messages.issues.completionCancel,
              confirmVariant: "default",
            }),
          confirmWorktreeCleanup: (targetBranch) =>
            confirm({
              title: messages.issues.completionWorktreeCleanupTitle,
              message: messages.issues.completionWorktreeCleanupMessage(
                targetBranch ?? "",
              ),
              confirmLabel: messages.issues.completionWorktreeCleanupConfirm,
              cancelLabel: messages.issues.completionWorktreeCleanupKeep,
              confirmVariant: "destructive",
            }),
          messages: {
            gitOperationBlocked: messages.issues.completionGitOperationBlocked,
            noCommitDetected: messages.issues.completionNoCommitDetected,
            commitTurnFinishedDirty:
              messages.issues.completionCommitTurnFinishedDirty,
          },
        },
      );

      completed = true;
      applyCompletedStandaloneSession(targetSessionId, result.archiveLogPath);
      toast.success(t("agentsFeature.standaloneCompleteSuccess"));
    } catch (error) {
      if (error instanceof CompletionCancelledError) {
        return;
      }
      if (error instanceof WorktreeMergeConflictError) {
        openMergePromptFromConflict(
          error.detail,
          targetSessionId,
          targetProjectId,
        );
        return;
      }
      if (
        error instanceof CompletionFlowBlockedError &&
        (error.result.mergeBlockReason === "merge_conflict" ||
          error.result.mergeBlockReason === "target_worktree_dirty")
      ) {
        openMergePromptFromConflict(
          {
            sessionId: error.result.sessionId,
            message: error.result.message,
            targetBranch: error.result.targetBranch,
            workspaceBranch: error.result.workspaceBranch,
            workspacePath: error.result.workspacePath,
          },
          targetSessionId,
          targetProjectId,
        );
        return;
      }

      showCommandErrorAlert(error);
      try {
        await refreshSessions();
      } catch {
        // Keep the command failure visible; future session events can retry refresh.
      }
      return;
    } finally {
      setIsBackendLoading(false);
      dirtyWorkspaceDecisionRef.current = null;
      setDirtyWorkspaceDialog(null);
      if (!completed) {
        setIsCompletingStandalone(false);
      }
    }

    try {
      await refreshSessions();
    } catch (error) {
      showCommandErrorAlert(error);
    } finally {
      setIsCompletingStandalone(false);
    }
  }

  async function requestStandaloneCompletion(
    session: AgentSessionListItem | null,
  ) {
    if (
      session == null ||
      session.issueId !== null ||
      isCompletionInFlightRef.current
    ) {
      return;
    }

    isCompletionInFlightRef.current = true;
    setIsTransitionMenuOpen?.(false);

    try {
      if (session.workspaceMode === "worktree") {
        const confirmed = await requestWorktreeCompleteConfirmation(session);
        if (!confirmed) {
          return;
        }
      }

      await executeStandaloneCompletion(session);
    } finally {
      isCompletionInFlightRef.current = false;
    }
  }

  async function handleConfirmMergePrompt() {
    if (
      mergePromptContent == null ||
      mergePromptSessionId == null ||
      mergePromptProjectId == null ||
      isSubmittingMergePrompt
    ) {
      return;
    }

    setIsSubmittingMergePrompt(true);
    try {
      await injectSessionPromptWithResume({
        projectId: mergePromptProjectId,
        sessionId: mergePromptSessionId,
        prompt: mergePromptContent,
        kind: "follow_up",
      });
      setMergePromptSessionId(null);
      setMergePromptProjectId(null);
      setMergePromptContent(null);
    } catch (error) {
      showCommandErrorAlert(error);
    } finally {
      setIsSubmittingMergePrompt(false);
    }
  }

  function handleCloseMergePrompt() {
    if (isSubmittingMergePrompt) {
      return;
    }
    setMergePromptSessionId(null);
    setMergePromptProjectId(null);
    setMergePromptContent(null);
  }

  return {
    isCompletingStandalone,
    isDetectingStandaloneCommitCompletion,
    isSubmittingMergePrompt,
    isCompletionLoadingDialogOpen,
    setIsCompletionLoadingDialogDismissed,
    worktreeConfirmDialog,
    dirtyWorkspaceDialog,
    mergePromptSessionId,
    mergePromptContent,
    requestStandaloneCompletion,
    confirmWorktreeComplete,
    cancelWorktreeComplete,
    resolveDirtyWorkspaceDecision,
    handleConfirmMergePrompt,
    handleCloseMergePrompt,
  };
}
