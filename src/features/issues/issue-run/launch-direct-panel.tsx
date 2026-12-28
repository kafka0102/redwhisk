import type { RefObject } from "react";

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
import { RunSkillCombobox } from "./run-skill-combobox";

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

  const profileItems = profiles.map((profile) => ({
    value: profile.id,
    label: profile.name,
  }));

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
          <span className="truncate">{t("issues.executionSkill")}</span>
        </Label>
        <RunSkillCombobox
          id="run-direct-skill"
          skills={orderedSkills}
          recommendedSkillIds={recommendedSkillIds}
          value={selectedSkillId}
          disabled={isLoadingProfiles || disabled}
          onSelect={onSelectSkill}
        />
      </div>
    </div>
  );
}
