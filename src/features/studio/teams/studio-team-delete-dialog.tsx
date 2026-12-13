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
  getAgentTeamDeleteImpact,
  getTeamMemberDeleteImpact,
  type AgentTeamDeleteImpact,
  type TeamMemberDeleteImpact,
} from "../../../shared/commands/agent-team-commands";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import { useI18n } from "../../../shared/i18n/i18n";
import type { TeamDraftMember } from "./team-draft-utils";

export interface DeleteTeamTarget {
  id: number;
  name: string;
  memberCount: number;
}

interface StudioTeamDeleteDialogProps {
  team: DeleteTeamTarget | null;
  onClose: () => void;
  onConfirmDelete: (teamId: number) => Promise<void>;
}

interface TeamImpactState {
  teamId: number;
  status: "ready" | "error";
  impact: AgentTeamDeleteImpact | null;
  errorMessage: string | null;
}

export function StudioTeamDeleteDialog({
  team,
  onClose,
  onConfirmDelete,
}: StudioTeamDeleteDialogProps): ReactElement {
  const { t } = useI18n();
  const [impactState, setImpactState] = useState<TeamImpactState | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const teamId = team?.id ?? null;

  useEffect(() => {
    if (teamId === null) return;
    let cancelled = false;
    void getAgentTeamDeleteImpact({ id: teamId })
      .then((impact) => {
        if (cancelled) return;
        setImpactState({ teamId, status: "ready", impact, errorMessage: null });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setImpactState({
          teamId,
          status: "error",
          impact: null,
          errorMessage: getCommandErrorMessage(error, t),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [t, teamId]);

  const isCurrent = teamId !== null && impactState?.teamId === teamId;
  const loadState =
    teamId === null ? "idle" : isCurrent ? impactState.status : "loading";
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
      open={team !== null}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !isDeleting) handleClose();
      }}
    >
      <DialogContent
        aria-label={t("studio.teams.deleteTeamDialogTitle")}
        className="sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle>{t("studio.teams.deleteTeamDialogTitle")}</DialogTitle>
        </DialogHeader>

        <div className="grid gap-3 text-[13px]">
          {loadState === "loading" ? (
            <p className="text-xs text-muted-foreground">
              {t("studio.teams.deleteImpactLoading")}
            </p>
          ) : loadState === "error" ? (
            <p role="alert" className="text-xs text-destructive">
              {effectiveError}
            </p>
          ) : team && impact?.isLastTeam ? (
            <p role="status" className="text-destructive">
              {t("studio.teams.deleteLastTeamBlocked", { name: team.name })}
            </p>
          ) : team && impact ? (
            <>
              <p>
                {t("studio.teams.deleteConfirmBody", {
                  name: team.name,
                  count: team.memberCount,
                })}
              </p>
              {impact.boundWorkflowNames.length > 0 ? (
                <div className="grid gap-1.5 rounded-[var(--radius-card)] border border-border bg-[var(--color-surface-panel)] p-2.5">
                  <div className="text-xs font-semibold">
                    {t("studio.teams.deleteBoundWorkflowsHint")}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {impact.boundWorkflowNames.map((wfName) => (
                      <Badge key={wfName} variant="outline">
                        {wfName}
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
            {t("studio.teams.deleteCancel")}
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={
              loadState !== "ready" || isDeleting || impact?.isLastTeam === true
            }
            onClick={() => team && void handleConfirm(team.id)}
          >
            {isDeleting
              ? t("studio.teams.deleting")
              : t("studio.teams.deleteConfirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export interface RemoveMemberTarget {
  teamId: number;
  teamName: string;
  member: TeamDraftMember;
  isDraftLeader: boolean;
}

interface StudioTeamMemberDeleteDialogProps {
  target: RemoveMemberTarget | null;
  onClose: () => void;
  onConfirmRemove: (memberKey: string) => void;
}

interface MemberImpactState {
  memberId: number;
  status: "ready" | "error";
  impact: TeamMemberDeleteImpact | null;
  errorMessage: string | null;
}

export function StudioTeamMemberDeleteDialog({
  target,
  onClose,
  onConfirmRemove,
}: StudioTeamMemberDeleteDialogProps): ReactElement {
  const { t } = useI18n();
  const [impactState, setImpactState] = useState<MemberImpactState | null>(
    null,
  );

  const persistedMemberId = target?.member.id ?? null;
  const teamId = target?.teamId ?? null;

  useEffect(() => {
    if (persistedMemberId === null || teamId === null) return;
    let cancelled = false;
    void getTeamMemberDeleteImpact({
      teamId,
      memberId: persistedMemberId,
    })
      .then((impact) => {
        if (cancelled) return;
        setImpactState({
          memberId: persistedMemberId,
          status: "ready",
          impact,
          errorMessage: null,
        });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setImpactState({
          memberId: persistedMemberId,
          status: "error",
          impact: null,
          errorMessage: getCommandErrorMessage(error, t),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [persistedMemberId, t, teamId]);

  const isCurrent =
    persistedMemberId !== null && impactState?.memberId === persistedMemberId;
  const loadState =
    target === null
      ? "idle"
      : persistedMemberId === null
        ? "ready"
        : isCurrent
          ? impactState.status
          : "loading";
  const impact = isCurrent ? impactState.impact : null;
  const errorMessage = isCurrent ? impactState.errorMessage : null;
  const showLeaderWarning = Boolean(target?.isDraftLeader || impact?.isLeader);

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <DialogContent
        aria-label={t("studio.teams.removeMemberDialogTitle")}
        className="sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle>{t("studio.teams.removeMemberDialogTitle")}</DialogTitle>
        </DialogHeader>

        <div className="grid gap-3 text-[13px]">
          {loadState === "loading" ? (
            <p className="text-xs text-muted-foreground">
              {t("studio.teams.deleteImpactLoading")}
            </p>
          ) : loadState === "error" ? (
            <p role="alert" className="text-xs text-destructive">
              {errorMessage}
            </p>
          ) : target ? (
            <>
              <p>
                {t("studio.teams.removeMemberConfirmBody", {
                  teamName: target.teamName,
                  memberName:
                    target.member.name || t("studio.teams.untitledMember"),
                })}
              </p>
              {showLeaderWarning ? (
                <p className="text-xs text-destructive">
                  {t("studio.teams.removeMemberLeaderWarning")}
                </p>
              ) : null}
              {impact && impact.workflowNodeRefs.length > 0 ? (
                <div className="grid gap-1.5 rounded-[var(--radius-card)] border border-border bg-[var(--color-surface-panel)] p-2.5">
                  <div className="text-xs font-semibold">
                    {t("studio.teams.removeMemberWorkflowRefsHint")}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {impact.workflowNodeRefs.map((ref) => (
                      <Badge
                        key={`${ref.workflowId}-${ref.nodeId}`}
                        variant="outline"
                      >
                        {`${ref.workflowName} · ${ref.nodeName}`}
                      </Badge>
                    ))}
                  </div>
                </div>
              ) : null}
            </>
          ) : null}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {t("studio.teams.deleteCancel")}
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={loadState !== "ready" || !target}
            onClick={() => {
              onConfirmRemove(target!.member.clientKey);
              onClose();
            }}
          >
            {t("studio.teams.removeMemberConfirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
