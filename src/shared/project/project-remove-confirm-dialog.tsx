import { useId, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { getCommandErrorMessage } from "../commands/command-error";
import { useI18n } from "../i18n/i18n";

export interface ProjectRemoveConfirmDialogProps {
  open: boolean;
  projectName: string;
  onOpenChange: (open: boolean) => void;
  onConfirm: (purgeHistory: boolean) => Promise<void>;
  defaultPurgeHistory?: boolean;
}

export function ProjectRemoveConfirmDialog({
  open,
  projectName,
  onOpenChange,
  onConfirm,
  defaultPurgeHistory = false,
}: ProjectRemoveConfirmDialogProps): ReactNode {
  const { t } = useI18n();
  const checkboxLabelId = useId();
  const [purgeHistory, setPurgeHistory] = useState(defaultPurgeHistory);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [seenOpen, setSeenOpen] = useState(open);
  const [seenDefaultPurgeHistory, setSeenDefaultPurgeHistory] =
    useState(defaultPurgeHistory);

  if (open !== seenOpen || defaultPurgeHistory !== seenDefaultPurgeHistory) {
    const becameOpen = open && !seenOpen;
    const defaultChanged = defaultPurgeHistory !== seenDefaultPurgeHistory;
    setSeenOpen(open);
    setSeenDefaultPurgeHistory(defaultPurgeHistory);
    if (becameOpen || defaultChanged) {
      setPurgeHistory(defaultPurgeHistory);
      setErrorMessage(null);
    }
  }

  const trimmedName = projectName.trim();
  const title = trimmedName
    ? t("projectRemoveDialog.title", { projectName: trimmedName })
    : t("projectRemoveDialog.titleFallback");
  const checkboxLabel = t("projectRemoveDialog.purgeCheckboxLabel");

  async function handleConfirm() {
    if (isSubmitting) {
      return;
    }

    setErrorMessage(null);
    setIsSubmitting(true);
    try {
      await onConfirm(purgeHistory);
      onOpenChange(false);
    } catch (error: unknown) {
      setErrorMessage(getCommandErrorMessage(error, t));
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!isSubmitting) {
          onOpenChange(nextOpen);
        }
      }}
    >
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {t("projectRemoveDialog.keepHistoryDescription")}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          <label
            className="flex cursor-pointer items-start gap-2 text-sm leading-snug"
            htmlFor={checkboxLabelId}
          >
            <Checkbox
              id={checkboxLabelId}
              className="mt-0.5"
              checked={purgeHistory}
              disabled={isSubmitting}
              onCheckedChange={(value) => setPurgeHistory(value === true)}
            />
            <span>{checkboxLabel}</span>
          </label>

          {purgeHistory ? (
            <div className="rounded-[var(--radius-control)] border border-[var(--color-danger-border)] bg-[var(--color-danger-muted)] px-3 py-2 text-xs leading-relaxed text-[var(--color-danger)]">
              {t("projectRemoveDialog.purgeWarning")}
            </div>
          ) : null}

          {errorMessage ? (
            <p
              className="rounded-[var(--radius-control)] border border-[var(--color-danger-border)] bg-[var(--color-danger-muted)] px-3 py-2 text-xs leading-relaxed text-[var(--color-danger)]"
              role="alert"
            >
              {errorMessage}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="secondary"
            disabled={isSubmitting}
            onClick={() => onOpenChange(false)}
          >
            {t("projectRemoveDialog.cancel")}
          </Button>
          <Button
            type="button"
            variant={purgeHistory ? "destructive" : "default"}
            disabled={isSubmitting}
            onClick={() => void handleConfirm()}
          >
            {purgeHistory
              ? t("projectRemoveDialog.confirmPurge")
              : t("projectRemoveDialog.confirmRemove")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
