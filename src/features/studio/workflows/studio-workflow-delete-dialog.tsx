import { useEffect, useState, type ReactElement } from "react";

import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import {
  getWorkflowDeleteImpact,
  type WorkflowDeleteImpact,
  type WorkflowNodeConfig,
} from "../../../shared/commands/workflow-commands";
import { useI18n } from "../../../shared/i18n/i18n";

export interface DeleteWorkflowTarget {
  id: number;
  name: string;
}

interface StudioWorkflowDeleteDialogProps {
  workflow: DeleteWorkflowTarget | null;
  onClose: () => void;
  onConfirmDelete: (workflowId: number) => Promise<void>;
}

interface WorkflowImpactState {
  workflowId: number;
  status: "ready" | "error";
  impact: WorkflowDeleteImpact | null;
  errorMessage: string | null;
}

export function StudioWorkflowDeleteDialog({
  workflow,
  onClose,
  onConfirmDelete,
}: StudioWorkflowDeleteDialogProps): ReactElement {
  const { t } = useI18n();
  const [impactState, setImpactState] = useState<WorkflowImpactState | null>(
    null,
  );
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const workflowId = workflow?.id ?? null;

  useEffect(() => {
    if (workflowId === null) return;
    let cancelled = false;
    void getWorkflowDeleteImpact({ id: workflowId })
      .then((impact) => {
        if (cancelled) return;
        setImpactState({
          workflowId,
          status: "ready",
          impact,
          errorMessage: null,
        });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setImpactState({
          workflowId,
          status: "error",
          impact: null,
          errorMessage: getCommandErrorMessage(error, t),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [t, workflowId]);

  const isCurrent =
    workflowId !== null && impactState?.workflowId === workflowId;
  const loadState =
    workflowId === null ? "idle" : isCurrent ? impactState.status : "loading";
  const impact = isCurrent ? impactState.impact : null;
  const effectiveError =
    submitError ?? (isCurrent ? impactState.errorMessage : null);

  async function handleConfirm(targetId: number) {
    setIsDeleting(true);
    setSubmitError(null);
    try {
      await onConfirmDelete(targetId);
      onClose();
    } catch (error: unknown) {
      setSubmitError(getCommandErrorMessage(error, t));
    } finally {
      setIsDeleting(false);
    }
  }

  function handleClose() {
    setSubmitError(null);
    onClose();
  }

  return (
    <Dialog
      open={workflow !== null}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !isDeleting) handleClose();
      }}
    >
      <DialogContent
        aria-label={t("studio.workflows.deleteDialogTitle")}
        className="sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle>{t("studio.workflows.deleteDialogTitle")}</DialogTitle>
        </DialogHeader>

        <div className="grid gap-3 text-[13px]">
          {loadState === "loading" ? (
            <p className="text-xs text-muted-foreground">
              {t("studio.workflows.deleteImpactLoading")}
            </p>
          ) : loadState === "error" ? (
            <p role="alert" className="text-xs text-destructive">
              {effectiveError}
            </p>
          ) : workflow && impact?.isLastWorkflow ? (
            <p role="status" className="text-destructive">
              {t("studio.workflows.deleteLastBlocked", {
                name: workflow.name,
              })}
            </p>
          ) : workflow && impact ? (
            <>
              <p>
                {t("studio.workflows.deleteConfirmBody", {
                  name: workflow.name,
                })}
              </p>
              {impact.boundProjectNames.length > 0 ||
              impact.boundLabelNames.length > 0 ? (
                <div className="grid gap-1.5 rounded-[var(--radius-card)] border border-border bg-[var(--color-surface-panel)] p-2.5">
                  <div className="text-xs font-semibold">
                    {t("studio.workflows.deleteRefsHint")}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {impact.boundProjectNames.map((projName) => (
                      <Badge key={`proj-${projName}`} variant="outline">
                        {t("studio.workflows.deleteRefProject", {
                          name: projName,
                        })}
                      </Badge>
                    ))}
                    {impact.boundLabelNames.map((labelName) => (
                      <Badge key={`lbl-${labelName}`} variant="outline">
                        {t("studio.workflows.deleteRefLabel", {
                          name: labelName,
                        })}
                      </Badge>
                    ))}
                  </div>
                </div>
              ) : null}
              {effectiveError ? (
                <p role="alert" className="text-xs text-destructive">
                  {effectiveError}
                </p>
              ) : null}
            </>
          ) : null}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={isDeleting}
            onClick={handleClose}
          >
            {t("studio.workflows.deleteCancel")}
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={
              loadState !== "ready" ||
              isDeleting ||
              impact?.isLastWorkflow === true
            }
            onClick={() => workflow && void handleConfirm(workflow.id)}
          >
            {isDeleting
              ? t("studio.workflows.deleting")
              : t("studio.workflows.deleteConfirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export interface RemoveWorkflowNodeTarget {
  workflowName: string;
  node: WorkflowNodeConfig;
  rejectRefNodeNames: string[];
}

interface StudioWorkflowNodeDeleteDialogProps {
  target: RemoveWorkflowNodeTarget | null;
  onClose: () => void;
  onConfirmRemove: (nodeId: string) => void;
}

export function StudioWorkflowNodeDeleteDialog({
  target,
  onClose,
  onConfirmRemove,
}: StudioWorkflowNodeDeleteDialogProps): ReactElement {
  const { t } = useI18n();

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <DialogContent
        aria-label={t("studio.workflows.removeNodeDialogTitle")}
        className="sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle>
            {t("studio.workflows.removeNodeDialogTitle")}
          </DialogTitle>
        </DialogHeader>

        {target ? (
          <>
            <div className="grid gap-3 text-[13px]">
              <p>
                {t("studio.workflows.removeNodeConfirmBody", {
                  workflowName: target.workflowName,
                  nodeName:
                    target.node.name || t("studio.workflows.untitledNode"),
                })}
              </p>
              {target.rejectRefNodeNames.length > 0 ? (
                <div className="grid gap-1.5 rounded-[var(--radius-card)] border border-border bg-[var(--color-surface-panel)] p-2.5">
                  <div className="text-xs font-semibold">
                    {t("studio.workflows.removeNodeRejectRefsHint")}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {target.rejectRefNodeNames.map((nodeName) => (
                      <Badge key={nodeName} variant="outline">
                        {nodeName}
                      </Badge>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                {t("studio.workflows.deleteCancel")}
              </Button>
              <Button
                type="button"
                variant="destructive"
                onClick={() => {
                  onConfirmRemove(target.node.id);
                  onClose();
                }}
              >
                {t("studio.workflows.removeNodeConfirm")}
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
