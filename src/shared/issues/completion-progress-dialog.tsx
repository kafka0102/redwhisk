import type { JSX } from "react";

import { LoadingDialog } from "@/components/ui/loading-dialog";
import {
  StepProgressDialog,
  type StepProgressItem,
} from "@/components/ui/step-progress-dialog";
import { useI18n } from "../i18n/i18n";
import { buildWaitingAutoCommitView } from "./completion-progress-model";

export interface CompletionProgressDialogProps {
  open: boolean;
  isWaitingAutoCommit?: boolean;
  title?: string;
  steps: readonly StepProgressItem[];
  activeStepIndex: number;
  fallbackMessage: string;
  closeLabel?: string;
  onDismiss?: () => void;
}

/**
 * 共享完成流程进度弹窗：
 * - `isWaitingAutoCommit === true`：唯一可手动关闭的 `StepProgressDialog`
 * - `steps.length > 0`：不可关闭的多步 `StepProgressDialog`
 * - 无多步事件：不可关闭的单行 `LoadingDialog`
 */
export function CompletionProgressDialog({
  open,
  isWaitingAutoCommit = false,
  title,
  steps,
  activeStepIndex,
  fallbackMessage,
  closeLabel,
  onDismiss,
}: CompletionProgressDialogProps): JSX.Element | null {
  const { t } = useI18n();

  if (!open) {
    return null;
  }

  if (isWaitingAutoCommit) {
    const waiting = buildWaitingAutoCommitView(t);
    return (
      <StepProgressDialog
        open
        dismissible
        closeLabel={closeLabel}
        title={waiting.title}
        steps={waiting.steps}
        activeStepIndex={waiting.activeStepIndex}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            onDismiss?.();
          }
        }}
      />
    );
  }

  if (steps.length > 0) {
    return (
      <StepProgressDialog
        open
        dismissible={false}
        title={title ?? t("completionProgress.titles.noMerge")}
        steps={steps}
        activeStepIndex={activeStepIndex}
      />
    );
  }

  return <LoadingDialog open dismissible={false} message={fallbackMessage} />;
}
