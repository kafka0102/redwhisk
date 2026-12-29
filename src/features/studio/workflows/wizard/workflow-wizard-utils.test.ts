import { describe, expect, it } from "vitest";

import type { AgentSkillRecord } from "../../../../shared/agent-skills/agent-skill-commands";
import type { SavedAgentSkillRecord } from "../../../../shared/agent-skills/managed-skill-commands";
import type { AgentProfileRecord } from "../../../../shared/commands/agent-profile-commands";
import type { AgentProfileProbeStatus } from "../../../../shared/commands/studio-agent-commands";
import type {
  WorkflowTemplateSkillMeta,
  WorkflowTemplateSuiteNode,
  WorkflowTemplateSuiteWorkflow,
} from "../../../../shared/commands/workflow-commands";
import {
  buildCreateWorkflowFromWizardInput,
  buildLocalCandidatesForSkill,
  evaluateWizardAgentStep,
  evaluateWizardSkillRequirements,
  getWizardEnabledNodes,
  pickRecommendedProfileForNode,
  resolveEffectiveRejectTarget,
  skillCoversAgentType,
  suggestUniqueTeamName,
} from "./workflow-wizard-utils";

function makeNode(
  overrides: Partial<WorkflowTemplateSuiteNode> = {},
): WorkflowTemplateSuiteNode {
  return {
    id: "plan",
    name: "规划",
    nodeType: "agent",
    optional: false,
    rejectToNodeId: null,
    maxReworks: 1,
    reportMode: "card",
    instruction: "默认提示词",
    command: "",
    timeoutSec: 300,
    recommendedAgentType: "codex",
    requiredSkillName: null,
    ...overrides,
  };
}

function makeWorkflow(
  nodes: WorkflowTemplateSuiteNode[],
): WorkflowTemplateSuiteWorkflow {
  return {
    key: "standard",
    name: "默认标准",
    defaultWorkflowName: "Matt 标准工作流",
    description: "标准研发流",
    nodes,
  };
}

function makeProfile(
  overrides: Partial<AgentProfileRecord> = {},
): AgentProfileRecord {
  return {
    id: 1,
    name: "Codex 默认",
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
    displayOrder: 0,
    ...overrides,
  };
}

function makeSavedSkill(
  overrides: Partial<SavedAgentSkillRecord> = {},
): SavedAgentSkillRecord {
  return {
    id: 10,
    name: "tdd",
    scope: "global",
    projectId: null,
    skillPaths: [],
    sourceKind: "managed",
    sourceOrigin: "git",
    sourceUrl: "https://example.com/tdd.git",
    managedPath: "/managed/tdd",
    contentSha256: "abc",
    summary: "TDD skill",
    ...overrides,
  };
}

function makeLocalRecord(
  overrides: Partial<AgentSkillRecord> = {},
): AgentSkillRecord {
  return {
    name: "tdd",
    path: "/Users/me/.codex/skills/tdd",
    agentType: "codex",
    scope: "global",
    projectId: null,
    sourceRoot: "/Users/me/.codex/skills",
    description: "TDD",
    userInvocable: true,
    disableModelInvocation: false,
    overridesGlobal: false,
    ...overrides,
  };
}

