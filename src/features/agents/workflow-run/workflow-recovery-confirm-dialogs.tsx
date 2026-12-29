import type { ReactElement } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useI18n } from "../../../shared/i18n/i18n";

export type WorkflowRecoveryConfirmKind = "skip_failed" | "cancel_run";

export interface WorkflowRecoveryConfirmDialogsProps {
  open: boolean;
  kind: WorkflowRecoveryConfirmKind | null;
  targetNodeName?: string | null;
  workflowName?: string | null;
  isSubmitting?: boolean;
  errorMessage?: string | null;
  onCancel: () => void;
  onConfirm: () => Promise<void> | void;
}

/**
 * 工作流失败恢复危险操作二次确认弹窗：「跳过失败并继续」与「取消工作流」。
 */
export function WorkflowRecoveryConfirmDialogs({
  open,
  kind,
  targetNodeName = null,
  workflowName = null,
  isSubmitting = false,
  errorMessage = null,
  onCancel,
  onConfirm,
}: WorkflowRecoveryConfirmDialogsProps): ReactElement {
  const { t } = useI18n();
  const isOpen = open && kind !== null;
  const isSkipFailed = kind === "skip_failed";
  const displayName = (isSkipFailed ? targetNodeName : workflowName) ?? "-";

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !isSubmitting) {
          onCancel();
        }
      }}
    >
      <DialogContent className="sm:max-w-md" showCloseButton={false}>
        {isOpen ? (
          <div className="flex flex-col gap-3">
            <DialogHeader>
              <DialogTitle>
                {t(
                  isSkipFailed
                    ? "agentsFeature.workflowRun.skipFailedDialogTitle"
                    : "agentsFeature.workflowRun.cancelRunDialogTitle",
                )}
              </DialogTitle>
              <DialogDescription>
                {t(
                  isSkipFailed
                    ? "agentsFeature.workflowRun.skipFailedDialogDescription"
                    : "agentsFeature.workflowRun.cancelRunDialogDescription",
                  { name: displayName },
                )}
              </DialogDescription>
            </DialogHeader>
            {errorMessage ? (
              <p className="text-xs text-destructive" role="alert">
                {errorMessage}
              </p>
            ) : null}
            <DialogFooter>
              <Button
                disabled={isSubmitting}
                type="button"
                variant="secondary"
                onClick={onCancel}
              >
                {t("agentsFeature.workflowRun.dialogCancel")}
              </Button>
              <Button
                disabled={isSubmitting}
                type="button"
                variant="destructive"
                onClick={() => {
                  void onConfirm();
                }}
              >
                {t(
                  isSkipFailed
                    ? "agentsFeature.workflowRun.skipFailedDialogConfirm"
                    : "agentsFeature.workflowRun.cancelRunDialogConfirm",
                )}
              </Button>
            </DialogFooter>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
