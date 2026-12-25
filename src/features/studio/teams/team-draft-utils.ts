import type {
  AgentTeamRecord,
  SaveAgentTeamInput,
  TeamMemberRecord,
  ToolPermission,
} from "../../../shared/commands/agent-team-commands";
import type { AgentModel } from "../../../shared/commands/standalone-agent-session-commands";

const DEFAULT_MEMBER_AVATAR_COLOR = "#2563eb";

export const MEMBER_AVATAR_PRESET_COLORS = [
  "#2563eb",
  "#0f766e",
  "#7c3aed",
  "#db2777",
  "#ea580c",
  "#ca8a04",
  "#16a34a",
  "#475569",
] as const;

export interface TeamDraftMember {
  id: number | null;
  clientKey: string;
  name: string;
  abbr: string;
  abbrCustomized: boolean;
  avatarColor: string;
  summary: string;
  agentProfileId: number | null;
  defaultModel: string | null;
  toolPermission: ToolPermission;
  instructions: string;
  requiredSkillIds: number[];
  availableSkillIds: number[];
}

export interface TeamDraft {
  id: number;
  name: string;
  description: string;
  isDefault: boolean;
  enableLeader: boolean;
  leaderClientKey: string | null;
  maxDispatchRounds: number;
  members: TeamDraftMember[];
}

let clientKeySeq = 0;

function createTeamClientKey(): string {
  clientKeySeq += 1;
  return `team-member-draft-${clientKeySeq}`;
}

export function deriveMemberAbbr(name: string): string {
  const trimmed = name.trim();
  return trimmed ? Array.from(trimmed)[0] : "";
}

