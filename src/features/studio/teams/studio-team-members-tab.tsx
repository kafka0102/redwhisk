import { ArrowDown, ArrowUp, Plus } from "lucide-react";
import type { ReactElement } from "react";

import { Badge, Button, Empty, EmptyTitle } from "@/components/ui";
import type { SavedAgentSkillRecord } from "../../../shared/agent-skills/managed-skill-commands";
import type { AgentProfileRecord } from "../../../shared/commands/agent-profile-commands";
import type { ToolPermission } from "../../../shared/commands/agent-team-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import { StudioTeamMemberEditor } from "./studio-team-member-editor";
import {
  deriveMemberAbbr,
  resolveSafeAvatarColor,
  type TeamDraft,
  type TeamDraftMember,
} from "./team-draft-utils";
import type { ProfileModelsCacheEntry } from "../../../shared/agent-models/use-agent-profile-models-cache";

interface StudioTeamMembersTabProps {
  draft: TeamDraft;
  selectedMember: TeamDraftMember | null;
  visibleProfiles: readonly AgentProfileRecord[];
  skills: readonly SavedAgentSkillRecord[];
  modelsByProfileId: Record<number, ProfileModelsCacheEntry>;
  onSelectMember: (memberKey: string) => void;
  onAddMember: () => void;
  onCloneMember: (memberKey: string) => void;
  onMoveMember: (index: number, direction: -1 | 1) => void;
  onRequestRemoveMember: (member: TeamDraftMember) => void;
  onChangeMemberName: (memberKey: string, name: string) => void;
  onChangeMemberAbbr: (memberKey: string, abbr: string) => void;
  onChangeMemberColor: (memberKey: string, color: string) => void;
  onChangeMemberSummary: (memberKey: string, summary: string) => void;
  onChangeMemberAgent: (memberKey: string, profileId: number | null) => void;
  onChangeMemberModel: (memberKey: string, modelId: string) => void;
  onChangeMemberPermission: (
    memberKey: string,
    permission: ToolPermission,
  ) => void;
  onCycleMemberSkill: (memberKey: string, skillId: number) => void;
  onChangeMemberInstructions: (memberKey: string, instructions: string) => void;
  onRefreshModels: (profileId: number) => void;
}

export function StudioTeamMembersTab({
  draft,
  selectedMember,
  visibleProfiles,
  skills,
  modelsByProfileId,
  onSelectMember,
  onAddMember,
  onCloneMember,
  onMoveMember,
  onRequestRemoveMember,
  onChangeMemberName,
  onChangeMemberAbbr,
  onChangeMemberColor,
  onChangeMemberSummary,
  onChangeMemberAgent,
  onChangeMemberModel,
  onChangeMemberPermission,
  onCycleMemberSkill,
  onChangeMemberInstructions,
  onRefreshModels,
}: StudioTeamMembersTabProps): ReactElement {
  const { t } = useI18n();
  const profileById = new Map(visibleProfiles.map((p) => [p.id, p]));

  return (
    <div className="studio-master-detail">
      <div className="studio-master-col">
        <Button type="button" size="sm" onClick={onAddMember}>
          <Plus className="mr-1.5 size-3.5" aria-hidden="true" />
          {t("studio.teams.addMember")}
        </Button>

        <div className="studio-master-list">
          {draft.members.length === 0 ? (
            <p className="p-2 text-xs text-muted-foreground">
              {t("studio.teams.emptyMembers")}
            </p>
          ) : (
            draft.members.map((member, index) => {
              const isSelected = selectedMember?.clientKey === member.clientKey;
              const isLeader =
                draft.enableLeader &&
                draft.leaderClientKey === member.clientKey;
              const profile =
                member.agentProfileId !== null
                  ? profileById.get(member.agentProfileId)
                  : undefined;
              const agentLabel =
                profile?.name ?? t("studio.teams.unassignedAgentShort");
              const modelLabel =
                member.defaultModel?.trim() ||
                t("studio.teams.defaultModelShort");
              const abbr =
                member.abbr.trim() || deriveMemberAbbr(member.name) || "?";

              return (
                <div
                  key={member.clientKey}
                  className="studio-agent-row"
                  aria-current={isSelected ? "true" : "false"}
                >
                  <button
                    type="button"
                    className="studio-agent-row__select"
                    onClick={() => onSelectMember(member.clientKey)}
                  >
                    <span
                      aria-hidden="true"
                      className="studio-team-avatar"
                      style={{
                        backgroundColor: resolveSafeAvatarColor(
                          member.avatarColor,
                        ),
                      }}
                    >
                      {abbr}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <strong className="truncate text-[13px]">
                          {member.name || t("studio.teams.untitledMember")}
                        </strong>
                        {isLeader ? (
                          <Badge variant="secondary" className="text-[10px]">
                            {t("studio.teams.leaderBadge")}
                          </Badge>
                        ) : null}
                      </div>
                      <div className="truncate text-xs text-muted-foreground">
                        {`${agentLabel} · ${modelLabel}`}
                      </div>
                    </div>
                  </button>

                  <div className="flex shrink-0 items-center gap-0.5">
                    {index > 0 ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={t("studio.teams.moveMemberUp", {
                          name: member.name || t("studio.teams.untitledMember"),
                        })}
                        onClick={() => onMoveMember(index, -1)}
                      >
                        <ArrowUp className="size-3.5" aria-hidden="true" />
                      </Button>
                    ) : null}
                    {index < draft.members.length - 1 ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={t("studio.teams.moveMemberDown", {
                          name: member.name || t("studio.teams.untitledMember"),
                        })}
                        onClick={() => onMoveMember(index, 1)}
                      >
                        <ArrowDown className="size-3.5" aria-hidden="true" />
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {!selectedMember ? (
        <Empty className="min-h-40 border border-border">
          <EmptyTitle>{t("studio.teams.emptyMemberEditor")}</EmptyTitle>
        </Empty>
      ) : (
        <StudioTeamMemberEditor
          key={selectedMember.clientKey}
          member={selectedMember}
          isLeader={
            draft.enableLeader &&
            draft.leaderClientKey === selectedMember.clientKey
          }
          visibleProfiles={visibleProfiles}
          skills={skills}
          modelsEntry={
            selectedMember.agentProfileId !== null
              ? modelsByProfileId[selectedMember.agentProfileId]
              : undefined
          }
          onCloneMember={onCloneMember}
          onRequestRemoveMember={onRequestRemoveMember}
          onChangeMemberName={onChangeMemberName}
          onChangeMemberAbbr={onChangeMemberAbbr}
          onChangeMemberColor={onChangeMemberColor}
          onChangeMemberSummary={onChangeMemberSummary}
          onChangeMemberAgent={onChangeMemberAgent}
          onChangeMemberModel={onChangeMemberModel}
          onChangeMemberPermission={onChangeMemberPermission}
          onCycleMemberSkill={onCycleMemberSkill}
          onChangeMemberInstructions={onChangeMemberInstructions}
          onRefreshModels={onRefreshModels}
        />
      )}
    </div>
  );
}
