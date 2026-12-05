import type {
  SettingsScopeFilter,
  UnifiedSettingsSection,
} from "./unified-settings-types";
import {
  useUnifiedAgentProfiles,
  type UnifiedConfirmFn,
} from "./use-unified-agent-profiles";
import { useUnifiedLabels } from "./use-unified-labels";
import { useUnifiedSkills } from "./use-unified-skills";

export interface UseUnifiedSettingsResourcesOptions {
  selectedProjectId: number | null;
  activeSection: UnifiedSettingsSection;
  scopeFilter: SettingsScopeFilter;
  confirm: UnifiedConfirmFn;
}

export function useUnifiedSettingsResources({
  selectedProjectId,
  activeSection,
  scopeFilter,
  confirm,
}: UseUnifiedSettingsResourcesOptions) {
  const effectiveScopeFilter: SettingsScopeFilter =
    selectedProjectId === null ? "global" : scopeFilter;

  const agents = useUnifiedAgentProfiles({
    selectedProjectId,
    effectiveScopeFilter,
    confirm,
  });
  const labels = useUnifiedLabels({
    selectedProjectId,
    effectiveScopeFilter,
    confirm,
  });
  const skills = useUnifiedSkills({
    selectedProjectId,
    activeSection,
    effectiveScopeFilter,
    confirm,
  });

  return {
    effectiveScopeFilter,
    ...agents,
    ...labels,
    ...skills,
  };
}
