import { describe, expect, it } from "vitest";
import type { AgentSkillRecord } from "../../../shared/agent-skills/agent-skill-commands";
import type { AgentSlashCommand } from "../agent-slash-commands";
import {
  applyComposerTriggerSelection,
  detectComposerTrigger,
  filterAndRankSkills,
  filterAndRankSlashCommands,
} from "./composer-trigger";

function makeSkill(
  overrides: Partial<AgentSkillRecord> & { name: string },
): AgentSkillRecord {
  const { name, ...rest } = overrides;
  return {
    name,
    path: `/skills/${name}/SKILL.md`,
    agentType: "codex",
    scope: "global",
    projectId: null,
    sourceRoot: "/skills",
    description: null,
    userInvocable: true,
    disableModelInvocation: false,
    overridesGlobal: false,
    ...rest,
  };
}

function makeCommand(
  overrides: Partial<AgentSlashCommand> & { name: string },
): AgentSlashCommand {
  const { name, ...rest } = overrides;
  return {
    name,
    description: null,
    inputHint: null,
    source: "built_in",
    ...rest,
  };
}

describe("detectComposerTrigger", () => {
  it("detects ASCII $ at start, after whitespace, mid-word, and alphanumeric non-currency tokens like $2fa", () => {
    expect(detectComposerTrigger("$", 1)).toEqual({
      kind: "skill",
      query: "",
      rangeStart: 0,
      rangeEnd: 1,
    });
    expect(detectComposerTrigger("$tdd", 4)).toEqual({
      kind: "skill",
      query: "tdd",
      rangeStart: 0,
      rangeEnd: 4,
    });
    expect(detectComposerTrigger("run $tdd now", 8)).toEqual({
      kind: "skill",
      query: "tdd",
      rangeStart: 4,
      rangeEnd: 8,
    });
    expect(detectComposerTrigger("\t$tdd", 5)).toEqual({
      kind: "skill",
      query: "tdd",
      rangeStart: 1,
      rangeEnd: 5,
    });
    expect(detectComposerTrigger("line1\n$tdd", 10)).toEqual({
      kind: "skill",
      query: "tdd",
      rangeStart: 6,
      rangeEnd: 10,
    });
    expect(detectComposerTrigger("run $tdd now", 6)).toEqual({
      kind: "skill",
      query: "t",
      rangeStart: 4,
      rangeEnd: 8,
    });
    expect(detectComposerTrigger("$2fa", 4)).toEqual({
      kind: "skill",
      query: "2fa",
      rangeStart: 0,
      rangeEnd: 4,
    });
  });

  it("clamps out-of-range cursor and returns null before trigger or after trailing whitespace", () => {
    expect(detectComposerTrigger("", 0)).toBeNull();
    expect(detectComposerTrigger("$tdd", -3)).toBeNull();
    expect(detectComposerTrigger("$tdd", 0)).toBeNull();
    expect(detectComposerTrigger("$tdd", 99)).toEqual({
      kind: "skill",
      query: "tdd",
      rangeStart: 0,
      rangeEnd: 4,
    });
    expect(detectComposerTrigger("$ ", 2)).toBeNull();
    expect(detectComposerTrigger("$tdd ", 5)).toBeNull();
  });

  it("rejects $ false positives: mid-word, currency amounts, paths, and non-ASCII currency", () => {
    expect(detectComposerTrigger("foo$bar", 7)).toBeNull();
    expect(detectComposerTrigger("($tdd)", 5)).toBeNull();
    expect(detectComposerTrigger("$5", 2)).toBeNull();
    expect(detectComposerTrigger("$50", 3)).toBeNull();
    expect(detectComposerTrigger("$9.99", 5)).toBeNull();
    expect(detectComposerTrigger("$10k.", 5)).toBeNull();
    expect(detectComposerTrigger("($5)", 3)).toBeNull();
    expect(detectComposerTrigger("(price $5)", 9)).toBeNull();
    expect(detectComposerTrigger("$HOME/bin", 9)).toBeNull();
    expect(detectComposerTrigger("$HOME/bin", 5)).toBeNull();
    expect(detectComposerTrigger("$a\\b", 4)).toBeNull();
    expect(detectComposerTrigger("$a\\b", 2)).toBeNull();
    expect(detectComposerTrigger("¥199", 4)).toBeNull();
    expect(detectComposerTrigger("€tdd", 4)).toBeNull();
  });

  it("detects / only on the first line before any non-whitespace character", () => {
    expect(detectComposerTrigger("/", 1)).toEqual({
      kind: "slash-command",
      query: "",
      rangeStart: 0,
      rangeEnd: 1,
    });
    expect(detectComposerTrigger("/comp", 5)).toEqual({
      kind: "slash-command",
      query: "comp",
      rangeStart: 0,
      rangeEnd: 5,
    });
    expect(detectComposerTrigger("  /rev", 6)).toEqual({
      kind: "slash-command",
      query: "rev",
      rangeStart: 2,
      rangeEnd: 6,
    });
    expect(detectComposerTrigger("\t /rev", 6)).toEqual({
      kind: "slash-command",
      query: "rev",
      rangeStart: 2,
      rangeEnd: 6,
    });
    expect(detectComposerTrigger("/review fix", 4)).toEqual({
      kind: "slash-command",
      query: "rev",
      rangeStart: 0,
      rangeEnd: 7,
    });
  });

  it("rejects / false positives: mid-sentence, later lines, paths, right-adjacent slash, and argument phase", () => {
    expect(detectComposerTrigger("run /comp", 9)).toBeNull();
    expect(detectComposerTrigger("\n/comp", 6)).toBeNull();
    expect(detectComposerTrigger("first\n/comp", 11)).toBeNull();
    expect(detectComposerTrigger("/src/app.ts", 11)).toBeNull();
    expect(detectComposerTrigger("/src/app.ts", 4)).toBeNull();
    expect(detectComposerTrigger("//comment", 9)).toBeNull();
    expect(detectComposerTrigger("/Users\\a", 8)).toBeNull();
    expect(detectComposerTrigger("/review fix", 11)).toBeNull();
    expect(detectComposerTrigger("/review ", 8)).toBeNull();
  });
});

