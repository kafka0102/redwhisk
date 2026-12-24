import { useId, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmContent } from "@/components/ui/confirm-dialog";
import { Dialog, DialogFooter } from "@/components/ui/dialog";

import { useI18n } from "../../../shared/i18n/i18n";
import type {
  EditRemoteSyncDecision,
  EditRemoteSyncRetryDialogState,
} from "../use-issue-edit-remote-sync-retry";

export interface IssueEditRemoteSyncRetryDialogProps {
  state: EditRemoteSyncRetryDialogState | null;
  onDecision: (decision: EditRemoteSyncDecision) => void;
}

function IssueEditRemoteSyncRetryDialogContent({
  state,
  onDecision,
}: {
  state: EditRemoteSyncRetryDialogState;
  onDecision: (decision: EditRemoteSyncDecision) => void;
}): ReactNode {
  const { t } = useI18n();
  const checkboxId = useId();
  const [retryChecked, setRetryChecked] = useState(true);
  const trimmedDetail = state.detail.trim();
  const showDetail =
    trimmedDetail.length > 0 && trimmedDetail !== state.reasonMessage.trim();

  return (
    <ConfirmContent
      title={t("editRemoteSync.title")}
      message={t("editRemoteSync.description")}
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
                {t("editRemoteSync.failedTargetsLabel")}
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
              {t("editRemoteSync.retryCheckbox")}
            </label>
          </div>
        </div>
      }
      footer={
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onDecision("cancel")}
          >
            {t("editRemoteSync.cancel")}
          </Button>
          <Button
            type="button"
            onClick={() => onDecision(retryChecked ? "retry" : "skip")}
          >
            {t("editRemoteSync.confirm")}
          </Button>
        </DialogFooter>
      }
    />
  );
}

export function IssueEditRemoteSyncRetryDialog({
  state,
  onDecision,
}: IssueEditRemoteSyncRetryDialogProps): ReactNode {
  return (
    <Dialog
      open={state !== null}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onDecision("cancel");
        }
      }}
    >
      {state ? (
        <IssueEditRemoteSyncRetryDialogContent
          key={state.attemptId}
          state={state}
          onDecision={onDecision}
        />
      ) : null}
    </Dialog>
  );
}
