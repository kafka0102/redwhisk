import { ChevronLeft, Copy } from "lucide-react";
import type { ReactElement } from "react";

import {
  Badge,
  Button,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui";
import type { SavedAgentSkillRecord } from "../../../shared/agent-skills/managed-skill-commands";
import type { AgentProfileRecord } from "../../../shared/commands/agent-profile-commands";
import type { ToolPermission } from "../../../shared/commands/agent-team-commands";
import type { WorkflowDefinitionRecord } from "../../../shared/commands/workflow-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import { StudioTeamMembersTab } from "./studio-team-members-tab";
import { StudioTeamOverviewTab } from "./studio-team-overview-tab";
import {
  deriveMemberAbbr,
  type TeamDraft,
  type TeamDraftMember,
} from "./team-draft-utils";
import type { TeamDetailTab } from "./use-studio-teams";
import type { ProfileModelsCacheEntry } from "../../../shared/agent-models/use-agent-profile-models-cache";

interface StudioTeamDetailProps {
  draft: TeamDraft;
  detailTab: TeamDetailTab;
  isDirty: boolean;
  isSaving: boolean;
  isMutating: boolean;
  actionErrorMessage: string | null;
  boundWorkflows: readonly WorkflowDefinitionRecord[];
  selectedMember: TeamDraftMember | null;
  visibleProfiles: readonly AgentProfileRecord[];
  skills: readonly SavedAgentSkillRecord[];
  modelsByProfileId: Record<number, ProfileModelsCacheEntry>;
  onBack: () => void;
  onTabChange: (tab: TeamDetailTab) => void;
  onSetDefault: () => void;
  onDuplicate: () => void;
  onRequestDelete: () => void;
  onSave: () => void;
  onOpenWorkflow: (workflowId: number) => void;
  onUpdateDraft: (updater: (current: TeamDraft) => TeamDraft) => void;
  onUpdateMember: (
    memberKey: string,
    updater: (member: TeamDraftMember) => TeamDraftMember,
  ) => void;
  onSelectMember: (memberKey: string) => void;
  onAddMember: () => void;
  onCloneMember: (memberKey: string) => void;
  onMoveMember: (index: number, direction: -1 | 1) => void;
  onRequestRemoveMember: (member: TeamDraftMember) => void;
  onChangeMemberAgent: (memberKey: string, profileId: number | null) => void;
  onChangeMemberPermission: (
    memberKey: string,
    permission: ToolPermission,
  ) => void;
  onCycleMemberSkill: (memberKey: string, skillId: number) => void;
  onRefreshModels: (profileId: number) => void;
}

export function StudioTeamDetail({
  draft,
  detailTab,
  isDirty,
  isSaving,
  isMutating,
  actionErrorMessage,
  boundWorkflows,
  selectedMember,
  visibleProfiles,
  skills,
  modelsByProfileId,
  onBack,
  onTabChange,
  onSetDefault,
  onDuplicate,
  onRequestDelete,
  onSave,
  onOpenWorkflow,
  onUpdateDraft,
  onUpdateMember,
  onSelectMember,
  onAddMember,
  onCloneMember,
  onMoveMember,
  onRequestRemoveMember,
  onChangeMemberAgent,
  onChangeMemberPermission,
  onCycleMemberSkill,
  onRefreshModels,
}: StudioTeamDetailProps): ReactElement {
  const { t } = useI18n();

  return (
    <>
      <div className="studio-section__header">
        <div className="flex min-w-0 items-center gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onBack}>
            <ChevronLeft className="mr-1 size-3.5" aria-hidden="true" />
            {t("studio.teams.back")}
          </Button>
          <h3 className="truncate">
            {draft.name || t("studio.teams.untitled")}
          </h3>
          {draft.isDefault ? (
            <Badge variant="secondary">{t("studio.teams.defaultBadge")}</Badge>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!draft.isDefault ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isSaving || isMutating}
              onClick={onSetDefault}
            >
              {t("studio.teams.setDefault")}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isSaving || isMutating}
            onClick={onDuplicate}
          >
            <Copy className="mr-1.5 size-3.5" aria-hidden="true" />
            {t("studio.teams.duplicate")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-destructive hover:text-destructive"
            disabled={isSaving || isMutating}
            onClick={onRequestDelete}
          >
            {t("studio.teams.delete")}
          </Button>
          <Button
            type="button"
            size="sm"
            data-dirty={isDirty ? "true" : "false"}
            disabled={isSaving || isMutating}
            onClick={onSave}
          >
            {isSaving ? t("studio.teams.saving") : t("studio.teams.save")}
          </Button>
        </div>
      </div>

      <div className="studio-section__body">
        {actionErrorMessage ? (
          <p role="alert" className="text-xs text-destructive">
            {actionErrorMessage}
          </p>
        ) : null}

        <Tabs
          value={detailTab}
          onValueChange={(nextValue) => onTabChange(nextValue as TeamDetailTab)}
          className="gap-4"
        >
          <TabsList variant="line">
            <TabsTrigger value="overview">
              {t("studio.teams.tabOverview")}
            </TabsTrigger>
            <TabsTrigger value="members">
              {t("studio.teams.tabMembers", { count: draft.members.length })}
            </TabsTrigger>
          </TabsList>

          <TabsContent value="overview">
            <StudioTeamOverviewTab
              draft={draft}
              boundWorkflows={boundWorkflows}
              onChangeName={(name) =>
                onUpdateDraft((curr) => ({ ...curr, name }))
              }
              onChangeDescription={(description) =>
                onUpdateDraft((curr) => ({ ...curr, description }))
              }
              onToggleEnableLeader={(enableLeader) =>
                onUpdateDraft((curr) => ({ ...curr, enableLeader }))
              }
              onChangeLeaderMember={(leaderClientKey) =>
                onUpdateDraft((curr) => ({ ...curr, leaderClientKey }))
              }
              onChangeMaxDispatchRounds={(maxDispatchRounds) =>
                onUpdateDraft((curr) => ({ ...curr, maxDispatchRounds }))
              }
              onOpenWorkflow={onOpenWorkflow}
            />
          </TabsContent>

          <TabsContent value="members">
            <StudioTeamMembersTab
              draft={draft}
              selectedMember={selectedMember}
              visibleProfiles={visibleProfiles}
              skills={skills}
              modelsByProfileId={modelsByProfileId}
              onSelectMember={onSelectMember}
              onAddMember={onAddMember}
              onCloneMember={onCloneMember}
              onMoveMember={onMoveMember}
              onRequestRemoveMember={onRequestRemoveMember}
              onChangeMemberName={(memberKey, nextName) =>
                onUpdateMember(memberKey, (member) => ({
                  ...member,
                  name: nextName,
                  abbr: member.abbrCustomized
                    ? member.abbr
                    : deriveMemberAbbr(nextName),
                }))
              }
              onChangeMemberAbbr={(memberKey, nextAbbr) =>
                onUpdateMember(memberKey, (member) => {
                  const trimmed = nextAbbr.trim();
                  const autoAbbr = deriveMemberAbbr(member.name);
                  return {
                    ...member,
                    abbr: nextAbbr,
                    abbrCustomized: trimmed.length > 0 && trimmed !== autoAbbr,
                  };
                })
              }
              onChangeMemberColor={(memberKey, avatarColor) =>
                onUpdateMember(memberKey, (member) => ({
                  ...member,
                  avatarColor,
                }))
              }
              onChangeMemberSummary={(memberKey, summary) =>
                onUpdateMember(memberKey, (member) => ({ ...member, summary }))
              }
              onChangeMemberAgent={onChangeMemberAgent}
              onChangeMemberModel={(memberKey, defaultModel) =>
                onUpdateMember(memberKey, (member) => ({
                  ...member,
                  defaultModel,
                }))
              }
              onChangeMemberPermission={onChangeMemberPermission}
              onCycleMemberSkill={onCycleMemberSkill}
              onChangeMemberInstructions={(memberKey, instructions) =>
                onUpdateMember(memberKey, (member) => ({
                  ...member,
                  instructions,
                }))
              }
              onRefreshModels={onRefreshModels}
            />
          </TabsContent>
        </Tabs>
      </div>
    </>
  );
}
