import { IssueCompletionDirtyWorkspaceDialog } from "./issue-completion-dirty-workspace-dialog";
import { IssueCompletionCloseoutDialog } from "./issue-completion-closeout-dialog";
import type { CloseoutFlowDecision } from "./completion-flow-client";
import type { CloseoutDialogState } from "./use-closeout-prompt";
import type { DirtyWorkspaceDialogState } from "../use-issue-completion-resolution";
import type { DirtyWorkspaceOption } from "../issue-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import type { RemoteCloseDecision } from "../../../shared/issues/remote-close-types";
import { RemoteCloseRetryDialog } from "../../../shared/issues/remote-close-retry-dialog";
import type { RemoteCloseRetryDialogState } from "../../../shared/issues/use-remote-close-retry-prompt";

interface IssueCompletionPromptsProps {
  dirty: DirtyWorkspaceDialogState | null;
  closeout: CloseoutDialogState | null;
  remoteCloseRetry?: RemoteCloseRetryDialogState | null;
  onDirtyDecision: (
    decision: DirtyWorkspaceOption,
    branchName: string | null,
  ) => void;
  onCloseoutDecision: (decision: CloseoutFlowDecision | null) => void;
  onRemoteCloseRetryDecision?: (decision: RemoteCloseDecision) => void;
}

export function IssueCompletionPrompts({
  dirty,
  closeout,
  remoteCloseRetry = null,
  onDirtyDecision,
  onCloseoutDecision,
  onRemoteCloseRetryDecision,
}: IssueCompletionPromptsProps) {
  const { messages } = useI18n();
  return (
    <>
      {dirty ? (
        <IssueCompletionDirtyWorkspaceDialog
          title={messages.issues.completionDirtyTitle}
          message={messages.issues.completionDirtyMessage}
          branchName={dirty.branchName}
          branchNameEditable={dirty.branchNameEditable}
          branchNameLabel={messages.issues.completionBranchNameLabel}
          autoCommitLabel={messages.issues.completionAutoCommit}
          skipLabel={messages.issues.completionSkipDirty}
          cancelLabel={messages.issues.completionCancel}
          onDecision={onDirtyDecision}
        />
      ) : null}
      {closeout ? (
        <IssueCompletionCloseoutDialog
          state={closeout}
          onDecision={onCloseoutDecision}
        />
      ) : null}
      {onRemoteCloseRetryDecision ? (
        <RemoteCloseRetryDialog
          state={remoteCloseRetry}
          onConfirm={onRemoteCloseRetryDecision}
        />
      ) : null}
    </>
  );
}
