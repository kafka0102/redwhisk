import type { ConfirmDialogOptions } from "@/components/ui/confirm-dialog";

import {
  confirmReturnToBacklogPrompts,
  type ConfirmReturnToBacklogMessages,
} from "../../../shared/issues/issue-backlog-commands";
import {
  getIssueStageLabel,
  ISSUE_STAGE_RANK,
} from "../../../shared/issues/issue-stages";
import {
  getIssueWorktreeStatus,
  type IssueRecord,
  type IssueStatus,
} from "../issue-commands";

export function isIssueStatusOptionDisabled({
  currentStatus,
  targetStatus,
  canReopenRunning,
}: {
  currentStatus: IssueStatus;
  targetStatus: IssueStatus;
  canReopenRunning: boolean;
}): boolean {
  if (targetStatus === currentStatus) {
    return true;
  }
  if (currentStatus === "completed") {
    if (targetStatus === "backlog") {
      return false;
    }
    if (targetStatus === "running") {
      return !canReopenRunning;
    }
    return true;
  }
  if (currentStatus === "cancelled") {
    return targetStatus !== "backlog" && targetStatus !== "planning";
  }
  return false;
}

function isBackwardStatusTransition(
  currentStatus: IssueStatus,
  targetStatus: IssueStatus,
): boolean {
  if (
    currentStatus === "blocked" &&
    (targetStatus === "running" || targetStatus === "review")
  ) {
    return false;
  }
  if (currentStatus === "planning" && targetStatus === "backlog") {
    return false;
  }
  return ISSUE_STAGE_RANK[targetStatus] < ISSUE_STAGE_RANK[currentStatus];
}

export type IssueStatusTransitionConfirmResult =
  | { confirmed: false }
  | { confirmed: true; shouldDeleteWorktree: boolean };

export async function confirmIssueStatusTransition({
  projectId,
  currentIssue,
  targetStatus,
  messages,
  t,
  confirm,
}: {
  projectId: number;
  currentIssue: IssueRecord;
  targetStatus: IssueStatus;
  messages: {
    issues: ConfirmReturnToBacklogMessages & {
      confirmCompleteWhileRunning: string;
      confirmMoveBackToStatus: (statusLabel: string) => string;
    };
  };
  t: (key: string) => string;
  confirm: (options: ConfirmDialogOptions) => Promise<boolean>;
}): Promise<IssueStatusTransitionConfirmResult> {
  if (
    targetStatus === "completed" &&
    currentIssue.linkedSessionStatus === "running"
  ) {
    const confirmed = await confirm({
      message: messages.issues.confirmCompleteWhileRunning,
    });
    return confirmed
      ? { confirmed: true, shouldDeleteWorktree: false }
      : { confirmed: false };
  }

  if (targetStatus === "backlog" && currentIssue.status !== "planning") {
    return confirmReturnToBacklogPrompts({
      projectId,
      issueId: currentIssue.id,
      isLinkedSessionRunning: currentIssue.linkedSessionStatus === "running",
      messages,
      confirm,
      getWorktreeStatus: getIssueWorktreeStatus,
    });
  }

  if (targetStatus === "planning") {
    if (currentIssue.linkedSessionId != null) {
      const confirmed = await confirm({
        message:
          currentIssue.linkedSessionStatus === "running"
            ? t("issues.confirmTerminateAndMoveToPlanning")
            : t("issues.confirmCleanupSessionAndMoveToPlanning"),
      });
      return confirmed
        ? { confirmed: true, shouldDeleteWorktree: false }
        : { confirmed: false };
    }
    if (currentIssue.status === "cancelled") {
      return { confirmed: true, shouldDeleteWorktree: false };
    }
  }

  if (
    targetStatus === "blocked" &&
    currentIssue.linkedSessionStatus === "running"
  ) {
    const confirmed = await confirm({
      message: t("issues.confirmPauseSessionAndBlock"),
    });
    return confirmed
      ? { confirmed: true, shouldDeleteWorktree: false }
      : { confirmed: false };
  }

  if (targetStatus === "cancelled" && currentIssue.linkedSessionId != null) {
    const confirmed = await confirm({
      message: t("issues.confirmCancelIssueWithSession"),
    });
    return confirmed
      ? { confirmed: true, shouldDeleteWorktree: false }
      : { confirmed: false };
  }

  if (isBackwardStatusTransition(currentIssue.status, targetStatus)) {
    const confirmed = await confirm({
      message: messages.issues.confirmMoveBackToStatus(
        getIssueStageLabel(targetStatus, t),
      ),
    });
    return confirmed
      ? { confirmed: true, shouldDeleteWorktree: false }
      : { confirmed: false };
  }

  return { confirmed: true, shouldDeleteWorktree: false };
}
