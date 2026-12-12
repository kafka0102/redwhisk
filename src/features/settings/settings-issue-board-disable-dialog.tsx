import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui";
import { useI18n } from "../../shared/i18n/i18n";

export interface PendingBoardStageDisable {
  stage: "planning" | "blocked";
  count: number;
}

interface SettingsIssueBoardDisableDialogProps {
  target: PendingBoardStageDisable | null;
  isSubmitting: boolean;
  onCancel: () => void;
  onConfirm: (target: PendingBoardStageDisable) => void;
}

export function SettingsIssueBoardDisableDialog({
  target,
  isSubmitting,
  onCancel,
  onConfirm,
}: SettingsIssueBoardDisableDialogProps) {
  const { t } = useI18n();

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open && !isSubmitting) {
          onCancel();
        }
      }}
    >
      {target ? (
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>
              {t("settings.issueBoard.disableDialogTitle", {
                stage: t(`issues.${target.stage}`),
              })}
            </DialogTitle>
            <DialogDescription>
              {t("settings.issueBoard.disableDialogDescription", {
                count: target.count,
                stage: t(`issues.${target.stage}`),
              })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={isSubmitting}
              onClick={onCancel}
            >
              {t("settings.issueBoard.disableDialogCancel")}
            </Button>
            <Button
              type="button"
              disabled={isSubmitting}
              onClick={() => onConfirm(target)}
            >
              {t("settings.issueBoard.disableDialogConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
