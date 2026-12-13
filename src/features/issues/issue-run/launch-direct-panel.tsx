import { useMemo, type RefObject } from "react";

import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { AgentProfileRecord } from "../../../shared/commands/agent-profile-commands";
import type { AgentModel } from "../../../shared/commands/standalone-agent-session-commands";
import type { SavedAgentSkillRecord } from "../../../shared/agent-skills/managed-skill-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import { RunModelSelect } from "./run-model-select";

const NO_DIRECT_SKILL_VALUE = "__none__";

interface LaunchDirectPanelProps {
  profiles: readonly AgentProfileRecord[];
  selectedProfileId: number | null;
  lockedProfileId: number | null;
  isLoadingProfiles: boolean;
  disabled: boolean;
  models: AgentModel[];
  isModelReadOnly: boolean;
  selectedModelId: string | null;
  isLoadingModels: boolean;
  modelError: string | null;
  orderedSkills: readonly SavedAgentSkillRecord[];
  recommendedSkillIds: readonly number[];
  selectedSkillId: number | null;
  profileSelectRef: RefObject<HTMLButtonElement | null>;
  onSelectProfile: (profileId: number) => void;
  onSelectModel: (modelId: string) => void;
  onRefreshModels: () => void;
  onSelectSkill: (skillId: number | null) => void;
}

export function LaunchDirectPanel({
  profiles,
  selectedProfileId,
  lockedProfileId,
  isLoadingProfiles,
  disabled,
  models,
  isModelReadOnly,
  selectedModelId,
  isLoadingModels,
  modelError,
  orderedSkills,
  recommendedSkillIds,
  selectedSkillId,
  profileSelectRef,
  onSelectProfile,
  onSelectModel,
  onRefreshModels,
  onSelectSkill,
}: LaunchDirectPanelProps) {
  const { messages, t } = useI18n();

  const recommendedSkillSet = useMemo(
    () => new Set(recommendedSkillIds),
    [recommendedSkillIds],
  );
  const selectedSkill = useMemo(
    () =>
      selectedSkillId != null
        ? orderedSkills.find((skill) => skill.id === selectedSkillId)
        : undefined,
    [orderedSkills, selectedSkillId],
  );

  const profileItems = profiles.map((profile) => ({
    value: profile.id,
    label: `${profile.name}${profile.scope === "project" ? " (Project)" : " (Global)"}`,
  }));

  const skillItems = [
    ...orderedSkills.map((skill) => ({
      value: String(skill.id),
      label: skill.name,
    })),
    {
      value: NO_DIRECT_SKILL_VALUE,
      label: t("issues.launchNoSkill"),
    },
  ];

  const skillValue =
    selectedSkillId != null ? String(selectedSkillId) : NO_DIRECT_SKILL_VALUE;

  return (
    <div className="grid min-w-0 gap-3">
      <div className="grid min-w-0 gap-1.5">
        <Label
          htmlFor="run-agent-profile"
          className="text-xs text-muted-foreground"
        >
          {messages.issues.agentProfile}
        </Label>
        <Select
          disabled={lockedProfileId != null}
          items={profileItems}
          value={lockedProfileId ?? selectedProfileId}
          onValueChange={(value) => {
            onSelectProfile(value as number);
          }}
        >
          <SelectTrigger
            ref={profileSelectRef}
            id="run-agent-profile"
            aria-label={messages.issues.agentProfile}
            className="w-full"
            disabled={
              isLoadingProfiles ||
              disabled ||
              profiles.length === 0 ||
              lockedProfileId != null
            }
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {profiles.map((profile) => (
              <SelectItem key={profile.id} value={profile.id}>
                {profile.name}
                {profile.scope === "project" ? " (Project)" : " (Global)"}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <RunModelSelect
        models={models}
        isReadOnly={isModelReadOnly}
        selectedModelId={selectedModelId}
        isLoading={isLoadingModels}
        error={modelError}
        disabled={disabled}
        onSelectModel={onSelectModel}
        onRefresh={onRefreshModels}
      />

      <div className="grid min-w-0 gap-1.5">
        <Label
          htmlFor="run-direct-skill"
          className="gap-0 text-xs text-muted-foreground"
        >
          <span className="truncate">
            {recommendedSkillIds.length > 0
              ? t("issues.launchDirectSkillRecommendedLabel")
              : t("issues.launchDirectSkillLabel")}
          </span>
        </Label>
        <Select
          items={skillItems}
          value={skillValue}
          onValueChange={(nextValue) => {
            if (nextValue === NO_DIRECT_SKILL_VALUE) {
              onSelectSkill(null);
              return;
            }
            onSelectSkill(Number(nextValue));
          }}
        >
          <SelectTrigger
            id="run-direct-skill"
            aria-label={t("issues.launchDirectSkillLabel")}
            className="w-full"
            disabled={isLoadingProfiles || disabled}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {orderedSkills.map((skill) => {
              const subLabel = recommendedSkillSet.has(skill.id)
                ? t("issues.launchTagRecommended")
                : skill.sourceKind === "local"
                  ? t("issues.launchSkillLocal")
                  : t("issues.launchSkillManaged");
              return (
                <SelectItem key={skill.id} value={String(skill.id)}>
                  <span className="truncate">{skill.name}</span>
                  <Badge
                    variant="secondary"
                    className="ml-auto shrink-0 text-[10px]"
                  >
                    {subLabel}
                  </Badge>
                </SelectItem>
              );
            })}
            <SelectItem value={NO_DIRECT_SKILL_VALUE}>
              {t("issues.launchNoSkill")}
            </SelectItem>
          </SelectContent>
        </Select>
      </div>

      {selectedSkill ? (
        <div
          className="launch-flow-preview"
          data-testid="launch-direct-skill-summary"
        >
          <Badge
            variant="secondary"
            className="max-w-[45%] shrink-0 overflow-hidden"
          >
            <span className="min-w-0 truncate">{selectedSkill.name}</span>
          </Badge>
          <span className="min-w-0 flex-1 truncate">
            {selectedSkill.summary.trim() || selectedSkill.name}
          </span>
        </div>
      ) : null}
    </div>
  );
}
