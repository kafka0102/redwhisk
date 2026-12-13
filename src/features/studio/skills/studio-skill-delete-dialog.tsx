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
import {
  getSavedAgentSkillDeleteImpact,
  type SavedAgentSkillDeleteImpact,
  type SavedAgentSkillRecord,
} from "../../../shared/agent-skills/managed-skill-commands";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import { useI18n } from "../../../shared/i18n/i18n";

interface StudioSkillDeleteDialogProps {
  skill: SavedAgentSkillRecord | null;
  onClose: () => void;
  onConfirmDelete: (skillId: number) => Promise<void>;
}

interface ImpactState {
  skillId: number;
  status: "ready" | "error";
  impact: SavedAgentSkillDeleteImpact | null;
  errorMessage: string | null;
}

export function StudioSkillDeleteDialog({
  skill,
  onClose,
  onConfirmDelete,
}: StudioSkillDeleteDialogProps): ReactElement {
  const { t } = useI18n();
  const [impactState, setImpactState] = useState<ImpactState | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const skillId = skill?.id ?? null;

  useEffect(() => {
    if (skillId === null) {
      return;
    }
    let cancelled = false;
    void getSavedAgentSkillDeleteImpact({ id: skillId })
      .then((impact) => {
        if (cancelled) return;
        setImpactState({
          skillId,
          status: "ready",
          impact,
          errorMessage: null,
        });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setImpactState({
          skillId,
          status: "error",
          impact: null,
          errorMessage: getCommandErrorMessage(error, t),
        });
      });

    return () => {
      cancelled = true;
    };
  }, [skillId, t]);

  const isCurrent = skillId !== null && impactState?.skillId === skillId;
  const loadState =
    skillId === null ? "idle" : isCurrent ? impactState.status : "loading";
  const impact = isCurrent ? impactState.impact : null;
  const loadError = isCurrent ? impactState.errorMessage : null;
  const effectiveError = submitError ?? loadError;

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

  const location =
    impact?.location ??
    (skill?.sourceKind === "managed"
      ? skill.managedPath
      : skill?.skillPaths[0]?.path) ??
    null;

  const warningText =
    skill?.sourceKind === "managed"
      ? location
        ? t("studio.skills.deleteManagedWarning", { location })
        : t("studio.skills.deleteManagedWarningNoPath")
      : location
        ? t("studio.skills.deleteLocalWarning", { location })
        : t("studio.skills.deleteLocalWarningNoPath");

  const hasRefs =
    (impact?.labelRefs.length ?? 0) > 0 ||
    (impact?.teamMemberRefs.length ?? 0) > 0;

  return (
    <Dialog
      open={skill !== null}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !isDeleting) {
          handleClose();
        }
      }}
    >
      <DialogContent
        aria-label={t("studio.skills.deleteDialogTitle")}
        className="sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle>{t("studio.skills.deleteDialogTitle")}</DialogTitle>
        </DialogHeader>

        <div className="grid gap-3 text-[13px]">
          {loadState === "loading" ? (
            <p className="text-xs text-muted-foreground">
              {t("studio.skills.deleteImpactLoading")}
            </p>
          ) : loadState === "error" ? (
            <p role="alert" className="text-xs text-destructive">
              {effectiveError}
            </p>
          ) : skill ? (
            <>
              <p className="m-0">
                {t("studio.skills.deleteConfirmPrompt", { name: skill.name })}
              </p>
              <p className="m-0 text-xs text-muted-foreground">{warningText}</p>
              {hasRefs && impact ? (
                <div className="grid gap-1.5 rounded-[var(--radius-card)] border border-border bg-[var(--color-surface-panel)] p-2.5">
                  <div className="text-xs font-semibold">
                    {t("studio.skills.deleteRefsWarning")}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {impact.labelRefs.map((labelName) => (
                      <Badge key={`lbl-${labelName}`} variant="outline">
                        {t("studio.skills.labelRefBadge", { name: labelName })}
                      </Badge>
                    ))}
                    {impact.teamMemberRefs.map((ref) => (
                      <Badge
                        key={`tm-${ref.teamId}-${ref.memberId}`}
                        variant="outline"
                      >
                        {t("studio.skills.teamMemberRefBadge", {
                          teamName: ref.teamName,
                          memberName: ref.memberName,
                        })}
                      </Badge>
                    ))}
                  </div>
                </div>
              ) : null}
              {submitError ? (
                <p role="alert" className="m-0 text-xs text-destructive">
                  {submitError}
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
            {t("studio.skills.cancel")}
          </Button>
          {skill && loadState === "ready" ? (
            <Button
              type="button"
              variant="destructive"
              disabled={isDeleting}
              onClick={() => void handleConfirm(skill.id)}
            >
              {isDeleting
                ? t("studio.skills.deleting")
                : t("studio.skills.confirmDelete")}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
