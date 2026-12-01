import type { WorkspaceMode } from "../agent-session-commands";

export interface StandaloneCreatePreferences {
  agentProfileId?: number;
  workspaceMode?: WorkspaceMode;
}

const preferencesByProject = new Map<number, StandaloneCreatePreferences>();

export function getStandaloneCreatePreferences(
  projectId: number,
): StandaloneCreatePreferences | undefined {
  return preferencesByProject.get(projectId);
}

export function saveStandaloneCreatePreferences(
  projectId: number,
  preferences: StandaloneCreatePreferences,
): void {
  preferencesByProject.set(projectId, preferences);
}

export function resetStandaloneCreatePreferencesForTests(): void {
  preferencesByProject.clear();
}
