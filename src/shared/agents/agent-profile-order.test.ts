import { describe, expect, it } from "vitest";

import type { AgentProfileRecord } from "../commands/agent-profile-commands";
import {
  applyAgentDisplayOrder,
  mergeAgentProfilesByDisplayOrder,
  mergeVisibleAgentOrderIntoAllProfiles,
  placeSavedAgentProfile,
} from "./agent-profile-order";

function makeProfile(
  overrides: Partial<AgentProfileRecord>,
): AgentProfileRecord {
  return {
    id: 1,
    name: "Agent",
    agentType: "codex",
    command: "codex",
    scope: "global",
    projectId: null,
    mode: "full-access",
    dangerous: true,
    defaultSkill: "",
    promptTemplate: "",
    del: 0,
    displayMode: "json",
    enabled: true,
    displayOrder: 1,
    ...overrides,
  };
}

describe("mergeVisibleAgentOrderIntoAllProfiles", () => {
  it("reorders visible slots while hidden profiles keep their positions", () => {
    const profiles = [
      makeProfile({ id: 11, agentType: "codex" }),
      makeProfile({ id: 22, agentType: "deepseek" }),
      makeProfile({ id: 33, agentType: "grok" }),
    ];

    expect(mergeVisibleAgentOrderIntoAllProfiles(profiles, [33, 11])).toEqual([
      33, 22, 11,
    ]);
    // 当 orderedVisibleIds 短于可见项数量时回退保留原 id
    expect(mergeVisibleAgentOrderIntoAllProfiles(profiles, [33])).toEqual([
      33, 22, 33,
    ]);
  });
});

describe("mergeAgentProfilesByDisplayOrder", () => {
  it("merges project and global profiles ordered by displayOrder", () => {
    const merged = mergeAgentProfilesByDisplayOrder(
      [makeProfile({ id: 1, scope: "project", displayOrder: 2 })],
      [makeProfile({ id: 2, scope: "global", displayOrder: 1 })],
    );
    expect(merged.map((p) => p.id)).toEqual([2, 1]);
  });
});

describe("applyAgentDisplayOrder and placeSavedAgentProfile", () => {
  it("updates displayOrder for ranked ids and leaves unranked profiles untouched", () => {
    const profiles = [
      makeProfile({ id: 1, displayOrder: 0 }),
      makeProfile({ id: 2, displayOrder: 5 }),
    ];
    expect(applyAgentDisplayOrder(profiles, [1])).toEqual([
      expect.objectContaining({ id: 1, displayOrder: 0 }),
      expect.objectContaining({ id: 2, displayOrder: 5 }),
    ]);
  });

  it("preserves existing displayOrder on update and appends new profiles at end", () => {
    const current = [makeProfile({ id: 1, displayOrder: 3 })];
    expect(
      placeSavedAgentProfile(
        current,
        makeProfile({ id: 1, name: "Renamed", displayOrder: 0 }),
      ),
    ).toEqual([
      expect.objectContaining({ id: 1, name: "Renamed", displayOrder: 3 }),
    ]);

    expect(
      placeSavedAgentProfile(current, makeProfile({ id: 2, displayOrder: 0 })),
    ).toHaveLength(2);
  });
});
