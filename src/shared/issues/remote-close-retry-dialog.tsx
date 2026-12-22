import { useId, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmContent } from "@/components/ui/confirm-dialog";
import { Dialog, DialogFooter } from "@/components/ui/dialog";

import { useI18n } from "../i18n/i18n";
import type { RemoteCloseDecision } from "./remote-close-types";
import type { RemoteCloseRetryDialogState } from "./use-remote-close-retry-prompt";

export interface RemoteCloseRetryDialogProps {
  state: RemoteCloseRetryDialogState | null;
  onConfirm: (decision: RemoteCloseDecision) => void;
}

function RemoteCloseRetryDialogContent({
  state,
  onConfirm,
}: {
  state: RemoteCloseRetryDialogState;
  onConfirm: (decision: RemoteCloseDecision) => void;
}): ReactNode {
  const { t } = useI18n();
  const checkboxId = useId();
  const [retryChecked, setRetryChecked] = useState(true);
  const trimmedDetail = state.detail.trim();
  const showDetail =
    trimmedDetail.length > 0 && trimmedDetail !== state.reasonMessage.trim();

  return (
    <ConfirmContent
      title={t("completionRemoteClose.title")}
      message={t("completionRemoteClose.description")}
      body={
        <div className="flex flex-col gap-3 text-sm">
          <div className="flex flex-col gap-1">
            <p className="font-medium text-destructive">
              {state.reasonMessage}
            </p>
            {showDetail ? (
              <p className="text-xs break-words text-muted-foreground">
                {trimmedDetail}
              </p>
            ) : null}
          </div>
          {state.failedTargets.length > 0 ? (
            <div className="flex flex-col gap-1">
              <p className="text-xs font-medium text-muted-foreground">
                {t("completionRemoteClose.failedTargetsLabel")}
              </p>
              <ul className="list-inside list-disc space-y-0.5 text-xs break-words text-foreground">
                {state.failedTargets.map((target, index) => (
                  <li key={`${index}:${target}`}>{target}</li>
                ))}
              </ul>
            </div>
          ) : null}
          <div className="flex items-center gap-2 pt-1">
            <Checkbox
              id={checkboxId}
              checked={retryChecked}
              onCheckedChange={(value) => setRetryChecked(value === true)}
            />
            <label htmlFor={checkboxId} className="cursor-pointer select-none">
              {t("completionRemoteClose.retryCheckbox")}
            </label>
          </div>
        </div>
      }
      footer={
        <DialogFooter>
          <Button
            type="button"
            onClick={() => onConfirm(retryChecked ? "retry" : "skip")}
          >
            {t("completionRemoteClose.confirm")}
          </Button>
        </DialogFooter>
      }
    />
  );
}

export function RemoteCloseRetryDialog({
  state,
  onConfirm,
}: RemoteCloseRetryDialogProps): ReactNode {
  return (
    <Dialog
      disablePointerDismissal
      open={state !== null}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          return;
        }
      }}
    >
      {state ? (
        <RemoteCloseRetryDialogContent
          key={state.attemptId}
          state={state}
          onConfirm={onConfirm}
        />
      ) : null}
    </Dialog>
  );
}
