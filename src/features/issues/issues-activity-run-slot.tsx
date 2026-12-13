import type { JSX } from "react";

import { LoadingDialog } from "@/components/ui/loading-dialog";
import type { StartAgentSessionResult } from "./issue-commands";
import type { AttachmentPreviewState } from "./issue-activity-types";
import { IssueAttachmentPreviewDialog } from "./issue-form/issue-attachment-preview-dialog";
import { IssueRunDialog } from "./issue-run/issue-run-dialog";
import type { RunDialogIssue } from "./use-issue-run-dialog";

interface IssuesActivityRunSlotProps {
  projectId: number;
  projectDefaultWorkflowId: number | null;
  worktreeSetupCommand: string;
  runDialogIssue: RunDialogIssue | null;
  isStartingSession: boolean;
  sessionStartingMessage: string;
  isDeletingIssue: boolean;
  deletingIssueMessage: string;
  isAdvancingStatus: boolean;
  updatingStatusMessage: string;
  attachmentPreview: AttachmentPreviewState | null;
  onCloseRunDialog: () => void;
  onStartAttempt: () => void;
  onStartError: () => void;
  onStarted: (result: StartAgentSessionResult) => void | Promise<void>;
  onCloseAttachmentPreview: () => void;
}

export function IssuesActivityRunSlot({
  projectId,
  projectDefaultWorkflowId,
  worktreeSetupCommand,
  runDialogIssue,
  isStartingSession,
  sessionStartingMessage,
  isDeletingIssue,
  deletingIssueMessage,
  isAdvancingStatus,
  updatingStatusMessage,
  attachmentPreview,
  onCloseRunDialog,
  onStartAttempt,
  onStartError,
  onStarted,
  onCloseAttachmentPreview,
}: IssuesActivityRunSlotProps): JSX.Element {
  return (
    <>
      {runDialogIssue ? (
        <IssueRunDialog
          issue={runDialogIssue}
          projectDefaultWorkflowId={projectDefaultWorkflowId}
          projectId={projectId}
          worktreeSetupCommand={worktreeSetupCommand}
          hidden={isStartingSession}
          onClose={onCloseRunDialog}
          onStartAttempt={onStartAttempt}
          onStartError={onStartError}
          onStarted={onStarted}
        />
      ) : null}
      {isStartingSession ? (
        <LoadingDialog
          open
          dismissible={false}
          message={sessionStartingMessage}
        />
      ) : null}
      {isDeletingIssue ? (
        <LoadingDialog
          open
          dismissible={false}
          message={deletingIssueMessage}
        />
      ) : null}
      {isAdvancingStatus ? (
        <LoadingDialog
          open
          dismissible={false}
          message={updatingStatusMessage}
        />
      ) : null}
      {attachmentPreview ? (
        <IssueAttachmentPreviewDialog
          preview={attachmentPreview}
          onClose={onCloseAttachmentPreview}
        />
      ) : null}
    </>
  );
}