describe("applyComposerTriggerSelection", () => {
  it("inserts $skill or /command with a single trailing space and consumes one existing right-side space", () => {
    const skillAtEnd = applyComposerTriggerSelection(
      "run $td",
      { kind: "skill", query: "td", rangeStart: 4, rangeEnd: 7 },
      "tdd",
    );
    expect(skillAtEnd).toEqual({
      nextText: "run $tdd ",
      nextCursor: 9,
    });

    const skillBeforeSpace = applyComposerTriggerSelection(
      "run $td fast",
      { kind: "skill", query: "td", rangeStart: 4, rangeEnd: 7 },
      "tdd",
    );
    expect(skillBeforeSpace).toEqual({
      nextText: "run $tdd fast",
      nextCursor: 9,
    });

    const slashWithTwoSpaces = applyComposerTriggerSelection(
      "  /rev  now",
      { kind: "slash-command", query: "rev", rangeStart: 2, rangeEnd: 6 },
      "review",
    );
    expect(slashWithTwoSpaces).toEqual({
      nextText: "  /review  now",
      nextCursor: 10,
    });

    const slashAtEnd = applyComposerTriggerSelection(
      "/comp",
      { kind: "slash-command", query: "comp", rangeStart: 0, rangeEnd: 5 },
      "compact",
    );
    expect(slashAtEnd).toEqual({
      nextText: "/compact ",
      nextCursor: 9,
    });
  });
});

