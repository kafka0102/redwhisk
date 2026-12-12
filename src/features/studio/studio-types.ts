import type { ProjectSummary } from "../../app/app";

export type StudioSection =
  | "agents"
  | "skills"
  | "teams"
  | "workflows"
  | "labels";

export type StudioPlaceholderSection = Exclude<StudioSection, "labels">;

export interface StudioActivityProps {
  activeSection?: StudioSection;
  onSectionChange?: (section: StudioSection) => void;
  activeProject?: ProjectSummary | null;
}
