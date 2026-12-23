import { useCallback, useState } from "react";

import { useI18n } from "../../shared/i18n/i18n";
import type { CompletionProgressDialogProps } from "../../shared/issues/completion-progress-dialog";
import { useCompletionProgress } from "../../shared/issues/use-completion-progress";

interface StandaloneTarget {
  projectId: number;
  sessionId: number;
}

export interface UseStandaloneCompletionProgressResult {
  startTarget: (projectId: number, sessionId: number) => void;
  setFlowLoading: (loading: boolean) => void;
  clearTarget: () => void;
  dismissProgress: () => void;
  progressDialogProps: CompletionProgressDialogProps;
}

/**
 * 适配独立 Session 完成流的 `completion-progress` 事件与 `onLoadingChange` 显隐，
 * 仅在 `waiting_auto_commit` 阶段开放关闭按钮并在退出或跨轮后自动复位。
 */
export function useStandaloneCompletionProgress(
  isWaitingAutoCommit: boolean,
): UseStandaloneCompletionProgressResult {
  const { messages, t } = useI18n();
  const [target, setTarget] = useState<StandaloneTarget | null>(null);
  const [isFlowLoading, setIsFlowLoading] = useState(false);

  const progress = useCompletionProgress({
    scope: "standalone_session",
    projectId: target?.projectId ?? null,
    sessionId: target?.sessionId ?? null,
    active: isFlowLoading,
    isWaitingAutoCommit,
  });

  const startTarget = useCallback((projectId: number, sessionId: number) => {
    setTarget({ projectId, sessionId });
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
      title: t("completionProgress.titles.standaloneWorktree"),
      steps: progress.steps,
      activeStepIndex: progress.activeStepIndex,
      fallbackMessage: messages.agentsFeature.completionSubmitting,
      closeLabel: messages.agentsFeature.closeCompletionLoading,
      onDismiss: progress.dismiss,
    },
  };
}
