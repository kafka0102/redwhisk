import {
  useCallback,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";

import {
  advanceIssueStatus,
  deleteIssue,
  deleteIssueWorktree,
  markIssueReview,
  type CompleteIssueFlowResult,
  type IssueRecord,
  type IssueStatus,
} from "./issue-commands";
import type { IssueBoardRecord } from "./issue-mirror-commands";
import {
  EMPTY_FORM,
  type AttachmentPreviewState,
  type DialogMode,
  type IssueFormState,
} from "./issue-activity-types";
import { type LaneTotalsMap, shiftLaneTotals } from "./issue-lane-helpers";
import {
  issueToForm,
  mergeIssue,
} from "./issue-form/issue-description-serializer";
import type { RunDialogIssue } from "./use-issue-run-dialog";
import { canReopenCompletedIssue } from "./issue-detail/can-reopen-completed-issue";
import {
  confirmIssueStatusTransition,
  isIssueStatusOptionDisabled,
  type IssueStatusTransitionConfirmResult,
} from "./issue-detail/issue-status-transition-helpers";
import {
  CompletionCancelledError,
  WorktreeMergeConflictError,
  type DirtyWorkspaceDecisionResolver,
  type DirtyWorkspaceDialogState,
  useIssueCompletionResolution,
} from "./use-issue-completion-resolution";
import { getCommandErrorMessage } from "../../shared/commands/command-error";
import {
  advanceIssueStatusWithRemoteCloseRetry,
  extractRemoteCloseRetryPromptFromFlowResult,
  useRemoteCloseRetryPrompt,
} from "../../shared/issues/use-remote-close-retry-prompt";
import type { useI18n } from "../../shared/i18n/i18n";
import type { useAlertDialog } from "@/components/ui/use-alert-dialog";
import type { useConfirmDialog } from "@/components/ui/use-confirm-dialog";
import { toast } from "../../shared/toast";
import { clearIssuePageStateCache } from "./issues-activity-cache";
import type { IssueDeleteTarget } from "./use-issue-delete-progress-state";

// 保持公共 API：错误类与 dirty workspace 类型经本模块透传，主文件与 dialog-lifecycle 无需改动 import。
export { CompletionCancelledError, type DirtyWorkspaceDialogState };

type Messages = ReturnType<typeof useI18n>["messages"];
type Translate = ReturnType<typeof useI18n>["t"];
type Locale = ReturnType<typeof useI18n>["locale"];
type Confirm = ReturnType<typeof useConfirmDialog>["confirm"];
type ShowAlert = ReturnType<typeof useAlertDialog>["showAlert"];

interface UseIssueCompletionFlowOptions {
  projectId: number;
  locale: Locale;
  selectedIssue: IssueRecord | null;
  isSaving: boolean;
  issues: IssueBoardRecord[];
  isEditablePageOpen: boolean;
  activeProjectIdRef: MutableRefObject<number>;
  dirtyWorkspaceDecisionRef: MutableRefObject<DirtyWorkspaceDecisionResolver | null>;
  setDialogErrorMessage: Dispatch<SetStateAction<string | null>>;
  setTitleError: Dispatch<SetStateAction<string | null>>;
  setIsSaving: Dispatch<SetStateAction<boolean>>;
  setIsAdvancingStatus: Dispatch<SetStateAction<boolean>>;
  setDeletingIssueTarget: (target: IssueDeleteTarget | null) => void;
  setIssues: Dispatch<SetStateAction<IssueBoardRecord[]>>;
  setLaneTotals: Dispatch<SetStateAction<LaneTotalsMap>>;
  setSelectedIssueId: (id: number | null) => void;
  setForm: Dispatch<SetStateAction<IssueFormState>>;
  setDialogMode: Dispatch<SetStateAction<DialogMode | null>>;
  setIsReadOnlyEditRequested: Dispatch<SetStateAction<boolean>>;
  setAttachmentPreview: Dispatch<SetStateAction<AttachmentPreviewState | null>>;
  setRunDialogIssue: Dispatch<SetStateAction<RunDialogIssue | null>>;
  setDirtyWorkspaceDialog: Dispatch<
    SetStateAction<DirtyWorkspaceDialogState | null>
  >;
  confirm: Confirm;
  showAlert: ShowAlert;
  showCompletionLoadingDialog: () => void;
  hideCompletionLoadingDialog: () => void;
  onCompletionStart?: (
    projectId: number,
    issueId: number,
    mode: "flow" | "review_transition" | "no_session",
  ) => void;
  onWaitingAutoCommitChange?: (waiting: boolean) => void;
  restoreDialogTriggerFocus: (fallbackIssue: IssueRecord | null) => void;
  t: Translate;
  messages: Messages;
  onOpenAgentsActivity?: (sessionId: number) => void;
  onCloseToParent?: () => void;
}

export function useIssueCompletionFlow({
  projectId,
  locale,
  selectedIssue,
  isSaving,
  issues,
  isEditablePageOpen,
  activeProjectIdRef,
  dirtyWorkspaceDecisionRef,
  setDialogErrorMessage,
  setTitleError,
  setIsSaving,
  setIsAdvancingStatus,
  setDeletingIssueTarget,
  setIssues,
  setLaneTotals,
  setSelectedIssueId,
  setForm,
  setDialogMode,
  setIsReadOnlyEditRequested,
  setAttachmentPreview,
  setRunDialogIssue,
  setDirtyWorkspaceDialog,
  confirm,
  showAlert,
  showCompletionLoadingDialog,
  hideCompletionLoadingDialog,
  onCompletionStart,
  onWaitingAutoCommitChange,
  restoreDialogTriggerFocus,
  t,
  messages,
  onOpenAgentsActivity,
  onCloseToParent,
}: UseIssueCompletionFlowOptions) {
  const {
    dialogState: remoteCloseRetryDialog,
    requestDecision: requestRemoteCloseRetryPrompt,
    resolveDecision: resolveRemoteCloseRetryDecision,
  } = useRemoteCloseRetryPrompt();
  const requestRemoteCloseRetryDecision = useCallback(
    (result: CompleteIssueFlowResult) =>
      requestRemoteCloseRetryPrompt(
        extractRemoteCloseRetryPromptFromFlowResult(result, t),
      ),
    [requestRemoteCloseRetryPrompt, t],
  );
  const {
    completeIssueWithCompletionChecks,
    resolveDirtyWorkspaceDecision,
    closeoutDialog,
    resolveCloseoutDecision,
    handOffWorktreeMergeConflict,
  } = useIssueCompletionResolution({
    locale,
    activeProjectIdRef,
    dirtyWorkspaceDecisionRef,
    setDialogErrorMessage,
    setTitleError,
    setForm,
    setDialogMode,
    setIsReadOnlyEditRequested,
    setDirtyWorkspaceDialog,
    confirm,
    requestRemoteCloseRetryDecision,
    showCompletionLoadingDialog,
    hideCompletionLoadingDialog,
    onWaitingAutoCommitChange,
    t,
    messages,
    onOpenAgentsActivity,
  });

  const showCommandErrorAlert = (error: unknown) => {
    showAlert({ message: getCommandErrorMessage(error, t), type: "error" });
  };

  function finishClosingDetail(
    requestProjectId: number,
    focusFallback?: IssueRecord | null,
  ): void {
    if (onCloseToParent) {
      clearIssuePageStateCache(requestProjectId);
      onCloseToParent();
      return;
    }
    if (focusFallback !== undefined) {
      restoreDialogTriggerFocus(focusFallback);
    }
  }

  async function handleAdvanceIssueStatus(
    currentIssue: IssueRecord,
    targetStatus: IssueStatus,
  ) {
    if (isSaving) {
      return;
    }

    if (targetStatus === currentIssue.status) {
      return;
    }

    if (
      isIssueStatusOptionDisabled({
        currentStatus: currentIssue.status,
        targetStatus,
        canReopenRunning: canReopenCompletedIssue(currentIssue),
      })
    ) {
      return;
    }

    if (currentIssue.status === "completed" && targetStatus === "running") {
      setRunDialogIssue(currentIssue);
      return;
    }

    const isSelectedTarget = selectedIssue?.id === currentIssue.id;
    let promptResult: IssueStatusTransitionConfirmResult;
    try {
      promptResult = await confirmIssueStatusTransition({
        projectId,
        currentIssue,
        targetStatus,
        messages,
        t,
        confirm,
      });
    } catch (error) {
      if (isSelectedTarget) {
        setDialogErrorMessage(getCommandErrorMessage(error, t));
      } else {
        showCommandErrorAlert(error);
      }
      return;
    }
    if (!promptResult.confirmed) {
      return;
    }
    const shouldDeleteWorktree = promptResult.shouldDeleteWorktree;

    setDialogErrorMessage(null);
    setTitleError(null);
    setIsSaving(true);
    const requestProjectId = projectId;

    try {
      let updatedIssue: IssueRecord;
      // 已计入 laneTotals 的最近状态：完成流程会先经 review 再到 completed，
      // 中间态单独平移，取消/异常时也能让总数落在实际状态上。
      let totalsAnchor = currentIssue;

      if (
        targetStatus === "review" &&
        currentIssue.status === "running" &&
        currentIssue.linkedSessionStatus === "running"
      ) {
        setIsAdvancingStatus(true);
        updatedIssue = await markIssueReview({
          projectId: requestProjectId,
          issueId: currentIssue.id,
        });
      } else if (
        targetStatus === "completed" &&
        currentIssue.status === "running" &&
        currentIssue.linkedSessionStatus === "running"
      ) {
        onCompletionStart?.(
          requestProjectId,
          currentIssue.id,
          "review_transition",
        );
        const reviewedIssue = await markIssueReview({
          projectId: requestProjectId,
          issueId: currentIssue.id,
        });
        if (activeProjectIdRef.current !== requestProjectId) {
          hideCompletionLoadingDialog();
          return;
        }
        setIssues((currentIssues) => mergeIssue(currentIssues, reviewedIssue));
        if (isSelectedTarget) {
          setSelectedIssueId(reviewedIssue.id);
          setForm(issueToForm(reviewedIssue));
        }
        setLaneTotals((prev) =>
          shiftLaneTotals(prev, currentIssue, reviewedIssue),
        );
        totalsAnchor = reviewedIssue;
        updatedIssue = await completeIssueWithCompletionChecks(
          requestProjectId,
          currentIssue.id,
        );
      } else if (
        targetStatus === "completed" &&
        currentIssue.linkedSessionId != null
      ) {
        onCompletionStart?.(requestProjectId, currentIssue.id, "flow");
        updatedIssue = await completeIssueWithCompletionChecks(
          requestProjectId,
          currentIssue.id,
        );
      } else if (targetStatus === "completed") {
        updatedIssue = await advanceIssueStatusWithRemoteCloseRetry({
          projectId: requestProjectId,
          issueId: currentIssue.id,
          targetStatus,
          advance: advanceIssueStatus,
          requestRemoteCloseRetry: requestRemoteCloseRetryPrompt,
          t,
          onLoadingChange: (loading) => {
            if (loading) {
              onCompletionStart?.(
                requestProjectId,
                currentIssue.id,
                "no_session",
              );
            } else {
              hideCompletionLoadingDialog();
            }
          },
        });
      } else {
        setIsAdvancingStatus(true);
        updatedIssue = await advanceIssueStatus({
          projectId: requestProjectId,
          issueId: currentIssue.id,
          targetStatus,
        });
        // 退回 Backlog 已成功（运行中 session 已由后端关闭），再删除残留 worktree。
        // 删除失败不阻断流程：状态已退回，仅提示用户手动清理。
        if (shouldDeleteWorktree) {
          try {
            await deleteIssueWorktree({
              projectId: requestProjectId,
              issueId: currentIssue.id,
            });
          } catch (error) {
            setDialogErrorMessage(getCommandErrorMessage(error, t));
          }
        }
      }

      if (activeProjectIdRef.current !== requestProjectId) {
        return;
      }

      setIssues((currentIssues) => mergeIssue(currentIssues, updatedIssue));
      setLaneTotals((prev) =>
        shiftLaneTotals(prev, totalsAnchor, updatedIssue),
      );
      hideCompletionLoadingDialog();

      if (isSelectedTarget) {
        setSelectedIssueId(updatedIssue.id);
        setForm(issueToForm(updatedIssue));
      }
    } catch (error) {
      if (activeProjectIdRef.current === requestProjectId) {
        if (error instanceof CompletionCancelledError) {
          setDialogErrorMessage(null);
          setTitleError(null);
        } else if (error instanceof WorktreeMergeConflictError) {
          await handOffWorktreeMergeConflict(
            requestProjectId,
            currentIssue,
            error.detail,
          );
        } else {
          hideCompletionLoadingDialog();
          showCommandErrorAlert(error);
        }
      }
    } finally {
      if (activeProjectIdRef.current === requestProjectId) {
        setIsSaving(false);
      }
      setIsAdvancingStatus(false);
    }
  }

  async function handleAdvanceStatus(targetStatus: IssueStatus) {
    if (!selectedIssue) {
      return;
    }
    await handleAdvanceIssueStatus(selectedIssue, targetStatus);
  }

  async function handleReopenClosedUnmergedIssue(): Promise<void> {
    if (!selectedIssue || isSaving || selectedIssue.status !== "completed") {
      return;
    }
    const currentIssue = selectedIssue;
    const requestProjectId = projectId;
    setDialogErrorMessage(null);
    setIsSaving(true);
    setIsAdvancingStatus(true);
    try {
      const updatedIssue = await advanceIssueStatus({
        projectId: requestProjectId,
        issueId: currentIssue.id,
        targetStatus: "backlog",
      });
      if (activeProjectIdRef.current !== requestProjectId) {
        return;
      }
      setIssues((currentIssues) => mergeIssue(currentIssues, updatedIssue));
      setLaneTotals((prev) =>
        shiftLaneTotals(prev, currentIssue, updatedIssue),
      );
      setSelectedIssueId(updatedIssue.id);
      setDialogMode(null);
      setIsReadOnlyEditRequested(false);
      setRunDialogIssue(null);
      setForm(EMPTY_FORM);
      finishClosingDetail(requestProjectId);
    } catch (error) {
      if (activeProjectIdRef.current === requestProjectId) {
        showCommandErrorAlert(error);
      }
    } finally {
      if (activeProjectIdRef.current === requestProjectId) {
        setIsSaving(false);
      }
      setIsAdvancingStatus(false);
    }
  }

  async function handleDeleteIssue(syncDeleteHost = false) {
    if (!selectedIssue || isSaving) {
      return;
    }

    setDialogErrorMessage(null);
    setTitleError(null);
    setIsSaving(true);
    setDeletingIssueTarget({ projectId, issueId: selectedIssue.id });
    const requestProjectId = projectId;
    const issueToDelete = selectedIssue;
    try {
      await deleteIssue({
        projectId: requestProjectId,
        issueId: issueToDelete.id,
        syncDeleteHost,
      });

      if (activeProjectIdRef.current !== requestProjectId) {
        return;
      }

      const remainingIssues = issues.filter(
        (issue) => issue.id !== issueToDelete.id,
      );
      setIssues(remainingIssues);
      setLaneTotals((prev) => shiftLaneTotals(prev, issueToDelete, null));
      setSelectedIssueId(remainingIssues[0]?.id ?? null);
      setDialogMode(null);
      setIsReadOnlyEditRequested(false);
      setRunDialogIssue(null);
      setAttachmentPreview(null);
      setForm(EMPTY_FORM);
      toast.success(messages.toast.deleteSuccess);
      finishClosingDetail(requestProjectId, remainingIssues[0] ?? null);
    } catch (error) {
      setDeletingIssueTarget(null);
      if (activeProjectIdRef.current === requestProjectId) {
        if (isEditablePageOpen) {
          setDialogErrorMessage(getCommandErrorMessage(error, t));
        } else {
          showCommandErrorAlert(error);
        }
      }
    } finally {
      if (activeProjectIdRef.current === requestProjectId) {
        setIsSaving(false);
      }
      setDeletingIssueTarget(null);
    }
  }

  return {
    handleAdvanceIssueStatus,
    handleAdvanceStatus,
    handleReopenClosedUnmergedIssue,
    handleDeleteIssue,
    resolveDirtyWorkspaceDecision,
    closeoutDialog,
    resolveCloseoutDecision,
    remoteCloseRetryDialog,
    resolveRemoteCloseRetryDecision,
  };
}