describe("filterAndRankSkills", () => {
  it("filters userInvocable === false and deduplicates case-insensitively keeping first occurrence", () => {
    const ranked = filterAndRankSkills(
      [
        makeSkill({ name: "hidden", userInvocable: false }),
        makeSkill({ name: "TDD", scope: "project", description: "first" }),
        makeSkill({ name: "tdd", scope: "global", description: "second" }),
        makeSkill({ name: "alpha", scope: "global" }),
      ],
      "",
    );

    expect(ranked.map((item) => item.name)).toEqual(["TDD", "alpha"]);
    expect(ranked[0].description).toBe("first");
  });

  it("ranks empty query with project (including overridesGlobal) before global and localeCompare within scope", () => {
    const ranked = filterAndRankSkills(
      [
        makeSkill({ name: "aaa-global", scope: "global" }),
        makeSkill({
          name: "zzz-override",
          scope: "project",
          overridesGlobal: true,
        }),
        makeSkill({ name: "mmm-project", scope: "project" }),
        makeSkill({ name: "bbb-global", scope: "global" }),
      ],
      "   ",
    );

    expect(ranked.map((item) => item.name)).toEqual([
      "mmm-project",
      "zzz-override",
      "aaa-global",
      "bbb-global",
    ]);
  });

  it("enforces every scoring tier against reversed secondary tie-breakers (deleting any tier breaks order)", () => {
    // 1. Exact (0) beats Prefix (2) even when Prefix has project scope
    const exactVsPrefix = filterAndRankSkills(
      [
        makeSkill({ name: "tdd-pro", scope: "project" }),
        makeSkill({ name: "tdd", scope: "global" }),
      ],
      "tdd",
    );
    expect(exactVsPrefix.map((item) => item.name)).toEqual(["tdd", "tdd-pro"]);

    // 2. Prefix (2) beats Boundary (4) even when Boundary is project & alphabetically smaller
    const prefixVsBoundary = filterAndRankSkills(
      [
        makeSkill({ name: "alpha-tdd", scope: "project" }),
        makeSkill({ name: "tdd-zeta", scope: "global" }),
      ],
      "tdd",
    );
    expect(prefixVsBoundary.map((item) => item.name)).toEqual([
      "tdd-zeta",
      "alpha-tdd",
    ]);

    // 3. Boundary (-, _, :) (4) beats Substring (6) even when Substring is project & smaller
    const boundaryVsSubstring = filterAndRankSkills(
      [
        makeSkill({ name: "atdda", scope: "project" }),
        makeSkill({ name: "zeta_tdd", scope: "global" }),
        makeSkill({ name: "omega:tdd", scope: "global" }),
      ],
      "tdd",
    );
    expect(boundaryVsSubstring.map((item) => item.name)).toEqual([
      "omega:tdd",
      "zeta_tdd",
      "atdda",
    ]);

    // 4. Substring (6) beats Description prefix (22) even when Description prefix is project & smaller
    const substringVsDescPrefix = filterAndRankSkills(
      [
        makeSkill({
          name: "aaa",
          scope: "project",
          description: "tdd helper",
        }),
        makeSkill({ name: "zzztdd", scope: "global", description: null }),
      ],
      "tdd",
    );
    expect(substringVsDescPrefix.map((item) => item.name)).toEqual([
      "zzztdd",
      "aaa",
    ]);

    // 5. Description prefix (22) beats Description substring (26)
    const descPrefixVsDescSub = filterAndRankSkills(
      [
        makeSkill({
          name: "aaa",
          scope: "project",
          description: "run tdd workflow",
        }),
        makeSkill({
          name: "zzz",
          scope: "global",
          description: "tdd helper",
        }),
      ],
      "tdd",
    );
    expect(descPrefixVsDescSub.map((item) => item.name)).toEqual([
      "zzz",
      "aaa",
    ]);

    // 6. Description substring (26) beats Scope match (40)
    const descSubVsScope = filterAndRankSkills(
      [
        makeSkill({ name: "aaa", scope: "project", description: null }),
        makeSkill({
          name: "zzz",
          scope: "global",
          description: "for project tasks",
        }),
      ],
      "project",
    );
    expect(descSubVsScope.map((item) => item.name)).toEqual(["zzz", "aaa"]);

    // 7. Scope match (40) beats Fuzzy subsequence (100) even when Fuzzy has project scope & smaller name
    const scopeVsFuzzy = filterAndRankSkills(
      [
        makeSkill({ name: "g_a_l", scope: "project", description: null }),
        makeSkill({ name: "g_z_l", scope: "global", description: null }),
      ],
      "gl",
    );
    expect(scopeVsFuzzy.map((item) => item.name)).toEqual(["g_z_l", "g_a_l"]);

    // 8. Tie-breaker: same score -> project beats global regardless of input order, then localeCompare
    const tieBreakers = filterAndRankSkills(
      [
        makeSkill({ name: "beta-tdd", scope: "project" }),
        makeSkill({ name: "aaa-tdd", scope: "global" }),
        makeSkill({ name: "alpha-tdd", scope: "project" }),
        makeSkill({ name: "zzz-tdd", scope: "global" }),
        makeSkill({ name: "unrelated", scope: "project", description: "none" }),
      ],
      "tdd",
    );
    expect(tieBreakers.map((item) => item.name)).toEqual([
      "alpha-tdd",
      "beta-tdd",
      "aaa-tdd",
      "zzz-tdd",
    ]);
  });
});

