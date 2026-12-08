import type { ReactNode } from "react";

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

export interface StandaloneWorktreeCompleteDialogProps {
  open: boolean;
  workspaceBranch: string | null;
  targetBranch: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

export function StandaloneWorktreeCompleteDialog({
  open,
  workspaceBranch,
  targetBranch,
  onCancel,
  onConfirm,
}: StandaloneWorktreeCompleteDialogProps): ReactNode {
  const { messages, t } = useI18n();

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onCancel();
        }
      }}
    >
      <DialogContent
        className="w-full gap-3 sm:max-w-[420px]"
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>
            {t("agentsFeature.standaloneCompleteDialogTitle")}
          </DialogTitle>
          <DialogDescription>
            {t("agentsFeature.standaloneCompleteDialogDescription")}
          </DialogDescription>
        </DialogHeader>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          <dt className="text-muted-foreground">
            {t("agentsFeature.standaloneCompleteWorkBranch")}
          </dt>
          <dd>
            <code>
              {workspaceBranch?.trim() || messages.agentsFeature.dash}
            </code>
          </dd>
          <dt className="text-muted-foreground">
            {t("agentsFeature.standaloneCompleteTargetBranch")}
          </dt>
          <dd>
            <code>{targetBranch?.trim() || messages.agentsFeature.dash}</code>
          </dd>
        </dl>
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onCancel}>
            {t("agentsFeature.standaloneCompleteCancel")}
          </Button>
          <Button type="button" onClick={onConfirm}>
            {t("agentsFeature.standaloneCompleteConfirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
