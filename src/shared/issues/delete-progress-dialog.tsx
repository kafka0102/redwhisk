import type { JSX } from "react";

import { LoadingDialog } from "@/components/ui/loading-dialog";
import {
  StepProgressDialog,
  type StepProgressItem,
} from "@/components/ui/step-progress-dialog";

export interface DeleteProgressDialogProps {
  open: boolean;
  title?: string;
  steps: readonly StepProgressItem[];
  activeStepIndex: number;
  fallbackMessage: string;
}

/**
 * 共享删除流程进度弹窗：
 * - `open === false`：不渲染
 * - `steps.length > 0`：不可关闭的多步 `StepProgressDialog`
 * - 无多步事件：不可关闭的单行 `LoadingDialog(fallbackMessage)`
 */
export function DeleteProgressDialog({
  open,
  title,
  steps,
  activeStepIndex,
  fallbackMessage,
}: DeleteProgressDialogProps): JSX.Element | null {
  if (!open) {
    return null;
  }

  if (steps.length > 0) {
    return (
      <StepProgressDialog
        open
        dismissible={false}
        title={title ?? fallbackMessage}
        steps={steps}
        activeStepIndex={activeStepIndex}
      />
    );
  }

  return <LoadingDialog open dismissible={false} message={fallbackMessage} />;
}
