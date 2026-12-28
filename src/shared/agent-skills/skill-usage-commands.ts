import { invokeCommand } from "../commands/command-client";
import { subscribeTauriEvent } from "../tauri-event/use-tauri-event";

export type SkillUsageScene = "issue_launch" | "session_composer";

export interface SkillUsageStatRecord {
  skillKey: string;
  skillName: string;
  usageCount: number;
  lastUsedAt: number;
}

export interface TeamSkillBindingRankRecord {
  skillKey: string;
  skillName: string;
  memberCount: number;
  requiredMemberCount: number;
}

export interface GetSkillUsageRankingInput {
  scene: SkillUsageScene;
}

export interface SkillUsageRankingResponse {
  scene: SkillUsageScene;
  recentUsage: SkillUsageStatRecord[];
  teamRoleSkills: TeamSkillBindingRankRecord[];
}

export interface SkillUsageUpdatedEvent {
  scene: SkillUsageScene;
}

export const SKILL_USAGE_UPDATED_EVENT = "skill-usage-updated";

export function getSkillUsageRanking(
  input: GetSkillUsageRankingInput,
): Promise<SkillUsageRankingResponse> {
  return invokeCommand<SkillUsageRankingResponse>("get_skill_usage_ranking", {
    input,
  });
}

export function subscribeSkillUsageUpdated(
  handler: (event: SkillUsageUpdatedEvent) => void,
): () => void {
  return subscribeTauriEvent<SkillUsageUpdatedEvent>(
    SKILL_USAGE_UPDATED_EVENT,
    handler,
  );
}
