import type { ProjectSummary } from "../../app/app";

export type StudioSection =
  | "agents"
  | "skills"
  | "teams"
  | "workflows"
  | "labels";

export type StudioPlaceholderSection = Exclude<
  StudioSection,
  "agents" | "skills" | "teams" | "labels"
>;

export interface StudioTeamTarget {
  teamId: number;
  memberId?: number;
  nonce: number;
}

export interface StudioWorkflowTarget {
  workflowId: number;
  nonce: number;
}

export interface StudioActivityProps {
  activeSection?: StudioSection;
  onSectionChange?: (section: StudioSection) => void;
  activeProject?: ProjectSummary | null;
}
