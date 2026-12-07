import type { ProjectSummary } from "../../app/app";
import type { WindowMode } from "../../shared/commands/app-commands";

export type UnifiedSettingsSection =
  | "general"
  | "profile"
  | "projects"
  | "agents"
  | "skills"
  | "labels"
  | "project-general"
  | "project-issues"
  | "about";

export type SettingsScopeFilter = "all" | "global" | "project";

export interface UnifiedSettingsActivityProps {
  activeSection?: UnifiedSettingsSection;
  onSectionChange?: (section: UnifiedSettingsSection) => void;
  activeProject?: ProjectSummary | null;
  projects?: ProjectSummary[];
  onProjectUpdated?: (project: ProjectSummary) => void;
  onProjectRemoved?: (projectId: number) => void;
  runningWindowMode?: WindowMode;
}
