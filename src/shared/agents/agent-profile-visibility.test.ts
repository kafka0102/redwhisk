import { describe, expect, it } from "vitest";

import type { AgentProfileRecord } from "../commands/agent-profile-commands";
import {
  filterVisibleAgentProfiles,
  isAgentProfileTypeVisible,
} from "./agent-profile-visibility";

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

describe("isAgentProfileTypeVisible", () => {
  it("keeps the five user-selectable agent types visible", () => {
    expect(
      (["codex", "claude", "opencode", "grok", "antigravity"] as const).map(
        isAgentProfileTypeVisible,
      ),
    ).toEqual([true, true, true, true, true]);
  });

  it("hides deepseek", () => {
    expect(isAgentProfileTypeVisible("deepseek")).toBe(false);
  });
});

describe("filterVisibleAgentProfiles", () => {
  it("filters out hidden deepseek profiles", () => {
    const result = filterVisibleAgentProfiles([
      makeProfile({ id: 1, agentType: "codex" }),
      makeProfile({ id: 2, agentType: "deepseek" }),
      makeProfile({ id: 3, agentType: "antigravity" }),
    ]);
    expect(result.map((p) => p.id)).toEqual([1, 3]);
  });
});
