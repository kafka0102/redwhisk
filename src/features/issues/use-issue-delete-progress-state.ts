import { useCallback, useState } from "react";

import type { DeleteProgressDialogProps } from "../../shared/issues/delete-progress-dialog";
import { useDeleteProgress } from "../../shared/issues/use-delete-progress";

export interface IssueDeleteTarget {
  projectId: number;
  issueId: number;
}

export interface UseIssueDeleteProgressStateResult {
  deletingIssueTarget: IssueDeleteTarget | null;
  isDeletingIssue: boolean;
  setDeletingIssueTarget: (target: IssueDeleteTarget | null) => void;
  startDeletingIssue: (projectId: number, issueId: number) => void;
  clearDeletingIssue: () => void;
  deleteProgressDialogProps: DeleteProgressDialogProps;
}

/**
 * 聚合 Issues 看板删除 Issue 的 `delete-progress` 订阅状态与弹窗属性，
 * 复用存量 `messages.issues.deletingIssue` 作为首条事件到达前的兜底文案。
 */
export function useIssueDeleteProgressState(
  fallbackMessage: string,
): UseIssueDeleteProgressStateResult {
  const [deletingIssueTarget, setDeletingIssueTargetState] =
    useState<IssueDeleteTarget | null>(null);

  const progress = useDeleteProgress({
    scope: "issue",
    projectId: deletingIssueTarget?.projectId ?? null,
    issueId: deletingIssueTarget?.issueId ?? null,
    active: deletingIssueTarget !== null,
  });
  const resetProgress = progress.reset;

  const setDeletingIssueTarget = useCallback(
    (target: IssueDeleteTarget | null) => {
      resetProgress();
      setDeletingIssueTargetState(target);
    },
    [resetProgress],
  );

  const startDeletingIssue = useCallback(
    (projectId: number, issueId: number) => {
      setDeletingIssueTarget({ projectId, issueId });
    },
    [setDeletingIssueTarget],
  );

  const clearDeletingIssue = useCallback(() => {
    setDeletingIssueTarget(null);
  }, [setDeletingIssueTarget]);

  const isDeletingIssue = deletingIssueTarget !== null;

  return {
    deletingIssueTarget,
    isDeletingIssue,
    setDeletingIssueTarget,
    startDeletingIssue,
    clearDeletingIssue,
    deleteProgressDialogProps: {
      open: isDeletingIssue,
      title: progress.title ?? undefined,
      steps: progress.steps,
      activeStepIndex: progress.activeStepIndex,
      fallbackMessage,
    },
  };
}
