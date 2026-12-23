import { useCallback, useState } from "react";

import { useI18n } from "../../shared/i18n/i18n";
import type { CompletionProgressView } from "../../shared/issues/completion-progress-model";
import type { CompletionProgressDialogProps } from "../../shared/issues/completion-progress-dialog";
import { useCompletionProgress } from "../../shared/issues/use-completion-progress";
import type { TFunction } from "i18next";

function buildReviewTransitionView(t: TFunction): CompletionProgressView {
  return {
    title: t("completionProgress.titles.noMerge"),
    activeStepIndex: 0,
    steps: [
      {
        key: "detecting_workspace",
        label: t("completionProgress.steps.detectingWorkspace"),
        detail: t("completionProgress.details.preparingReview"),
        status: "active",
      },
    ],
  };
}

export type IssueCompletionDialogMode =
  | "flow"
  | "review_transition"
  | "no_session";

interface IssueCompletionTarget {
  projectId: number;
  issueId: number;
  mode: IssueCompletionDialogMode;
}

export interface UseIssuesCompletionDialogStateResult {
  startCompletion: (
    projectId: number,
    issueId: number,
    mode: IssueCompletionDialogMode,
  ) => void;
  showCompletionLoadingDialog: () => void;
  hideCompletionLoadingDialog: () => void;
  setWaitingAutoCommit: (waiting: boolean) => void;
  completionDialogProps: CompletionProgressDialogProps;
}

/**
 * 聚合 Issues 看板（关联 Session 完成、`running -> completed` 过渡、无 Session 完成）
 * 的完成进度状态与共享 `CompletionProgressDialog` 属性，确保单一弹窗与零双层遮罩。
 */
export function useIssuesCompletionDialogState(): UseIssuesCompletionDialogStateResult {
  const { messages, t } = useI18n();
  const [target, setTarget] = useState<IssueCompletionTarget | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [isWaitingAutoCommit, setIsWaitingAutoCommitState] = useState(false);

  const progress = useCompletionProgress({
    scope: target?.mode === "no_session" ? "issue_no_session" : "issue_flow",
    projectId: target?.projectId ?? null,
    issueId: target?.issueId ?? null,
    active: isOpen,
    isWaitingAutoCommit,
  });

  const startCompletion = useCallback(
    (projectId: number, issueId: number, mode: IssueCompletionDialogMode) => {
      setTarget({ projectId, issueId, mode });
      setIsOpen(true);
      setIsWaitingAutoCommitState(false);
    },
    [],
  );

  const showCompletionLoadingDialog = useCallback(() => {
    setIsOpen(true);
  }, []);

  const hideCompletionLoadingDialog = useCallback(() => {
    setIsOpen(false);
    setIsWaitingAutoCommitState(false);
    setTarget((prev) =>
      prev?.mode === "review_transition" ? { ...prev, mode: "flow" } : prev,
    );
  }, []);

  const setWaitingAutoCommit = useCallback((waiting: boolean) => {
    setIsWaitingAutoCommitState(waiting);
  }, []);

  const hasEvents = progress.steps.length > 0;
  const reviewView =
    !hasEvents && target?.mode === "review_transition"
      ? buildReviewTransitionView(t)
      : null;

  return {
    startCompletion,
    showCompletionLoadingDialog,
    hideCompletionLoadingDialog,
    setWaitingAutoCommit,
    completionDialogProps: {
      open: isOpen && !progress.dismissed,
      isWaitingAutoCommit,
      title: reviewView ? reviewView.title : (progress.title ?? undefined),
      steps: reviewView ? reviewView.steps : progress.steps,
      activeStepIndex: reviewView
        ? reviewView.activeStepIndex
        : progress.activeStepIndex,
      fallbackMessage:
        target?.mode === "no_session"
          ? messages.issues.updatingStatus
          : messages.issues.completionSubmitting,
      closeLabel: messages.issues.closeCompletionLoading,
      onDismiss: progress.dismiss,
    },
  };
}
