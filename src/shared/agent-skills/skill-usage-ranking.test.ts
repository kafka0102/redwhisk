import { describe, expect, it } from "vitest";
import {
  TOP_PRIORITIZED_SKILL_COUNT,
  buildPrioritizedSkillKeys,
  buildPrioritizedSkillRankMap,
  normalizeSkillKey,
  rankSkillsByUsageAndTeam,
  type SkillUsageRankingData,
} from "./skill-usage-ranking";

describe("skill-usage-ranking", () => {
  it("exports TOP_PRIORITIZED_SKILL_COUNT as 5 and normalizes skill keys", () => {
    expect(TOP_PRIORITIZED_SKILL_COUNT).toBe(5);
    expect(normalizeSkillKey("  Code-Review  ")).toBe("code-review");
    expect(normalizeSkillKey("TDD")).toBe("tdd");
  });

  it("returns empty prioritized keys, empty rank map, and shallow copy when ranking is null or undefined", () => {
    const skills = [{ name: "beta" }, { name: "alpha" }];

    expect(buildPrioritizedSkillKeys(["beta", "alpha"], null)).toEqual([]);
    expect(buildPrioritizedSkillKeys(["beta", "alpha"], undefined)).toEqual([]);
    expect(buildPrioritizedSkillRankMap(["beta", "alpha"], null).size).toBe(0);
    expect(
      buildPrioritizedSkillRankMap(["beta", "alpha"], undefined).size,
    ).toBe(0);

    const rankedNull = rankSkillsByUsageAndTeam(skills, null);
    expect(rankedNull).toEqual(skills);
    expect(rankedNull).not.toBe(skills);

    const rankedUndefined = rankSkillsByUsageAndTeam(skills, undefined);
    expect(rankedUndefined).toEqual(skills);
    expect(rankedUndefined).not.toBe(skills);
  });

  it("sorts recent usage by usageCount DESC, lastUsedAt DESC, skillKey ASC with reversed tie-breakers", () => {
    const ranking: SkillUsageRankingData = {
      recentUsage: [
        {
          skillKey: "alpha",
          skillName: "alpha",
          usageCount: 3,
          lastUsedAt: 999,
        },
        {
          skillKey: "zeta",
          skillName: "zeta",
          usageCount: 5,
          lastUsedAt: 100,
        },
        {
          skillKey: "bravo",
          skillName: "bravo",
          usageCount: 3,
          lastUsedAt: 200,
        },
        {
          skillKey: "mike",
          skillName: "mike",
          usageCount: 3,
          lastUsedAt: 500,
        },
        {
          skillKey: "echo",
          skillName: "echo",
          usageCount: 2,
          lastUsedAt: 100,
        },
        {
          skillKey: "delta",
          skillName: "delta",
          usageCount: 2,
          lastUsedAt: 100,
        },
      ],
      teamRoleSkills: [
        {
          skillKey: "unused-team-skill",
          skillName: "unused-team-skill",
          memberCount: 99,
          requiredMemberCount: 99,
        },
      ],
    };

    const keys = buildPrioritizedSkillKeys(
      ["alpha", "zeta", "bravo", "mike", "echo", "delta", "unused-team-skill"],
      ranking,
    );

    expect(keys).toEqual(["zeta", "alpha", "mike", "bravo", "delta", "echo"]);
  });

  it("returns all matched recent usage items without appending team skills when count is 5 or 7", () => {
    const makeRecent = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        skillKey: `recent-${index + 1}`,
        skillName: `recent-${index + 1}`,
        usageCount: 10 - index,
        lastUsedAt: 1000 - index,
      }));
    const teamRoleSkills = [
      {
        skillKey: "team-top",
        skillName: "team-top",
        memberCount: 50,
        requiredMemberCount: 50,
      },
    ];

    const availableFive = [
      "recent-1",
      "recent-2",
      "recent-3",
      "recent-4",
      "recent-5",
      "team-top",
    ];
    expect(
      buildPrioritizedSkillKeys(availableFive, {
        recentUsage: makeRecent(5),
        teamRoleSkills,
      }),
    ).toEqual(["recent-1", "recent-2", "recent-3", "recent-4", "recent-5"]);

    const availableSeven = [...availableFive, "recent-6", "recent-7"];
    expect(
      buildPrioritizedSkillKeys(availableSeven, {
        recentUsage: makeRecent(7),
        teamRoleSkills,
      }),
    ).toEqual([
      "recent-1",
      "recent-2",
      "recent-3",
      "recent-4",
      "recent-5",
      "recent-6",
      "recent-7",
    ]);
  });

  it("deduplicates recent usage case-insensitively with trimmed keys and skips unavailable skills", () => {
    const ranking: SkillUsageRankingData = {
      recentUsage: [
        {
          skillKey: "deleted-skill",
          skillName: "deleted-skill",
          usageCount: 99,
          lastUsedAt: 9999,
        },
        {
          skillKey: "  ALPHA  ",
          skillName: "ALPHA",
          usageCount: 4,
          lastUsedAt: 500,
        },
        {
          skillKey: "alpha",
          skillName: "alpha",
          usageCount: 2,
          lastUsedAt: 900,
        },
        {
          skillKey: "Beta",
          skillName: "Beta",
          usageCount: 3,
          lastUsedAt: 400,
        },
      ],
      teamRoleSkills: [],
    };

    const keys = buildPrioritizedSkillKeys(
      ["  alpha ", "BETA", "gamma"],
      ranking,
    );

    expect(keys).toEqual(["alpha", "beta"]);
  });

  it("backfills up to 5 items from teamRoleSkills sorted by memberCount DESC, requiredMemberCount DESC, skillKey ASC while skipping duplicates and unavailable skills", () => {
    const ranking: SkillUsageRankingData = {
      recentUsage: [
        {
          skillKey: "deleted",
          skillName: "deleted",
          usageCount: 99,
          lastUsedAt: 9000,
        },
        {
          skillKey: "b",
          skillName: "b",
          usageCount: 3,
          lastUsedAt: 200,
        },
        {
          skillKey: "a",
          skillName: "a",
          usageCount: 3,
          lastUsedAt: 100,
        },
      ],
      teamRoleSkills: [
        {
          skillKey: "unavailable-team",
          skillName: "unavailable-team",
          memberCount: 20,
          requiredMemberCount: 20,
        },
        {
          skillKey: "  A ",
          skillName: "A",
          memberCount: 15,
          requiredMemberCount: 15,
        },
        {
          skillKey: "d",
          skillName: "d",
          memberCount: 4,
          requiredMemberCount: 1,
        },
        {
          skillKey: "c",
          skillName: "c",
          memberCount: 4,
          requiredMemberCount: 2,
        },
        {
          skillKey: "z",
          skillName: "z",
          memberCount: 5,
          requiredMemberCount: 0,
        },
        {
          skillKey: "f",
          skillName: "f",
          memberCount: 1,
          requiredMemberCount: 1,
        },
        {
          skillKey: "e",
          skillName: "e",
          memberCount: 1,
          requiredMemberCount: 0,
        },
      ],
    };

    expect(
      buildPrioritizedSkillKeys(["a", "b", "c", "d", "e", "f", "z"], ranking),
    ).toEqual(["b", "a", "z", "c", "d"]);

    const specRanking: SkillUsageRankingData = {
      recentUsage: [
        {
          skillKey: "deleted",
          skillName: "deleted",
          usageCount: 99,
          lastUsedAt: 9000,
        },
        {
          skillKey: "b",
          skillName: "b",
          usageCount: 3,
          lastUsedAt: 200,
        },
        {
          skillKey: "a",
          skillName: "a",
          usageCount: 3,
          lastUsedAt: 100,
        },
      ],
      teamRoleSkills: [
        {
          skillKey: "c",
          skillName: "c",
          memberCount: 4,
          requiredMemberCount: 2,
        },
        {
          skillKey: "d",
          skillName: "d",
          memberCount: 4,
          requiredMemberCount: 1,
        },
        {
          skillKey: "e",
          skillName: "e",
          memberCount: 1,
          requiredMemberCount: 0,
        },
        {
          skillKey: "f",
          skillName: "f",
          memberCount: 1,
          requiredMemberCount: 1,
        },
      ],
    };

    expect(
      buildPrioritizedSkillKeys(["a", "b", "c", "d", "e", "f"], specRanking),
    ).toEqual(["b", "a", "c", "d", "f"]);
  });

  it("uses skillKey ASC tie-breaker when teamRoleSkills share memberCount and requiredMemberCount", () => {
    const ranking: SkillUsageRankingData = {
      recentUsage: [],
      teamRoleSkills: [
        {
          skillKey: "gamma",
          skillName: "gamma",
          memberCount: 2,
          requiredMemberCount: 1,
        },
        {
          skillKey: "delta",
          skillName: "delta",
          memberCount: 2,
          requiredMemberCount: 1,
        },
      ],
    };

    expect(buildPrioritizedSkillKeys(["gamma", "delta"], ranking)).toEqual([
      "delta",
      "gamma",
    ]);
  });

  it("builds rank map and stably moves prioritized skills ahead while preserving original order for remaining items", () => {
    const ranking: SkillUsageRankingData = {
      recentUsage: [
        {
          skillKey: "alpha",
          skillName: "alpha",
          usageCount: 8,
          lastUsedAt: 200,
        },
        {
          skillKey: "beta",
          skillName: "beta",
          usageCount: 5,
          lastUsedAt: 300,
        },
      ],
      teamRoleSkills: [
        {
          skillKey: "gamma",
          skillName: "gamma",
          memberCount: 3,
          requiredMemberCount: 1,
        },
      ],
    };

    const skills = [
      { name: "plain-1", id: 1 },
      { name: "  GAMMA ", id: 2 },
      { name: "plain-2", id: 3 },
      { name: "Beta", id: 4 },
      { name: "plain-3", id: 5 },
      { name: "ALPHA", id: 6 },
    ];

    const rankMap = buildPrioritizedSkillRankMap(
      skills.map((skill) => skill.name),
      ranking,
    );
    expect(Array.from(rankMap.entries())).toEqual([
      ["alpha", 0],
      ["beta", 1],
      ["gamma", 2],
    ]);

    const ranked = rankSkillsByUsageAndTeam(skills, ranking);
    expect(ranked.map((skill) => skill.id)).toEqual([6, 4, 2, 1, 3, 5]);
    expect(ranked).not.toBe(skills);
  });
});