describe("filterAndRankSlashCommands", () => {
  it("deduplicates case-insensitively and sorts empty query by localeCompare", () => {
    const ranked = filterAndRankSlashCommands(
      [
        makeCommand({ name: "Review", description: "first" }),
        makeCommand({ name: "review", description: "second" }),
        makeCommand({ name: "compact" }),
      ],
      "",
    );
    expect(ranked.map((item) => item.name)).toEqual(["compact", "Review"]);
    expect(ranked[1].description).toBe("first");
  });

  it("enforces every slash-command scoring tier with reversed alphabetical tie-breakers", () => {
    // Exact (0) < Prefix (2)
    const exactVsPrefix = filterAndRankSlashCommands(
      [makeCommand({ name: "rev-a" }), makeCommand({ name: "rev" })],
      "rev",
    );
    expect(exactVsPrefix.map((item) => item.name)).toEqual(["rev", "rev-a"]);
    expect(exactVsPrefix[0].score).toBeLessThan(exactVsPrefix[1].score);

    // Prefix (2) < Boundary (4)
    const prefixVsBoundary = filterAndRankSlashCommands(
      [makeCommand({ name: "alpha-rev" }), makeCommand({ name: "rev-zeta" })],
      "rev",
    );
    expect(prefixVsBoundary.map((item) => item.name)).toEqual([
      "rev-zeta",
      "alpha-rev",
    ]);

    // Boundary (4) < Substring (6)
    const boundaryVsSub = filterAndRankSlashCommands(
      [makeCommand({ name: "areva" }), makeCommand({ name: "zeta:rev" })],
      "rev",
    );
    expect(boundaryVsSub.map((item) => item.name)).toEqual([
      "zeta:rev",
      "areva",
    ]);

    // Substring (6) < Description prefix (22)
    const subVsDescPrefix = filterAndRankSlashCommands(
      [
        makeCommand({ name: "aaa", description: "rev changes" }),
        makeCommand({ name: "zzzrev", description: null }),
      ],
      "rev",
    );
    expect(subVsDescPrefix.map((item) => item.name)).toEqual(["zzzrev", "aaa"]);

    // Description prefix (22) < Description substring (26)
    const descPrefixVsSub = filterAndRankSlashCommands(
      [
        makeCommand({ name: "aaa", description: "run rev check" }),
        makeCommand({ name: "zzz", description: "rev changes" }),
      ],
      "rev",
    );
    expect(descPrefixVsSub.map((item) => item.name)).toEqual(["zzz", "aaa"]);

    // Description substring (26) < Fuzzy subsequence (100)
    const descSubVsFuzzy = filterAndRankSlashCommands(
      [
        makeCommand({ name: "r_a_e_v", description: null }),
        makeCommand({ name: "zzz", description: "run rev check" }),
        makeCommand({ name: "nope", description: "other" }),
      ],
      "rev",
    );
    expect(descSubVsFuzzy.map((item) => item.name)).toEqual(["zzz", "r_a_e_v"]);
  });
});
