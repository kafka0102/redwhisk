import type { SettingsScopeFilter } from "./unified-settings-types";
import { useUnifiedSkills, type UnifiedConfirmFn } from "./use-unified-skills";

export interface UseUnifiedSettingsResourcesOptions {
  selectedProjectId: number | null;
  activeSection: string;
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

  const skills = useUnifiedSkills({
    selectedProjectId,
    activeSection,
    effectiveScopeFilter,
    confirm,
  });

  return {
    effectiveScopeFilter,
    ...skills,
  };
}
