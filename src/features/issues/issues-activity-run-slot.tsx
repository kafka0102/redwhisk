import type { JSX } from "react";

import { LoadingDialog } from "@/components/ui/loading-dialog";
import { StepProgressDialog } from "@/components/ui/step-progress-dialog";
import {
  DeleteProgressDialog,
  type DeleteProgressDialogProps,
} from "../../shared/issues/delete-progress-dialog";
import type { StartAgentSessionResult } from "./issue-commands";
import type { AttachmentPreviewState } from "./issue-activity-types";
import { IssueAttachmentPreviewDialog } from "./issue-form/issue-attachment-preview-dialog";
import { IssueRunDialog } from "./issue-run/issue-run-dialog";
import type { IssueStartAttemptContext } from "./issue-run/issue-run-submit";
import type { RunDialogIssue } from "./use-issue-run-dialog";
import type { IssueSessionStartProgressState } from "./use-issue-session-start-progress";

interface IssuesActivityRunSlotProps {
  projectId: number;
  projectDefaultWorkflowId: number | null;
  worktreeSetupCommand: string;
  runDialogIssue: RunDialogIssue | null;
  isStartingSession: boolean;
  sessionStartProgress: IssueSessionStartProgressState;
  deleteProgressDialogProps: DeleteProgressDialogProps;
  isAdvancingStatus: boolean;
  updatingStatusMessage: string;
  attachmentPreview: AttachmentPreviewState | null;
  onCloseRunDialog: () => void;
  onStartAttempt: (context: IssueStartAttemptContext) => void;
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
  sessionStartProgress,
  deleteProgressDialogProps,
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
        <StepProgressDialog
          open
          title={sessionStartProgress.title}
          steps={sessionStartProgress.steps}
          activeStepIndex={sessionStartProgress.activeIndex}
        />
      ) : null}
      <DeleteProgressDialog {...deleteProgressDialogProps} />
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