describe("workflow-wizard-utils", () => {
  it("keeps required nodes and trims only optional nodes explicitly set to false", () => {
    const workflow = makeWorkflow([
      makeNode({ id: "req", optional: false }),
      makeNode({ id: "opt-keep", optional: true }),
      makeNode({ id: "opt-drop", optional: true }),
    ]);

    const result = getWizardEnabledNodes(workflow, {
      req: false,
      "opt-drop": false,
    });

    expect(result.map((node) => node.id)).toEqual(["req", "opt-keep"]);
  });

  it("walks upstream reject chains past trimmed optional nodes and returns null on missing or cyclic targets", () => {
    const n1 = makeNode({ id: "n1", rejectToNodeId: null });
    const n2 = makeNode({ id: "n2", optional: true, rejectToNodeId: "n1" });
    const n3 = makeNode({ id: "n3", optional: true, rejectToNodeId: "n2" });
    const n4 = makeNode({ id: "n4", rejectToNodeId: "n3" });
    const orphan = makeNode({ id: "orphan", rejectToNodeId: "missing-id" });
    const cycleA = makeNode({ id: "cycle-a", rejectToNodeId: "cycle-b" });
    const cycleB = makeNode({ id: "cycle-b", rejectToNodeId: "cycle-a" });
    const self = makeNode({ id: "self", rejectToNodeId: "self" });
    const workflow = makeWorkflow([
      n1,
      n2,
      n3,
      n4,
      orphan,
      cycleA,
      cycleB,
      self,
    ]);

    expect(resolveEffectiveRejectTarget(workflow, n4, [n1, n4])).toBe("n1");
    expect(resolveEffectiveRejectTarget(workflow, n4, [n4])).toBeNull();
    expect(resolveEffectiveRejectTarget(workflow, orphan, [orphan])).toBeNull();
    expect(
      resolveEffectiveRejectTarget(workflow, cycleA, [cycleA, cycleB]),
    ).toBe("cycle-b");
    expect(resolveEffectiveRejectTarget(workflow, cycleA, [cycleA])).toBeNull();
    expect(resolveEffectiveRejectTarget(workflow, self, [self])).toBeNull();
  });

  it("picks recommended enabled profile across all four priority tiers and rejects disabled ones", () => {
    const disabledCodex = makeProfile({
      id: 1,
      agentType: "codex",
      enabled: false,
    });
    const unavailableCodex = makeProfile({
      id: 2,
      agentType: "codex",
      enabled: true,
    });
    const availableCodex = makeProfile({
      id: 3,
      agentType: "codex",
      enabled: true,
    });
    const unavailableClaude = makeProfile({
      id: 4,
      agentType: "claude",
      enabled: true,
    });
    const availableClaude = makeProfile({
      id: 5,
      agentType: "claude",
      enabled: true,
    });
    const probes = new Map<number, AgentProfileProbeStatus>([
      [1, { profileId: 1, available: true, version: "1", errorMessage: null }],
      [
        2,
        {
          profileId: 2,
          available: false,
          version: null,
          errorMessage: "missing",
        },
      ],
      [3, { profileId: 3, available: true, version: "2", errorMessage: null }],
      [
        4,
        {
          profileId: 4,
          available: false,
          version: null,
          errorMessage: "missing",
        },
      ],
      [5, { profileId: 5, available: true, version: "3", errorMessage: null }],
    ]);

    expect(
      pickRecommendedProfileForNode(
        [disabledCodex, unavailableCodex, availableCodex, availableClaude],
        probes,
        "codex",
      )?.id,
    ).toBe(3);
    expect(
      pickRecommendedProfileForNode(
        [disabledCodex, unavailableCodex, availableClaude],
        probes,
        "codex",
      )?.id,
    ).toBe(2);
    expect(
      pickRecommendedProfileForNode(
        [unavailableClaude, availableClaude],
        probes,
        "codex",
      )?.id,
    ).toBe(5);
    expect(
      pickRecommendedProfileForNode([unavailableClaude], probes, "codex")?.id,
    ).toBe(4);
    expect(
      pickRecommendedProfileForNode([availableClaude], new Map(), null)?.id,
    ).toBe(5);
    expect(
      pickRecommendedProfileForNode([disabledCodex], probes, "codex"),
    ).toBeNull();
    expect(
      pickRecommendedProfileForNode(
        [makeProfile({ id: 9, agentType: "claude", enabled: true })],
        new Map(),
        "claude_code",
      )?.id,
    ).toBe(9);
  });

  it("evaluates agent step requiring enabled profile existence and valid assignments for non-script nodes", () => {
    const aiNode = makeNode({ id: "ai", nodeType: "agent" });
    const scriptNode = makeNode({ id: "sh", nodeType: "script" });
    const enabled = makeProfile({ id: 1, enabled: true });
    const disabled = makeProfile({ id: 2, enabled: false });

    expect(evaluateWizardAgentStep([scriptNode], {}, [])).toEqual({
      ok: false,
      hasAnyProfile: false,
      unassignedNodes: [],
    });

    expect(
      evaluateWizardAgentStep([aiNode, scriptNode], { ai: 2 }, [
        enabled,
        disabled,
      ]),
    ).toEqual({
      ok: false,
      hasAnyProfile: true,
      unassignedNodes: [aiNode],
    });

    expect(
      evaluateWizardAgentStep([aiNode, scriptNode], {}, [enabled, disabled]),
    ).toEqual({
      ok: false,
      hasAnyProfile: true,
      unassignedNodes: [aiNode],
    });

    expect(
      evaluateWizardAgentStep([aiNode, scriptNode], { ai: 1 }, [
        enabled,
        disabled,
      ]),
    ).toEqual({
      ok: true,
      hasAnyProfile: true,
      unassignedNodes: [],
    });
  });

  it("evaluates dual-track managed/local skill coverage with claude_code normalization", () => {
    const managed = makeSavedSkill({ sourceKind: "managed", skillPaths: [] });
    const localClaude = makeSavedSkill({
      sourceKind: "local",
      skillPaths: [{ agentType: "claude_code", path: "/u/.claude/skills/tdd" }],
    });

    expect(skillCoversAgentType(managed, "grok")).toBe(true);
    expect(skillCoversAgentType(localClaude, "claude")).toBe(true);
    expect(skillCoversAgentType(localClaude, "claude_code")).toBe(true);
    expect(skillCoversAgentType(localClaude, "codex")).toBe(false);
  });

  it("aggregates retained node skill requirements case-insensitively and separates ready/missing/incompatible", () => {
    const profiles = [
      makeProfile({ id: 1, agentType: "codex" }),
      makeProfile({ id: 2, agentType: "claude" }),
    ];
    const suiteSkills: WorkflowTemplateSkillMeta[] = [
      { name: "tdd", summary: "TDD 规范", gitUrl: "https://git/tdd" },
      { name: "review", summary: "审查规范", gitUrl: "https://git/review" },
    ];
    const savedSkills: SavedAgentSkillRecord[] = [
      makeSavedSkill({
        id: 11,
        name: "TDD",
        sourceKind: "local",
        skillPaths: [{ agentType: "codex", path: "/u/.codex/skills/tdd" }],
      }),
      makeSavedSkill({
        id: 12,
        name: "grill",
        sourceKind: "managed",
        skillPaths: [],
      }),
    ];
    const nodes = [
      makeNode({ id: "n1", name: "实现", requiredSkillName: "tdd" }),
      makeNode({ id: "n2", name: "复核", requiredSkillName: "TDD" }),
      makeNode({ id: "n2b", name: "终审", requiredSkillName: "tdd" }),
      makeNode({
        id: "n3",
        name: "评审",
        optional: true,
        requiredSkillName: "review",
      }),
      makeNode({ id: "n4", name: "访谈", requiredSkillName: "grill" }),
      makeNode({ id: "n5", name: "空技能", requiredSkillName: "   " }),
      makeNode({ id: "n6", name: "无元信息", requiredSkillName: "mystery" }),
    ];

    const evaluation = evaluateWizardSkillRequirements(
      nodes,
      { n1: 1, n2: 2, n2b: 2, n3: 1, n4: 2, n6: 1 },
      profiles,
      suiteSkills,
      savedSkills,
    );

    expect(evaluation.readyCount).toBe(1);
    expect(evaluation.missingCount).toBe(2);
    expect(evaluation.incompatibleCount).toBe(1);
    expect(evaluation.allReady).toBe(false);
    expect(
      evaluation.items.map((item) => [item.skillName, item.status]),
    ).toEqual([
      ["tdd", "incompatible"],
      ["review", "missing"],
      ["grill", "ready"],
      ["mystery", "missing"],
    ]);
    expect(evaluation.items[0].summary).toBe("TDD 规范");
    expect(evaluation.items[0].missingAgentTypes).toEqual(["claude"]);
    expect(evaluation.items[0].affectedNodes.map((n) => n.nodeId)).toEqual([
      "n1",
      "n2",
      "n2b",
    ]);
    expect(evaluation.items[1].sourceKind).toBeNull();
    expect(evaluation.items[2].summary).toBe("");
    expect(evaluation.items[2].gitUrl).toBe("");
    expect(evaluation.items[3].summary).toBe("");
    expect(evaluation.items[3].gitUrl).toBe("");
  });

  it("handles unassigned nodes when evaluating local skills without false incompatible status", () => {
    const nodes = [makeNode({ id: "n1", requiredSkillName: "tdd" })];
    const saved = [
      makeSavedSkill({
        id: 1,
        name: "tdd",
        sourceKind: "local",
        skillPaths: [{ agentType: "codex", path: "/u/.codex/skills/tdd" }],
      }),
    ];

    const evaluation = evaluateWizardSkillRequirements(
      nodes,
      {},
      [],
      [],
      saved,
    );

    expect(evaluation.allReady).toBe(true);
    expect(evaluation.items[0].affectedNodes[0].agentType).toBeNull();
  });

  it("suggests unique team names case-insensitively with numeric suffixes", () => {
    expect(suggestUniqueTeamName("Matt 小队", [{ name: "其他小队" }])).toBe(
      "Matt 小队",
    );
    expect(
      suggestUniqueTeamName("  Matt Team ", [
        { name: "matt team" },
        { name: "MATT TEAM 2" },
      ]),
    ).toBe("Matt Team 3");
  });

  it("builds deduplicated local candidates for a skill name ignoring case", () => {
    const candidate = buildLocalCandidatesForSkill("TDD", [
      makeLocalRecord({ name: "other", agentType: "codex", path: "/other" }),
      makeLocalRecord({
        name: "tdd",
        agentType: "codex",
        path: "/u/.agents/skills/tdd",
      }),
      makeLocalRecord({
        name: "tdd",
        agentType: "codex",
        path: "/u/.codex/skills/tdd",
      }),
      makeLocalRecord({
        name: "tdd",
        agentType: "codex",
        path: "/u/.codex/skills/tdd",
      }),
      makeLocalRecord({
        name: "tdd",
        agentType: "claude_code",
        path: "/u/.claude/skills/tdd",
      }),
    ]);

    expect(candidate).not.toBeNull();
    expect(candidate?.name).toBe("tdd");
    expect(candidate?.supportedAgents).toEqual(["codex", "claude"]);
    expect(candidate?.paths).toHaveLength(3);
    expect(candidate?.preferredPaths).toEqual([
      { agentType: "codex", path: "/u/.codex/skills/tdd" },
      { agentType: "claude", path: "/u/.claude/skills/tdd" },
    ]);
    expect(buildLocalCandidatesForSkill("missing", [])).toBeNull();
  });

  it("builds wizard submit payload with only retained nodes, matched skill IDs, and changed overrides", () => {
    const payload = buildCreateWorkflowFromWizardInput({
      suiteKey: "matt",
      workflowTypeKey: "standard",
      workflowName: "  我的工作流  ",
      teamName: "  我的小队 ",
      enabledNodes: [
        makeNode({
          id: "ai-changed",
          nodeType: "agent",
          instruction: "默认",
          requiredSkillName: "tdd",
        }),
        makeNode({
          id: "ai-same",
          nodeType: "agent",
          instruction: "默认",
          requiredSkillName: "unknown",
        }),
        makeNode({
          id: "ai-noskill",
          nodeType: "interactive",
          instruction: "默认",
          requiredSkillName: null,
        }),
        makeNode({
          id: "sh-changed",
          nodeType: "script",
          command: "pnpm test",
        }),
        makeNode({
          id: "sh-same",
          nodeType: "script",
          command: "pnpm lint",
        }),
      ],
      assignments: {
        "ai-changed": 1,
        "ai-same": 2,
      },
      savedSkills: [makeSavedSkill({ id: 77, name: "TDD" })],
      instructionOverrides: {
        "ai-changed": "自定义提示词",
        "ai-same": "默认",
      },
      commandOverrides: {
        "sh-changed": "pnpm test:all",
        "sh-same": "pnpm lint",
      },
    });

    expect(payload).toEqual({
      suiteKey: "matt",
      workflowTypeKey: "standard",
      workflowName: "我的工作流",
      teamName: "我的小队",
      nodes: [
        {
          nodeId: "ai-changed",
          agentProfileId: 1,
          requiredSkillIds: [77],
          instruction: "自定义提示词",
        },
        {
          nodeId: "ai-same",
          agentProfileId: 2,
          requiredSkillIds: [],
        },
        {
          nodeId: "ai-noskill",
          agentProfileId: null,
          requiredSkillIds: [],
        },
        {
          nodeId: "sh-changed",
          command: "pnpm test:all",
        },
        {
          nodeId: "sh-same",
        },
      ],
    });
  });
});
