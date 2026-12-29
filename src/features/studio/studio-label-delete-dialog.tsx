import { useEffect, useRef, useState, type ReactElement } from "react";

import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui";
import { getCommandErrorMessage } from "../../shared/commands/command-error";
import {
  deleteProjectLabel,
  getProjectLabelDeleteImpact,
  type ProjectLabelDeleteImpact,
  type ProjectLabelRecord,
} from "../../shared/commands/label-commands";
import { useI18n } from "../../shared/i18n/i18n";

interface StudioLabelDeleteDialogProps {
  label: ProjectLabelRecord | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted: (labelId: number) => void;
}

interface ImpactState {
  labelId: number;
  status: "ready" | "error";
  impact: ProjectLabelDeleteImpact | null;
  errorMessage: string | null;
}

export function StudioLabelDeleteDialog({
  label,
  open,
  onOpenChange,
  onDeleted,
}: StudioLabelDeleteDialogProps): ReactElement {
  const { t } = useI18n();
  const [impactState, setImpactState] = useState<ImpactState | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const labelId = open ? (label?.id ?? null) : null;

  useEffect(() => {
    if (labelId === null) {
      return;
    }
    let cancelled = false;
    void getProjectLabelDeleteImpact({ id: labelId })
      .then((impact) => {
        if (cancelled) return;
        setImpactState({
          labelId,
          status: "ready",
          impact,
          errorMessage: null,
        });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setImpactState({
          labelId,
          status: "error",
          impact: null,
          errorMessage: getCommandErrorMessage(error, t),
        });
      });

    return () => {
      cancelled = true;
    };
  }, [labelId, t]);

  const isCurrent = labelId !== null && impactState?.labelId === labelId;
  const loadState =
    labelId === null ? "idle" : isCurrent ? impactState.status : "loading";
  const impact = isCurrent ? impactState.impact : null;
  const loadError = isCurrent ? impactState.errorMessage : null;
  const effectiveError = submitError ?? loadError;

  async function handleConfirm(targetId: number) {
    setIsDeleting(true);
    setSubmitError(null);
    try {
      await deleteProjectLabel({ id: targetId });
      if (!isMountedRef.current) return;
      onDeleted(targetId);
      onOpenChange(false);
    } catch (error: unknown) {
      if (!isMountedRef.current) return;
      setSubmitError(getCommandErrorMessage(error, t));
    } finally {
      if (isMountedRef.current) {
        setIsDeleting(false);
      }
    }
  }

  return (
    <Dialog
      open={open && label !== null}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !isDeleting) {
          setSubmitError(null);
          onOpenChange(false);
        }
      }}
    >
      <DialogContent
        aria-label={t("studio.labels.deleteDialogTitle")}
        className="sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle>{t("studio.labels.deleteDialogTitle")}</DialogTitle>
        </DialogHeader>

        <div className="grid gap-3 text-[13px]">
          {loadState === "loading" ? (
            <p className="text-xs text-muted-foreground">
              {t("studio.labels.deleteImpactLoading")}
            </p>
          ) : label ? (
            <>
              <p>
                {t("studio.labels.deleteConfirmBody", { name: label.name })}
              </p>

              {impact?.issueStats && impact.issueStats.total > 0 ? (
                <p className="m-0 text-xs text-muted-foreground">
                  {t("studio.labels.deleteIssueRefsHint", {
                    total: impact.issueStats.total,
                    open: impact.issueStats.open,
                  })}
                </p>
              ) : null}

              {impact && impact.workflowNames.length > 0 ? (
                <div className="grid gap-1.5">
                  <p className="m-0 text-xs text-muted-foreground">
                    {t("studio.labels.deleteWorkflowRefsHint")}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {impact.workflowNames.map((workflowName) => (
                      <Badge key={workflowName} variant="outline">
                        {workflowName}
                      </Badge>
                    ))}
                  </div>
                </div>
              ) : null}

              {impact && impact.skillNames.length > 0 ? (
                <div className="grid gap-1.5">
                  <p className="m-0 text-xs text-muted-foreground">
                    {t("studio.labels.deleteSkillRefsHint")}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {impact.skillNames.map((skillName) => (
                      <Badge key={skillName} variant="outline">
                        {skillName}
                      </Badge>
                    ))}
                  </div>
                </div>
              ) : null}
            </>
          ) : null}

          {effectiveError ? (
            <p role="alert" className="text-xs text-destructive">
              {effectiveError}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isDeleting}
            onClick={() => {
              setSubmitError(null);
              onOpenChange(false);
            }}
          >
            {t("studio.labels.deleteCancel")}
          </Button>
          {label ? (
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={isDeleting || loadState === "loading"}
              onClick={() => void handleConfirm(label.id)}
            >
              {isDeleting
                ? t("studio.labels.deleting")
                : t("studio.labels.deleteConfirm")}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
