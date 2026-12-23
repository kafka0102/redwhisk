import {
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";

import { type AgentSessionListItem } from "./agent-session-commands";
import { injectSessionPromptWithResume } from "./inject-session-prompt-with-resume";
import type { LinkedSessionIssue } from "./session-pane/agents-session-pane";
import {
  type CompleteIssueFlowResult,
  type DirtyWorkspaceOption,
  type IssueRecord,
} from "../issues/issue-commands";
import {
  CompletionCancelledError,
  CompletionFlowBlockedError,
  runCompletionFlow,
  WorktreeMergeConflictError,
} from "../issues/issue-completion/completion-flow-client";
import { useCloseoutPrompt } from "../issues/issue-completion/use-closeout-prompt";
import { buildWorktreeMergeConflictPrompt } from "../issues/issue-completion/issue-completion-helpers";
import { tryDispatchWorkflowMergeConflictDirective } from "../../shared/issues/workflow-merge-conflict-handoff";
import {
  extractRemoteCloseRetryPromptFromFlowResult,
  useRemoteCloseRetryPrompt,
} from "../../shared/issues/use-remote-close-retry-prompt";
import {
  type DirtyWorkspaceDecisionResolver,
  type DirtyWorkspaceDialogState,
} from "../issues/use-issue-completion-resolution";
import type { useI18n } from "../../shared/i18n/i18n";
import type { useAlertDialog } from "@/components/ui/use-alert-dialog";
import type { useConfirmDialog } from "@/components/ui/use-confirm-dialog";
import { toast } from "../../shared/toast";
import { useAgentIssueCompletionProgress } from "./use-agent-issue-completion-progress";

type Messages = ReturnType<typeof useI18n>["messages"];
type Translate = ReturnType<typeof useI18n>["t"];
type Locale = ReturnType<typeof useI18n>["locale"];
type ShowAlert = ReturnType<typeof useAlertDialog>["showAlert"];
type Confirm = ReturnType<typeof useConfirmDialog>["confirm"];

interface UseAgentSessionCompletionResolutionOptions {
  projectId: number;
  locale: Locale;
  messages: Messages;
  t: Translate;
  confirm: Confirm;
  setAllSessions: Dispatch<SetStateAction<AgentSessionListItem[]>>;
  refreshSessions: () => Promise<AgentSessionListItem[]>;
  selectedSession: AgentSessionListItem | null;
  linkedIssue: LinkedSessionIssue | null;
  showAlert: ShowAlert;
  showCommandErrorAlert: (error: unknown) => void;
  setIsTransitionMenuOpen: Dispatch<SetStateAction<boolean>>;
  reviewedIssueIdsRef: MutableRefObject<Set<number>>;
  completedIssueIdsRef: MutableRefObject<Set<number>>;
  closedSessionIdsRef: MutableRefObject<Set<number>>;
  resolveProjectIdForSession?: (sessionId: number) => number | undefined;
  onSessionCompleted?: (sessionId: number) => void;
  onWorkflowMergeConflictDispatched?: (displaySessionId: number) => void;
}

/**
 * Agents surface 适配层：dirty 三选对话框 / mergePrompt / session list 投影。
 * 完成协议解释统一走 issues/issue-completion/completion-flow-client。
 */
export function useAgentSessionCompletionResolution({
  projectId,
  locale,
  messages,
  t,
  confirm,
  setAllSessions,
  refreshSessions,
  showAlert,
  showCommandErrorAlert,
  setIsTransitionMenuOpen,
  reviewedIssueIdsRef: _reviewedIssueIdsRef,
  completedIssueIdsRef,
  closedSessionIdsRef,
  resolveProjectIdForSession,
  onSessionCompleted,
  onWorkflowMergeConflictDispatched,
}: UseAgentSessionCompletionResolutionOptions) {
  const [isCompletingClean, setIsCompletingClean] = useState(false);
  const [
    isDetectingAgentCommitCompletion,
    setIsDetectingAgentCommitCompletion,
  ] = useState(false);
  const [isSubmittingMergePrompt, setIsSubmittingMergePrompt] = useState(false);
  const [dirtyWorkspaceDialog, setDirtyWorkspaceDialog] =
    useState<DirtyWorkspaceDialogState | null>(null);
  const dirtyWorkspaceDecisionRef =
    useRef<DirtyWorkspaceDecisionResolver | null>(null);
  const [mergePromptSessionId, setMergePromptSessionId] = useState<
    number | null
  >(null);
  const [mergePromptWorkflowRunId, setMergePromptWorkflowRunId] = useState<
    number | null
  >(null);
  const [mergePromptProjectId, setMergePromptProjectId] = useState<
    number | null
  >(null);
  const [mergePromptContent, setMergePromptContent] = useState<string | null>(
    null,
  );
  const { closeoutDialog, requestCloseoutDecision, resolveCloseoutDecision } =
    useCloseoutPrompt();
  const {
    dialogState: remoteCloseRetryDialog,
    requestDecision: requestRemoteCloseRetryPrompt,
    resolveDecision: resolveRemoteCloseRetryDecision,
  } = useRemoteCloseRetryPrompt();
  const issueProgress = useAgentIssueCompletionProgress(
    isDetectingAgentCommitCompletion,
  );

  function clearMergePromptState() {
    setMergePromptSessionId(null);
    setMergePromptWorkflowRunId(null);
    setMergePromptProjectId(null);
    setMergePromptContent(null);
  }

  function showIssueMarkedDoneToast() {
    toast.success(messages.toast.issueMarkedDone);
  }

  function applyCompletedIssueToSessions(
    completedIssue: IssueRecord,
    targetSessionId: number,
  ) {
    completedIssueIdsRef.current.add(completedIssue.id);
    closedSessionIdsRef.current.add(targetSessionId);
    onSessionCompleted?.(targetSessionId);
    setAllSessions((currentSessions) =>
      currentSessions.map((session) =>
        session.issueId === completedIssue.id
          ? {
              ...session,
              status:
                session.sessionId === targetSessionId
                  ? ("closed" as const)
                  : session.status,
              issueStatus: completedIssue.status,
              lastActiveAt: Math.max(
                session.lastActiveAt,
                completedIssue.updatedAt,
              ),
              closedAt:
                session.sessionId === targetSessionId
                  ? Math.max(session.closedAt ?? 0, completedIssue.updatedAt)
                  : session.closedAt,
              canCompleteClean: false,
              canCompleteAgentCommit: false,
            }
          : session,
      ),
    );
  }

  function openMergePrompt(
    detail: {
      sessionId?: number | null;
      workflowRunId?: number | null;
      message: string;
      targetBranch?: string | null;
      workspaceBranch?: string | null;
      workspacePath?: string | null;
    },
    fallbackSessionId: number,
  ): boolean {
    const workflowRunId = detail.workflowRunId ?? null;
    const sessionId = detail.sessionId ?? fallbackSessionId;
    if (sessionId == null && workflowRunId == null) {
      showAlert({ message: detail.message, type: "error" });
      return true;
    }

    setMergePromptSessionId(sessionId);
    setMergePromptWorkflowRunId(workflowRunId);
    setMergePromptProjectId(
      (sessionId != null
        ? resolveProjectIdForSession?.(sessionId)
        : undefined) ?? projectId,
    );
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
    return true;
  }

  function openMergePromptFromResult(
    result: CompleteIssueFlowResult,
    fallbackSessionId: number,
  ): boolean {
    const isMergeHandoff =
      result.mergeBlockReason === "merge_conflict" ||
      result.mergeBlockReason === "target_worktree_dirty";
    if (!isMergeHandoff) {
      return false;
    }
    return openMergePrompt(result, fallbackSessionId);
  }

  function openMergePromptFromConflict(
    error: WorktreeMergeConflictError,
    fallbackSessionId: number,
  ): boolean {
    return openMergePrompt(
      {
        ...error.detail,
        message: error.detail.message ?? error.message,
      },
      fallbackSessionId,
    );
  }

  function requestDirtyWorkspaceDecision(
    result: CompleteIssueFlowResult,
  ): Promise<{ decision: DirtyWorkspaceOption; branchName: string | null }> {
    return new Promise((resolve) => {
      dirtyWorkspaceDecisionRef.current = (decision, branchName) =>
        resolve({ decision, branchName });
      const prefill = result.workspaceBranch ?? result.targetBranch ?? null;
      setDirtyWorkspaceDialog({
        issueId: result.issue.id,
        branchName: prefill,
        // 已知分支只读预填；漂移或 session 关闭无预填时允许手填。
        branchNameEditable: result.drifted || prefill == null,
      });
    });
  }

  function resolveDirtyWorkspaceDecision(
    decision: DirtyWorkspaceOption,
    branchName: string | null,
  ) {
    dirtyWorkspaceDecisionRef.current?.(decision, branchName);
    dirtyWorkspaceDecisionRef.current = null;
    setDirtyWorkspaceDialog(null);
  }

  async function completeLinkedIssueViaFlow(
    issueId: number,
    sessionId: number,
    options: {
      ignoreDirty?: boolean;
      initialDirtyDecision?: "auto_commit" | "skip" | "cancel";
    } = {},
  ): Promise<IssueRecord | null> {
    try {
      const targetProjectId =
        resolveProjectIdForSession?.(sessionId) ?? projectId;
      issueProgress.startTarget(targetProjectId, issueId);
      return await runCompletionFlow(
        {
          projectId: targetProjectId,
          issueId,
          ignoreDirty: options.ignoreDirty,
          initialDirtyDecision: options.initialDirtyDecision,
        },
        {
          onLoadingChange: issueProgress.setFlowLoading,
          onWaitingAutoCommitChange: setIsDetectingAgentCommitCompletion,
          requestDirtyDecision: requestDirtyWorkspaceDecision,
          requestCloseoutDecision,
          requestRemoteCloseRetryDecision: (result) =>
            requestRemoteCloseRetryPrompt(
              extractRemoteCloseRetryPromptFromFlowResult(result, t),
            ),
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
    } catch (error) {
      if (error instanceof CompletionCancelledError) {
        return null;
      }
      if (error instanceof WorktreeMergeConflictError) {
        openMergePromptFromConflict(error, sessionId);
        return null;
      }
      if (error instanceof CompletionFlowBlockedError) {
        if (openMergePromptFromResult(error.result, sessionId)) {
          return null;
        }
        throw error;
      }
      throw error;
    } finally {
      issueProgress.clearTarget();
      setIsDetectingAgentCommitCompletion(false);
    }
  }

  async function completeLinkedIssueClean(
    issue: LinkedSessionIssue,
    session: AgentSessionListItem,
  ) {
    const targetSessionId = session.sessionId;
    setIsTransitionMenuOpen(false);
    setIsCompletingClean(true);

    let completedIssueId: number | null = null;
    let completedSessionId: number | null = null;

    try {
      const completedIssue = await completeLinkedIssueViaFlow(
        issue.issueId,
        targetSessionId,
      );
      if (completedIssue == null) {
        return;
      }
      completedIssueId = completedIssue.id;
      completedSessionId = session.sessionId;
      applyCompletedIssueToSessions(completedIssue, targetSessionId);
      showIssueMarkedDoneToast();
    } catch (error) {
      showCommandErrorAlert(error);
      try {
        await refreshSessions();
      } catch {
        // Keep the command failure visible; future session events can retry refresh.
      }
    } finally {
      if (completedIssueId == null) {
        setIsCompletingClean(false);
      }
    }

    if (completedIssueId == null || completedSessionId == null) {
      return;
    }

    try {
      await refreshSessions();
    } catch (error) {
      showCommandErrorAlert(error);
    } finally {
      setIsCompletingClean(false);
    }
  }

  async function handleConfirmMergePrompt() {
    const target =
      mergePromptWorkflowRunId != null
        ? {
            kind: "workflow" as const,
            runId: mergePromptWorkflowRunId,
            sessionId: mergePromptSessionId,
          }
        : mergePromptSessionId != null
          ? { kind: "session" as const, sessionId: mergePromptSessionId }
          : null;
    if (
      mergePromptContent == null ||
      mergePromptProjectId == null ||
      target == null ||
      isSubmittingMergePrompt
    ) {
      return;
    }

    setIsSubmittingMergePrompt(true);

    try {
      let fallbackSessionId: number;
      if (target.kind === "workflow") {
        const dispatched = await tryDispatchWorkflowMergeConflictDirective({
          runId: target.runId,
          prompt: mergePromptContent,
        });
        if (dispatched.handled) {
          clearMergePromptState();
          onWorkflowMergeConflictDispatched?.(dispatched.displaySessionId);
          return;
        }
        if (target.sessionId == null || target.sessionId <= 0) {
          showAlert({
            message: t("issues.mergeConflictNoSessionHandoff"),
            type: "error",
          });
          clearMergePromptState();
          return;
        }
        fallbackSessionId = target.sessionId;
      } else {
        fallbackSessionId = target.sessionId;
      }

      // live session（含 Codex TUI PTY）直接注入；仅 notRunning 时 resume 再注入。
      // 避免 live TUI 因缺少 provider_session_id 被 resume 误拦。
      await injectSessionPromptWithResume({
        projectId: mergePromptProjectId,
        sessionId: fallbackSessionId,
        prompt: mergePromptContent,
        kind: "follow_up",
      });
      clearMergePromptState();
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
    clearMergePromptState();
  }

  return {
    isCompletingClean,
    isDetectingAgentCommitCompletion,
    isSubmittingMergePrompt,
    issueCompletionProgress: issueProgress.progressDialogProps,
    dismissCompletionProgress: issueProgress.dismissProgress,
    dirtyWorkspaceDialog,
    closeoutDialog,
    remoteCloseRetryDialog,
    mergePromptSessionId,
    isMergePromptOpen:
      mergePromptSessionId !== null || mergePromptWorkflowRunId !== null,
    mergePromptContent,
    completeLinkedIssueClean,
    resolveDirtyWorkspaceDecision,
    resolveCloseoutDecision,
    resolveRemoteCloseRetryDecision,
    handleConfirmMergePrompt,
    handleCloseMergePrompt,
  };
}
