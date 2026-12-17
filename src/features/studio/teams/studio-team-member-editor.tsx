import { Copy } from "lucide-react";
import type { ReactElement } from "react";

import {
  Badge,
  Button,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui";
import { AgentModelCombobox } from "../../../shared/agent-models/agent-model-combobox";
import type { SavedAgentSkillRecord } from "../../../shared/agent-skills/managed-skill-commands";
import type { AgentProfileRecord } from "../../../shared/commands/agent-profile-commands";
import type { ToolPermission } from "../../../shared/commands/agent-team-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import { StudioMarkdownEditor } from "../components/studio-markdown-editor";
import {
  deriveMemberAbbr,
  isValidHexColor,
  MEMBER_AVATAR_PRESET_COLORS,
  resolveSafeAvatarColor,
  type TeamDraftMember,
} from "./team-draft-utils";
import type { ProfileModelsCacheEntry } from "../../../shared/agent-models/use-agent-profile-models-cache";

const UNASSIGNED_AGENT_VALUE = "__none__";

interface StudioTeamMemberEditorProps {
  member: TeamDraftMember;
  isLeader: boolean;
  visibleProfiles: readonly AgentProfileRecord[];
  skills: readonly SavedAgentSkillRecord[];
  modelsEntry: ProfileModelsCacheEntry | undefined;
  onCloneMember: (memberKey: string) => void;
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

export function StudioTeamMemberEditor({
  member,
  isLeader,
  visibleProfiles,
  skills,
  modelsEntry,
  onCloneMember,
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
}: StudioTeamMemberEditorProps): ReactElement {
  const { t } = useI18n();
  const selectedAgentProfile =
    member.agentProfileId !== null
      ? (visibleProfiles.find((p) => p.id === member.agentProfileId) ?? null)
      : null;
  const isAgentMissing =
    member.agentProfileId === null || selectedAgentProfile === null;
  const isModelReadOnly =
    Boolean(modelsEntry?.result?.isReadOnly) ||
    modelsEntry?.result?.capabilities?.supportsModelSwitching === false;
  const displayAbbr =
    member.abbr.trim() || deriveMemberAbbr(member.name) || "?";

  return (
    <div className="grid min-w-0 grid-cols-1 gap-3.5">
      <div className="studio-card">
        <div className="studio-card__head">
          <div className="flex min-w-0 items-center gap-2">
            <span
              aria-hidden="true"
              className="studio-team-avatar studio-team-avatar--lg"
              style={{
                backgroundColor: resolveSafeAvatarColor(member.avatarColor),
              }}
            >
              {displayAbbr}
            </span>
            <strong className="truncate">
              {member.name || t("studio.teams.untitledMember")}
            </strong>
            {isLeader ? (
              <Badge variant="secondary">{t("studio.teams.leaderBadge")}</Badge>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => onCloneMember(member.clientKey)}
            >
              <Copy className="mr-1 size-3" aria-hidden="true" />
              {t("studio.teams.cloneMember")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="text-destructive hover:text-destructive"
              onClick={() => onRequestRemoveMember(member)}
            >
              {t("studio.teams.removeMember")}
            </Button>
          </div>
        </div>

        <div className="studio-card__body">
          <div className="grid gap-3 sm:grid-cols-[200px_minmax(0,1fr)]">
            <div className="grid gap-1.5">
              <Label htmlFor="studio-team-member-name">
                {t("studio.teams.memberNameLabel")}
              </Label>
              <Input
                id="studio-team-member-name"
                value={member.name}
                onChange={(event) =>
                  onChangeMemberName(member.clientKey, event.target.value)
                }
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="studio-team-member-summary">
                {t("studio.teams.memberSummaryLabel")}
              </Label>
              <Input
                id="studio-team-member-summary"
                value={member.summary}
                placeholder={t("studio.teams.memberSummaryPlaceholder")}
                onChange={(event) =>
                  onChangeMemberSummary(member.clientKey, event.target.value)
                }
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-[120px_minmax(0,1fr)]">
            <div className="grid gap-1.5">
              <Label htmlFor="studio-team-member-abbr">
                {t("studio.teams.memberAbbrLabel")}
              </Label>
              <Input
                id="studio-team-member-abbr"
                maxLength={4}
                value={member.abbr}
                placeholder={deriveMemberAbbr(member.name)}
                onChange={(event) =>
                  onChangeMemberAbbr(member.clientKey, event.target.value)
                }
              />
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="studio-team-member-color">
                {t("studio.teams.memberColorLabel")}
              </Label>
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {MEMBER_AVATAR_PRESET_COLORS.map((color) => (
                    <button
                      key={color}
                      type="button"
                      className="studio-team-color-swatch"
                      aria-label={t("studio.teams.memberColorPresetAria", {
                        color,
                      })}
                      aria-pressed={
                        member.avatarColor.trim().toLowerCase() ===
                        color.toLowerCase()
                      }
                      style={{ backgroundColor: color }}
                      onClick={() =>
                        onChangeMemberColor(member.clientKey, color)
                      }
                    />
                  ))}
                </div>
                <Input
                  id="studio-team-member-color"
                  aria-label={t("studio.teams.memberColorHexLabel")}
                  className="h-7 w-28 font-mono text-xs"
                  maxLength={7}
                  value={member.avatarColor}
                  onChange={(event) =>
                    onChangeMemberColor(member.clientKey, event.target.value)
                  }
                />
              </div>
              {member.avatarColor.trim() &&
              !isValidHexColor(member.avatarColor) ? (
                <p role="alert" className="text-xs text-destructive">
                  {t("studio.teams.memberColorInvalid")}
                </p>
              ) : null}
            </div>
          </div>

          <div className="grid items-start gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
            <div className="grid gap-1.5">
              <Label htmlFor="studio-team-member-agent">
                {t("studio.teams.memberAgentLabel")}
              </Label>
              <Select
                value={
                  selectedAgentProfile
                    ? String(selectedAgentProfile.id)
                    : UNASSIGNED_AGENT_VALUE
                }
                onValueChange={(nextValue) => {
                  if (!nextValue || nextValue === UNASSIGNED_AGENT_VALUE) {
                    onChangeMemberAgent(member.clientKey, null);
                    return;
                  }
                  onChangeMemberAgent(
                    member.clientKey,
                    Number.parseInt(nextValue, 10),
                  );
                }}
              >
                <SelectTrigger
                  id="studio-team-member-agent"
                  aria-label={t("studio.teams.memberAgentLabel")}
                  className="w-full"
                >
                  <SelectValue>
                    {selectedAgentProfile
                      ? selectedAgentProfile.name
                      : t("studio.teams.agentUnassigned")}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={UNASSIGNED_AGENT_VALUE}>
                    {t("studio.teams.agentUnassigned")}
                  </SelectItem>
                  {visibleProfiles.map((profile) => (
                    <SelectItem key={profile.id} value={String(profile.id)}>
                      {profile.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {isAgentMissing ? (
                <p role="status" className="text-xs text-destructive">
                  {t("studio.teams.agentMissingWarning")}
                </p>
              ) : null}
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="studio-team-member-model">
                {t("studio.teams.memberModelLabel")}
              </Label>
              <AgentModelCombobox
                id="studio-team-member-model"
                ariaLabel={t("studio.teams.memberModelLabel")}
                models={modelsEntry?.result?.models ?? []}
                value={member.defaultModel}
                loading={modelsEntry?.status === "loading"}
                error={modelsEntry?.errorMessage ?? null}
                isReadOnly={isModelReadOnly}
                allowCustomInput={!isModelReadOnly}
                disabled={member.agentProfileId === null}
                onChange={(modelId) =>
                  onChangeMemberModel(member.clientKey, modelId)
                }
                onRefresh={
                  member.agentProfileId !== null
                    ? () => onRefreshModels(member.agentProfileId!)
                    : undefined
                }
              />
            </div>

            <div className="grid gap-1.5">
              <Label>{t("studio.teams.memberPermissionLabel")}</Label>
              <div className="studio-seg-ctrl">
                <button
                  type="button"
                  className="studio-seg-ctrl__btn"
                  aria-pressed={member.toolPermission === "read_only"}
                  onClick={() =>
                    onChangeMemberPermission(member.clientKey, "read_only")
                  }
                >
                  {t("studio.teams.permissionReadOnly")}
                </button>
                <button
                  type="button"
                  className="studio-seg-ctrl__btn"
                  aria-pressed={member.toolPermission === "read_write"}
                  onClick={() =>
                    onChangeMemberPermission(member.clientKey, "read_write")
                  }
                >
                  {t("studio.teams.permissionReadWrite")}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="studio-card">
        <div className="studio-card__head">
          <span>{t("studio.teams.skillsCardTitle")}</span>
          <span className="text-xs font-normal text-muted-foreground">
            {t("studio.teams.skillsCycleHint")}
          </span>
        </div>
        <div className="studio-card__body">
          {skills.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t("studio.teams.skillsEmpty")}
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {skills.map((skill) => {
                const isRequired = member.requiredSkillIds.includes(skill.id);
                const isAvailable =
                  !isRequired && member.availableSkillIds.includes(skill.id);
                const label = isRequired
                  ? t("studio.teams.skillRequiredChip", { name: skill.name })
                  : isAvailable
                    ? t("studio.teams.skillAvailableChip", { name: skill.name })
                    : t("studio.teams.skillUnselectedChip", {
                        name: skill.name,
                      });

                return (
                  <button
                    key={skill.id}
                    type="button"
                    className="studio-team-chip"
                    data-skill-state={
                      isRequired
                        ? "required"
                        : isAvailable
                          ? "available"
                          : "none"
                    }
                    aria-pressed={isRequired || isAvailable}
                    onClick={() =>
                      onCycleMemberSkill(member.clientKey, skill.id)
                    }
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <div className="studio-card">
        <div className="studio-card__head">
          <span>{t("studio.teams.instructionsCardTitle")}</span>
        </div>
        <div className="studio-card__body">
          <StudioMarkdownEditor
            ariaLabel={t("studio.teams.instructionsCardTitle")}
            placeholder={t("studio.teams.instructionsPlaceholder")}
            value={member.instructions}
            rows={9}
            onChange={(nextValue) =>
              onChangeMemberInstructions(member.clientKey, nextValue)
            }
          />
        </div>
      </div>
    </div>
  );
}
