import { useCallback, useState } from "react";

import { useI18n } from "../../shared/i18n/i18n";
import type { CompletionProgressDialogProps } from "../../shared/issues/completion-progress-dialog";
import { useCompletionProgress } from "../../shared/issues/use-completion-progress";

interface IssueFlowTarget {
  projectId: number;
  issueId: number;
}

export interface UseAgentIssueCompletionProgressResult {
  startTarget: (projectId: number, issueId: number) => void;
  setFlowLoading: (loading: boolean) => void;
  clearTarget: () => void;
  dismissProgress: () => void;
  progressDialogProps: CompletionProgressDialogProps;
}

/**
 * 适配 Agents 视图关联 Issue 完成流的 `completion-progress` 事件与 `onLoadingChange` 显隐，
 * 避免继续以外层常亮 `isCompletingClean` 直接驱动弹窗造成决策期间双层遮罩。
 */
export function useAgentIssueCompletionProgress(
  isWaitingAutoCommit: boolean,
): UseAgentIssueCompletionProgressResult {
  const { messages } = useI18n();
  const [target, setTarget] = useState<IssueFlowTarget | null>(null);
  const [isFlowLoading, setIsFlowLoading] = useState(false);

  const progress = useCompletionProgress({
    scope: "issue_flow",
    projectId: target?.projectId ?? null,
    issueId: target?.issueId ?? null,
    active: isFlowLoading,
    isWaitingAutoCommit,
  });

  const startTarget = useCallback((projectId: number, issueId: number) => {
    setTarget({ projectId, issueId });
  }, []);

  const setFlowLoading = useCallback((loading: boolean) => {
    setIsFlowLoading(loading);
  }, []);

  const clearTarget = useCallback(() => {
    setIsFlowLoading(false);
    setTarget(null);
  }, []);

  const open = isFlowLoading && !(isWaitingAutoCommit && progress.dismissed);

  return {
    startTarget,
    setFlowLoading,
    clearTarget,
    dismissProgress: progress.dismiss,
    progressDialogProps: {
      open,
      isWaitingAutoCommit,
      title: progress.title ?? undefined,
      steps: progress.steps,
      activeStepIndex: progress.activeStepIndex,
      fallbackMessage: messages.agentsFeature.completionSubmitting,
      closeLabel: messages.agentsFeature.closeCompletionLoading,
      onDismiss: progress.dismiss,
    },
  };
}
