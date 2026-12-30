import type { ReactElement, ReactNode } from "react";

import { LoadingDialog } from "@/components/ui/loading-dialog";
import type { useI18n } from "../../../shared/i18n/i18n";
import { CompletionProgressDialog } from "../../../shared/issues/completion-progress-dialog";
import { DeleteProgressDialog } from "../../../shared/issues/delete-progress-dialog";
import { AgentMergePromptDialog } from "../agent-merge-prompt-dialog";
import type { AgentSessionListItem } from "../agent-session-commands";
import type { SessionLifecycleDialogProps } from "../use-session-lifecycle-actions";
import { LinkedIssueDeleteDialog } from "./linked-issue-delete-dialog";
import { StandaloneSessionDeleteDialog } from "./standalone-session-delete-dialog";
import { StandaloneWorktreeCompleteDialog } from "./standalone-worktree-complete-dialog";

type Messages = ReturnType<typeof useI18n>["messages"];

export interface SessionActionDialogsProps {
  messages: Messages;
  completionPrompts?: ReactNode;
  lifecycleDialogs: SessionLifecycleDialogProps;
  deleteTargetStandaloneSession: AgentSessionListItem | null;
  onDeleteStandaloneOpenChange: (open: boolean) => void;
  onConfirmDeleteStandalone: (deleteWorktree: boolean) => void;
  alertDialog?: ReactNode;
  confirmationDialog?: ReactNode;
}

export function SessionActionDialogs({
  messages,
  completionPrompts,
  lifecycleDialogs,
  deleteTargetStandaloneSession,
  onDeleteStandaloneOpenChange,
  onConfirmDeleteStandalone,
  alertDialog,
  confirmationDialog,
}: SessionActionDialogsProps): ReactElement {
  const showMergePromptLoading = lifecycleDialogs.isSubmittingMergePrompt;
  const activeCompletionProgress = lifecycleDialogs.issueCompletionProgress.open
    ? lifecycleDialogs.issueCompletionProgress
    : lifecycleDialogs.standaloneCompletionProgress;

  return (
    <>
      {completionPrompts}
      {showMergePromptLoading ? (
        <LoadingDialog
          open
          dismissible={false}
          message={messages.agentsFeature.completionSubmitting}
        />
      ) : lifecycleDialogs.deleteProgress.open ? (
        <DeleteProgressDialog {...lifecycleDialogs.deleteProgress} />
      ) : (
        <CompletionProgressDialog {...activeCompletionProgress} />
      )}
      <AgentMergePromptDialog
        open={lifecycleDialogs.isMergePromptOpen && !showMergePromptLoading}
        isSubmitting={lifecycleDialogs.isSubmittingMergePrompt}
        onClose={lifecycleDialogs.onCloseMergePrompt}
        onConfirm={lifecycleDialogs.onConfirmMergePrompt}
        messages={messages}
      />
      <StandaloneWorktreeCompleteDialog
        open={lifecycleDialogs.worktreeConfirmDialog !== null}
        workspaceBranch={
          lifecycleDialogs.worktreeConfirmDialog?.workspaceBranch ?? null
        }
        targetBranch={
          lifecycleDialogs.worktreeConfirmDialog?.targetBranch ?? null
        }
        onCancel={lifecycleDialogs.onCancelWorktreeComplete}
        onConfirm={lifecycleDialogs.onConfirmWorktreeComplete}
      />
      <StandaloneSessionDeleteDialog
        session={deleteTargetStandaloneSession}
        onOpenChange={onDeleteStandaloneOpenChange}
        onConfirm={onConfirmDeleteStandalone}
      />
      <LinkedIssueDeleteDialog
        session={lifecycleDialogs.deleteTargetLinkedSession}
        onOpenChange={lifecycleDialogs.onDeleteLinkedOpenChange}
        onConfirm={lifecycleDialogs.onConfirmDeleteLinked}
      />
      {alertDialog}
      {confirmationDialog}
    </>
  );
}
