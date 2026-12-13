import { useMemo, useState, type ReactElement } from "react";

import { Button } from "@/components/ui";
import { useI18n } from "../../../shared/i18n/i18n";
import type { StudioTeamTarget } from "../studio-types";
import {
  StudioTeamDeleteDialog,
  StudioTeamMemberDeleteDialog,
  type DeleteTeamTarget,
  type RemoveMemberTarget,
} from "./studio-team-delete-dialog";
import { StudioTeamDetail } from "./studio-team-detail";
import { StudioTeamsList } from "./studio-teams-list";
import { useStudioTeams } from "./use-studio-teams";

export interface StudioTeamsPanelProps {
  pendingTarget?: StudioTeamTarget | null;
  onConsumePendingTarget?: () => void;
  onOpenWorkflow?: (workflowId: number) => void;
}

export function StudioTeamsPanel({
  pendingTarget = null,
  onConsumePendingTarget,
  onOpenWorkflow,
}: StudioTeamsPanelProps): ReactElement {
  const { t } = useI18n();
  const state = useStudioTeams({ pendingTarget, onConsumePendingTarget });
  const [deleteTeamTarget, setDeleteTeamTarget] =
    useState<DeleteTeamTarget | null>(null);
  const [removeMemberTarget, setRemoveMemberTarget] =
    useState<RemoveMemberTarget | null>(null);

  const boundWorkflows = useMemo(() => {
    if (!state.draft) return [];
    const teamId = state.draft.id;
    return state.workflows.filter((wf) => wf.defaultTeamId === teamId);
  }, [state.draft, state.workflows]);

  const heading = t("studio.teams.title");

  return (
    <section
      className="studio-section studio-section--teams"
      aria-label={heading}
    >
      {state.loadState === "loading" ? (
        <>
          <div className="studio-section__header">
            <h3>{heading}</h3>
          </div>
          <div className="studio-section__body">
            <p className="grid min-h-24 place-items-center text-xs text-muted-foreground">
              {t("studio.teams.loading")}
            </p>
          </div>
        </>
      ) : state.loadState === "error" ? (
        <>
          <div className="studio-section__header">
            <h3>{heading}</h3>
          </div>
          <div className="studio-section__body">
            <div className="flex flex-wrap items-center gap-3 rounded-[var(--radius-card)] border border-destructive/30 bg-card p-4">
              <p role="alert" className="text-xs text-destructive">
                {state.loadErrorMessage}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void state.reload()}
              >
                {t("studio.teams.loadRetry")}
              </Button>
            </div>
          </div>
        </>
      ) : state.viewMode === "detail" && state.draft ? (
        <StudioTeamDetail
          key={state.draft.id}
          draft={state.draft}
          detailTab={state.detailTab}
          isDirty={state.isDirty}
          isSaving={state.isSaving}
          isMutating={state.isMutating}
          actionErrorMessage={state.actionErrorMessage}
          boundWorkflows={boundWorkflows}
          selectedMember={state.selectedMember}
          visibleProfiles={state.visibleProfiles}
          skills={state.skills}
          modelsByProfileId={state.modelsByProfileId}
          onBack={state.backToList}
          onTabChange={state.setDetailTab}
          onSetDefault={() => void state.setDefaultTeam(state.draft!.id)}
          onDuplicate={() => void state.duplicateTeam(state.draft!.id)}
          onRequestDelete={() =>
            setDeleteTeamTarget({
              id: state.draft!.id,
              name: state.draft!.name,
              memberCount: state.draft!.members.length,
            })
          }
          onSave={() => void state.saveCurrentTeam()}
          onOpenWorkflow={(workflowId) => onOpenWorkflow?.(workflowId)}
          onUpdateDraft={state.updateDraftField}
          onUpdateMember={state.updateMember}
          onSelectMember={state.setSelectedMemberKey}
          onAddMember={state.addMember}
          onCloneMember={state.cloneMember}
          onMoveMember={state.moveMember}
          onRequestRemoveMember={(member) =>
            setRemoveMemberTarget({
              teamId: state.draft!.id,
              teamName: state.draft!.name,
              member,
              isDraftLeader:
                state.draft!.enableLeader &&
                state.draft!.leaderClientKey === member.clientKey,
            })
          }
          onChangeMemberAgent={state.changeMemberAgentProfile}
          onChangeMemberPermission={state.setMemberPermission}
          onCycleMemberSkill={state.cycleMemberSkill}
          onRefreshModels={(profileId) =>
            void state.refreshProfileModels(profileId)
          }
        />
      ) : (
        <StudioTeamsList
          teams={state.teams}
          workflows={state.workflows}
          onOpenDetail={state.openTeamDetail}
          onRequestDelete={(team) =>
            setDeleteTeamTarget({
              id: team.id,
              name: team.name,
              memberCount: team.members.length,
            })
          }
          onCreateTeam={state.createTeam}
        />
      )}

      <StudioTeamDeleteDialog
        team={deleteTeamTarget}
        onClose={() => setDeleteTeamTarget(null)}
        onConfirmDelete={state.confirmDeleteTeam}
      />

      <StudioTeamMemberDeleteDialog
        target={removeMemberTarget}
        onClose={() => setRemoveMemberTarget(null)}
        onConfirmRemove={state.removeMemberFromDraft}
      />
    </section>
  );
}