export function stripMarkdownToPlainText(markdown: string): string {
  return markdown
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[#*`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function countUniqueTeamSkillIds(
  members: readonly Pick<
    TeamMemberRecord,
    "requiredSkillIds" | "availableSkillIds"
  >[],
): number {
  const uniqueIds = new Set<number>();
  for (const member of members) {
    for (const id of member.requiredSkillIds) {
      uniqueIds.add(id);
    }
    for (const id of member.availableSkillIds) {
      uniqueIds.add(id);
    }
  }
  return uniqueIds.size;
}

export function isValidHexColor(value: string): boolean {
  return /^#[0-9a-fA-F]{6}$/.test(value.trim());
}

export function resolveSafeAvatarColor(value: string): string {
  const trimmed = value.trim();
  return isValidHexColor(trimmed) ? trimmed : DEFAULT_MEMBER_AVATAR_COLOR;
}

export function pickDefaultAgentModelId(
  models: readonly AgentModel[],
): string | null {
  const target = models.find((model) => model.isDefault) ?? models[0];
  return target ? target.modelId : null;
}

function memberRecordToDraft(member: TeamMemberRecord): TeamDraftMember {
  const trimmedAbbr = member.abbr.trim();
  const autoAbbr = deriveMemberAbbr(member.name);
  return {
    id: member.id,
    clientKey: `member-${member.id}`,
    name: member.name,
    abbr: trimmedAbbr || autoAbbr,
    abbrCustomized: trimmedAbbr.length > 0 && trimmedAbbr !== autoAbbr,
    avatarColor: member.avatarColor || DEFAULT_MEMBER_AVATAR_COLOR,
    summary: member.summary,
    agentProfileId: member.agentProfileId,
    defaultModel: member.defaultModel,
    toolPermission: member.toolPermission,
    instructions: member.instructions,
    requiredSkillIds: [...member.requiredSkillIds],
    availableSkillIds: [...member.availableSkillIds],
  };
}

export function teamRecordToDraft(team: AgentTeamRecord): TeamDraft {
  const members = team.members.map(memberRecordToDraft);
  const leaderMember =
    team.leaderMemberId === null
      ? undefined
      : members.find((member) => member.id === team.leaderMemberId);
  return {
    id: team.id,
    name: team.name,
    description: team.description,
    isDefault: team.isDefault,
    enableLeader: team.enableLeader,
    leaderClientKey: leaderMember ? leaderMember.clientKey : null,
    maxDispatchRounds: team.maxDispatchRounds,
    members,
  };
}

export function teamDraftToSaveInput(draft: TeamDraft): SaveAgentTeamInput {
  const leaderMember =
    draft.enableLeader && draft.leaderClientKey
      ? draft.members.find(
          (member) => member.clientKey === draft.leaderClientKey,
        )
      : undefined;

  return {
    id: draft.id,
    name: draft.name,
    description: draft.description,
    enableLeader: draft.enableLeader,
    leaderMemberId: leaderMember ? leaderMember.id : null,
    leaderClientKey: leaderMember ? leaderMember.clientKey : null,
    maxDispatchRounds: draft.maxDispatchRounds,
    members: draft.members.map((member) => ({
      id: member.id,
      clientKey: member.clientKey,
      name: member.name,
      abbr: member.abbr,
      avatarColor: member.avatarColor,
      summary: member.summary,
      agentProfileId: member.agentProfileId,
      defaultModel: member.defaultModel,
      toolPermission: member.toolPermission,
      instructions: member.instructions,
      requiredSkillIds: member.requiredSkillIds,
      availableSkillIds: member.availableSkillIds,
    })),
  };
}

export function serializeTeamDraft(draft: TeamDraft): string {
  return JSON.stringify({
    id: draft.id,
    name: draft.name,
    description: draft.description,
    enableLeader: draft.enableLeader,
    leaderClientKey: draft.leaderClientKey,
    maxDispatchRounds: draft.maxDispatchRounds,
    members: draft.members.map((member) => ({
      id: member.id,
      clientKey: member.clientKey,
      name: member.name,
      abbr: member.abbr,
      avatarColor: member.avatarColor,
      summary: member.summary,
      agentProfileId: member.agentProfileId,
      defaultModel: member.defaultModel,
      toolPermission: member.toolPermission,
      instructions: member.instructions,
      requiredSkillIds: member.requiredSkillIds,
      availableSkillIds: member.availableSkillIds,
    })),
  });
}

export function cycleMemberSkillLists(
  requiredSkillIds: readonly number[],
  availableSkillIds: readonly number[],
  skillId: number,
): { requiredSkillIds: number[]; availableSkillIds: number[] } {
  if (requiredSkillIds.includes(skillId)) {
    return {
      requiredSkillIds: requiredSkillIds.filter((id) => id !== skillId),
      availableSkillIds: [...availableSkillIds, skillId],
    };
  }
  if (availableSkillIds.includes(skillId)) {
    return {
      requiredSkillIds: [...requiredSkillIds],
      availableSkillIds: availableSkillIds.filter((id) => id !== skillId),
    };
  }
  return {
    requiredSkillIds: [...requiredSkillIds, skillId],
    availableSkillIds: [...availableSkillIds],
  };
}

export function createNewDraftMember(
  defaultName: string,
  agentProfileId: number | null,
  defaultModel: string | null,
): TeamDraftMember {
  return {
    id: null,
    clientKey: createTeamClientKey(),
    name: defaultName,
    abbr: deriveMemberAbbr(defaultName),
    abbrCustomized: false,
    avatarColor: DEFAULT_MEMBER_AVATAR_COLOR,
    summary: "",
    agentProfileId,
    defaultModel,
    toolPermission: "read_write",
    instructions: "",
    requiredSkillIds: [],
    availableSkillIds: [],
  };
}

export function cloneDraftMember(
  source: TeamDraftMember,
  copySuffix: string,
): TeamDraftMember {
  const nextName = `${source.name} ${copySuffix}`;
  return {
    ...source,
    id: null,
    clientKey: createTeamClientKey(),
    name: nextName,
    abbr: source.abbrCustomized ? source.abbr : deriveMemberAbbr(nextName),
    requiredSkillIds: [...source.requiredSkillIds],
    availableSkillIds: [...source.availableSkillIds],
  };
}

export function reorderMembersList(
  members: readonly TeamDraftMember[],
  index: number,
  direction: -1 | 1,
): TeamDraftMember[] {
  const targetIndex = index + direction;
  if (targetIndex < 0 || targetIndex >= members.length) {
    return [...members];
  }
  const nextMembers = [...members];
  const current = nextMembers[index];
  nextMembers[index] = nextMembers[targetIndex];
  nextMembers[targetIndex] = current;
  return nextMembers;
}

export function validateTeamDraftErrorKey(draft: TeamDraft): string | null {
  if (!draft.name.trim()) {
    return "errors.AGENT_PROFILE_VALIDATION_FAILED.teamNameRequired";
  }
  if (
    !Number.isInteger(draft.maxDispatchRounds) ||
    draft.maxDispatchRounds < 1
  ) {
    return "errors.AGENT_PROFILE_VALIDATION_FAILED.teamMaxDispatchRoundsInvalid";
  }
  for (const member of draft.members) {
    if (!member.name.trim()) {
      return "errors.AGENT_PROFILE_VALIDATION_FAILED.teamMemberNameRequired";
    }
    if (member.avatarColor.trim() && !isValidHexColor(member.avatarColor)) {
      return "studio.teams.memberColorInvalid";
    }
  }
  return null;
}
