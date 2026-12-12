import type {
  AgentProfileRecord,
  SavedAgentSkillRecord,
} from "./settings-commands";

export function removeProfile(
  currentProfiles: AgentProfileRecord[],
  profileId: number,
): AgentProfileRecord[] {
  return currentProfiles.filter((profile) => profile.id !== profileId);
}

export function mergeSkill(
  currentSkills: SavedAgentSkillRecord[],
  savedSkill: SavedAgentSkillRecord,
): SavedAgentSkillRecord[] {
  const remaining = removeSkill(currentSkills, savedSkill.id);
  return [...remaining, savedSkill].sort((left, right) => left.id - right.id);
}

export function removeSkill(
  currentSkills: SavedAgentSkillRecord[],
  skillId: number,
): SavedAgentSkillRecord[] {
  return currentSkills.filter((skill) => skill.id !== skillId);
}
