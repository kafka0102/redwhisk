import type {
  SkillUsageRankingResponse,
  SkillUsageStatRecord,
  TeamSkillBindingRankRecord,
} from "./skill-usage-commands";

export const TOP_PRIORITIZED_SKILL_COUNT = 5;

export type SkillUsageRankingData = Pick<
  SkillUsageRankingResponse,
  "recentUsage" | "teamRoleSkills"
>;

interface RankedCandidate<T> {
  key: string;
  record: T;
}

export function normalizeSkillKey(name: string): string {
  return name.trim().toLowerCase();
}

function compareRecentUsage(
  left: RankedCandidate<SkillUsageStatRecord>,
  right: RankedCandidate<SkillUsageStatRecord>,
): number {
  if (left.record.usageCount !== right.record.usageCount) {
    return right.record.usageCount - left.record.usageCount;
  }
  if (left.record.lastUsedAt !== right.record.lastUsedAt) {
    return right.record.lastUsedAt - left.record.lastUsedAt;
  }
  return left.key.localeCompare(right.key);
}

function compareTeamRoleSkill(
  left: RankedCandidate<TeamSkillBindingRankRecord>,
  right: RankedCandidate<TeamSkillBindingRankRecord>,
): number {
  if (left.record.memberCount !== right.record.memberCount) {
    return right.record.memberCount - left.record.memberCount;
  }
  if (left.record.requiredMemberCount !== right.record.requiredMemberCount) {
    return right.record.requiredMemberCount - left.record.requiredMemberCount;
  }
  return left.key.localeCompare(right.key);
}

export function buildPrioritizedSkillKeys(
  availableNames: readonly string[],
  ranking: SkillUsageRankingData | null | undefined,
): string[] {
  if (ranking == null) {
    return [];
  }

  const availableSet = new Set(availableNames.map(normalizeSkillKey));
  const result: string[] = [];
  const seenKeys = new Set<string>();

  const recentCandidates = ranking.recentUsage
    .map((record) => ({ key: normalizeSkillKey(record.skillKey), record }))
    .sort(compareRecentUsage);

  for (const candidate of recentCandidates) {
    if (!availableSet.has(candidate.key) || seenKeys.has(candidate.key)) {
      continue;
    }
    seenKeys.add(candidate.key);
    result.push(candidate.key);
  }

  if (result.length < TOP_PRIORITIZED_SKILL_COUNT) {
    const teamCandidates = ranking.teamRoleSkills
      .map((record) => ({ key: normalizeSkillKey(record.skillKey), record }))
      .sort(compareTeamRoleSkill);

    for (const candidate of teamCandidates) {
      if (!availableSet.has(candidate.key) || seenKeys.has(candidate.key)) {
        continue;
      }
      seenKeys.add(candidate.key);
      result.push(candidate.key);
      if (result.length === TOP_PRIORITIZED_SKILL_COUNT) {
        break;
      }
    }
  }

  return result;
}

export function buildPrioritizedSkillRankMap(
  availableNames: readonly string[],
  ranking: SkillUsageRankingData | null | undefined,
): Map<string, number> {
  const rankMap = new Map<string, number>();
  buildPrioritizedSkillKeys(availableNames, ranking).forEach((key, index) => {
    rankMap.set(key, index);
  });
  return rankMap;
}

export function rankSkillsByUsageAndTeam<T extends { name: string }>(
  skills: readonly T[],
  ranking: SkillUsageRankingData | null | undefined,
): T[] {
  const rankMap = buildPrioritizedSkillRankMap(
    skills.map((skill) => skill.name),
    ranking,
  );
  const prioritized: Array<{ skill: T; rank: number }> = [];
  const remaining: T[] = [];

  for (const skill of skills) {
    const rank = rankMap.get(normalizeSkillKey(skill.name));
    if (rank === undefined) {
      remaining.push(skill);
    } else {
      prioritized.push({ skill, rank });
    }
  }

  prioritized.sort((left, right) => left.rank - right.rank);
  return [...prioritized.map((entry) => entry.skill), ...remaining];
}
