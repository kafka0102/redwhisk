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
import type { AgentProfileRecord } from "../../../shared/commands/agent-profile-commands";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import {
  getAgentProfileDeleteImpact,
  type AgentProfileDeleteImpact,
} from "../../../shared/commands/studio-agent-commands";
import { useI18n } from "../../../shared/i18n/i18n";

interface StudioAgentDeleteDialogProps {
  profile: AgentProfileRecord | null;
  onClose: () => void;
  onConfirmDelete: (profileId: number) => Promise<void>;
}

interface ImpactState {
  profileId: number;
  status: "ready" | "error";
  impact: AgentProfileDeleteImpact | null;
  errorMessage: string | null;
}

export function StudioAgentDeleteDialog({
  profile,
  onClose,
  onConfirmDelete,
}: StudioAgentDeleteDialogProps): ReactElement {
  const { t } = useI18n();
  const [impactState, setImpactState] = useState<ImpactState | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const profileId = profile?.id ?? null;

  useEffect(() => {
    if (profileId === null) {
      return;
    }

    let cancelled = false;
    void getAgentProfileDeleteImpact({ id: profileId })
      .then((result) => {
        if (cancelled) return;
        setImpactState({
          profileId,
          status: "ready",
          impact: result,
          errorMessage: null,
        });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setImpactState({
          profileId,
          status: "error",
          impact: null,
          errorMessage: getCommandErrorMessage(error, t),
        });
      });

    return () => {
      cancelled = true;
    };
  }, [profileId, t]);

  const isCurrent = profileId !== null && impactState?.profileId === profileId;
  const loadState =
    profileId === null ? "idle" : isCurrent ? impactState.status : "loading";
  const impact = isCurrent ? impactState.impact : null;
  const loadErrorMessage = isCurrent ? impactState.errorMessage : null;
  const effectiveError = submitError ?? loadErrorMessage;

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
      open={profile !== null}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !isDeleting) {
          handleClose();
        }
      }}
    >
      <DialogContent
        aria-label={t("studio.agents.deleteDialogTitle")}
        className="sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle>{t("studio.agents.deleteDialogTitle")}</DialogTitle>
        </DialogHeader>

        <div className="grid gap-3 text-[13px]">
          {loadState === "loading" ? (
            <p className="text-xs text-muted-foreground">
              {t("studio.agents.deleteImpactLoading")}
            </p>
          ) : loadState === "error" ? (
            <p role="alert" className="text-xs text-destructive">
              {effectiveError}
            </p>
          ) : profile && impact?.isLastProfile ? (
            <p>
              {t("studio.agents.deleteLastProfileBlocked", {
                name: profile.name,
              })}
            </p>
          ) : profile && impact ? (
            <>
              <p>
                {t("studio.agents.deleteConfirmBody", {
                  name: profile.name,
                  command: profile.command,
                })}
              </p>
              {impact.teamMemberRefs.length > 0 ? (
                <div className="grid gap-1.5 rounded-[var(--radius-card)] border border-border bg-[var(--color-surface-panel)] p-2.5">
                  <div className="text-xs font-semibold">
                    {t("studio.agents.deleteTeamRefsTitle")}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {impact.teamMemberRefs.map((ref) => (
                      <Badge
                        key={`${ref.teamId}-${ref.memberId}`}
                        variant="outline"
                      >
                        {`${ref.teamName} · ${ref.memberName}`}
                      </Badge>
                    ))}
                  </div>
                </div>
              ) : null}
              {impact.activeSessionCount > 0 ? (
                <p className="text-xs text-destructive">
                  {t("studio.agents.deleteActiveSessionsWarning", {
                    count: impact.activeSessionCount,
                  })}
                </p>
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
          {impact?.isLastProfile || loadState === "error" ? (
            <Button type="button" onClick={handleClose}>
              {t("studio.agents.deleteClose")}
            </Button>
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                disabled={isDeleting}
                onClick={handleClose}
              >
                {t("studio.agents.deleteCancel")}
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={loadState !== "ready" || isDeleting}
                onClick={() => void handleConfirm(profile!.id)}
              >
                {isDeleting
                  ? t("studio.agents.deleting")
                  : t("studio.agents.deleteConfirm")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
