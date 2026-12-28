import { describe, expect, it } from "vitest";

import {
  hasLabelWorkflowLink,
  rankSkillsByLabels,
  rankWorkflowsByLabels,
  resolveInitialLaunchMode,
  resolveInitialSkillId,
  resolveInitialWorkflowId,
  resolveWorkflowDefaultTeamId,
  resolveWorkflowTransitionLaunch,
} from "./smart-launch-model";

describe("smart-launch-model", () => {
  describe("rankWorkflowsByLabels", () => {
    const workflows = [
      { id: 1, name: "Standard" },
      { id: 2, name: "Bugfix" },
      { id: 3, name: "Single" },
      { id: 4, name: "Hotfix" },
    ];

    it("extracts workflowIds in label order, deduplicates, filters unknown IDs, and keeps unmatched original order", () => {
      const result = rankWorkflowsByLabels(workflows, [
        { workflowIds: [999, 3, 2] },
        { workflowIds: [2, 4] },
      ]);

      expect(result.recommendedIds).toEqual([3, 2, 4]);
      expect(result.ordered.map((item) => item.id)).toEqual([3, 2, 4, 1]);
    });

    it("returns empty recommendedIds and original order when labels have no matching workflowIds", () => {
      const result = rankWorkflowsByLabels(workflows, [
        { workflowIds: [888] },
        {},
      ]);

      expect(result.recommendedIds).toEqual([]);
      expect(result.ordered.map((item) => item.id)).toEqual([1, 2, 3, 4]);
    });
  });

  describe("rankSkillsByLabels", () => {
    const skills = [
      { id: 10, name: "tdd" },
      { id: 20, name: "code-review" },
      { id: 30, name: "debug" },
    ];

    it("extracts skillIds in label order, deduplicates, filters unknown IDs, and keeps rest order", () => {
      const result = rankSkillsByLabels(skills, [
        { skillIds: [30, 999] },
        { skillIds: [30, 10] },
      ]);

      expect(result.recommendedIds).toEqual([30, 10]);
      expect(result.ordered.map((item) => item.id)).toEqual([30, 10, 20]);
    });

    it("returns empty recommendedIds when no skillIds match", () => {
      const result = rankSkillsByLabels(skills, [{}]);

      expect(result.recommendedIds).toEqual([]);
      expect(result.ordered.map((item) => item.id)).toEqual([10, 20, 30]);
    });

    it("keeps label matches first without changing recommendedIds, orders remaining by usage then team up to 5, and skips deleted skills", () => {
      const catalog = [
        { id: 1, name: "alpha" },
        { id: 2, name: "beta" },
        { id: 3, name: "gamma" },
        { id: 4, name: "delta" },
        { id: 5, name: "epsilon" },
        { id: 6, name: "zeta" },
        { id: 7, name: "eta" },
      ];
      const result = rankSkillsByLabels(catalog, [{ skillIds: [2] }], {
        recentUsage: [
          {
            skillKey: "deleted-skill",
            skillName: "deleted-skill",
            usageCount: 99,
            lastUsedAt: 999,
          },
          {
            skillKey: "beta",
            skillName: "beta",
            usageCount: 10,
            lastUsedAt: 500,
          },
          {
            skillKey: "zeta",
            skillName: "zeta",
            usageCount: 5,
            lastUsedAt: 400,
          },
        ],
        teamRoleSkills: [
          {
            skillKey: "epsilon",
            skillName: "epsilon",
            memberCount: 3,
            requiredMemberCount: 1,
          },
          {
            skillKey: "delta",
            skillName: "delta",
            memberCount: 3,
            requiredMemberCount: 2,
          },
          {
            skillKey: "eta",
            skillName: "eta",
            memberCount: 1,
            requiredMemberCount: 0,
          },
          {
            skillKey: "gamma",
            skillName: "gamma",
            memberCount: 1,
            requiredMemberCount: 0,
          },
        ],
      });

      // label: beta (id=2); prioritized pool (5 total, beta excluded from duplicate): zeta, delta, epsilon, eta ("eta" < "gamma"); tail keeps original order: alpha, gamma
      expect(result.recommendedIds).toEqual([2]);
      expect(result.ordered.map((item) => item.name)).toEqual([
        "beta",
        "zeta",
        "delta",
        "epsilon",
        "eta",
        "alpha",
        "gamma",
      ]);
    });

    it("keeps label-only order when usageRanking is null or omitted", () => {
      const withNull = rankSkillsByLabels(skills, [{ skillIds: [30] }], null);
      const omitted = rankSkillsByLabels(skills, [{ skillIds: [30] }]);

      expect(withNull).toEqual(omitted);
      expect(withNull.ordered.map((item) => item.id)).toEqual([30, 10, 20]);
    });
  });

  describe("resolveInitialWorkflowId", () => {
    const workflows = [
      { id: 1, isDefault: false },
      { id: 2, isDefault: true },
      { id: 3, isDefault: false },
      { id: 4, isDefault: false },
    ];

    it("follows priority: label match > projectDefaultWorkflowId > global isDefault > first item", () => {
      expect(
        resolveInitialWorkflowId({
          recommendedIds: [4],
          projectDefaultWorkflowId: 3,
          workflows,
        }),
      ).toBe(4);

      expect(
        resolveInitialWorkflowId({
          recommendedIds: [999],
          projectDefaultWorkflowId: 3,
          workflows,
        }),
      ).toBe(3);

      expect(
        resolveInitialWorkflowId({
          recommendedIds: [],
          workflows,
        }),
      ).toBe(2);

      expect(
        resolveInitialWorkflowId({
          recommendedIds: [],
          projectDefaultWorkflowId: null,
          workflows,
        }),
      ).toBe(2);

      expect(
        resolveInitialWorkflowId({
          recommendedIds: [],
          projectDefaultWorkflowId: 999,
          workflows: [
            { id: 10, isDefault: false },
            { id: 20, isDefault: false },
          ],
        }),
      ).toBe(10);

      expect(
        resolveInitialWorkflowId({
          recommendedIds: [],
          projectDefaultWorkflowId: 3,
          workflows: [],
        }),
      ).toBeNull();
    });
  });

  describe("resolveInitialSkillId", () => {
    it("returns first recommended skill id or null when unmatched", () => {
      expect(resolveInitialSkillId([30, 10])).toBe(30);
      expect(resolveInitialSkillId([])).toBeNull();
    });
  });

  describe("resolveWorkflowDefaultTeamId", () => {
    const teams = [
      { id: 1, isDefault: false },
      { id: 2, isDefault: true },
      { id: 3, isDefault: false },
    ];

    it("prefers workflow defaultTeamId, then currentTeamId, then global default, then first team", () => {
      expect(
        resolveWorkflowDefaultTeamId({
          workflow: { defaultTeamId: 3 },
          teams,
          currentTeamId: 1,
        }),
      ).toBe(3);

      expect(
        resolveWorkflowDefaultTeamId({
          workflow: { defaultTeamId: 999 },
          teams,
          currentTeamId: 1,
        }),
      ).toBe(1);

      expect(
        resolveWorkflowDefaultTeamId({
          workflow: { defaultTeamId: 999 },
          teams,
          currentTeamId: null,
        }),
      ).toBe(2);

      expect(
        resolveWorkflowDefaultTeamId({
          workflow: null,
          teams: [{ id: 5, isDefault: false }],
        }),
      ).toBe(5);
    });
  });

  describe("resolveWorkflowTransitionLaunch", () => {
    const profiles = [
      { id: 100, enabled: false },
      { id: 101, enabled: true },
      { id: 102, enabled: true },
      { id: 103, enabled: true },
    ];
    const skills = [{ id: 1 }, { id: 2 }, { id: 3 }];
    const team = {
      name: "Core Team",
      members: [
        {
          id: 11,
          agentProfileId: 102,
          defaultModel: "claude-sonnet",
          requiredSkillIds: [999, 2],
          availableSkillIds: [3, 1],
        },
        {
          id: 12,
          agentProfileId: 100, // disabled
          defaultModel: "disabled-model",
          requiredSkillIds: [],
          availableSkillIds: [3, 1],
        },
      ],
    };
    const workflow = {
      name: "Standard Delivery",
      nodes: [
        {
          id: "step-disabled",
          name: "Disabled Plan",
          nodeType: "interactive" as const,
          enabled: false,
          teamMemberId: 11,
          modelOverride: null,
          instruction: "skip",
        },
        {
          id: "step-script",
          name: "Lint Script",
          nodeType: "script" as const,
          enabled: true,
          teamMemberId: null,
          modelOverride: null,
          instruction: "",
        },
        {
          id: "step-impl",
          name: "Implement",
          nodeType: "agent" as const,
          enabled: true,
          teamMemberId: 11,
          modelOverride: null,
          instruction: "Implement feature with tests",
        },
      ],
    };

    it("prioritizes valid node override over team member and fallback profile", () => {
      const resolved = resolveWorkflowTransitionLaunch({
        workflow,
        team,
        overrides: {
          "step-impl": { agentProfileId: 103, model: "gpt-5.5" },
        },
        profiles,
        skills,
      });

      expect(resolved).toEqual({
        agentProfileId: 103,
        model: "gpt-5.5",
        skillIds: [2],
        nodeName: "Implement",
        nodeInstruction: "Implement feature with tests",
        workflowName: "Standard Delivery",
        teamName: "Core Team",
      });
    });

    it("falls back to team member when override is absent or references disabled profile, and uses node modelOverride > member defaultModel", () => {
      const resolved = resolveWorkflowTransitionLaunch({
        workflow: {
          ...workflow,
          nodes: [
            {
              ...workflow.nodes[2],
              modelOverride: "node-pinned-model",
            },
          ],
        },
        team,
        overrides: {
          "step-impl": { agentProfileId: 100, model: "bad-override" },
        },
        profiles,
        skills,
      });

      expect(resolved).toEqual({
        agentProfileId: 102,
        model: "node-pinned-model",
        skillIds: [2],
        nodeName: "Implement",
        nodeInstruction: "Implement feature with tests",
        workflowName: "Standard Delivery",
        teamName: "Core Team",
      });
    });

    it("falls back to availableSkillIds first valid skill when requiredSkillIds has no valid entries, and falls back to first enabled profile when member profile is disabled", () => {
      const resolved = resolveWorkflowTransitionLaunch({
        workflow: {
          name: "Fallback Flow",
          nodes: [
            {
              id: "step-impl",
              name: "Implement",
              nodeType: "interactive",
              enabled: true,
              teamMemberId: 12,
              modelOverride: null,
              instruction: "",
            },
          ],
        },
        team,
        overrides: {},
        profiles,
        skills,
      });

      expect(resolved).toEqual({
        agentProfileId: 101,
        model: null,
        skillIds: [3],
        nodeName: "Implement",
        nodeInstruction: null,
        workflowName: "Fallback Flow",
        teamName: "Core Team",
      });
    });

    it("returns null when no enabled agent profile exists", () => {
      const resolved = resolveWorkflowTransitionLaunch({
        workflow,
        team,
        overrides: {},
        profiles: [{ id: 100, enabled: false }],
        skills,
      });

      expect(resolved).toBeNull();
    });

    it("supports omitted skills and null workflow/team", () => {
      const withOmittedSkills = resolveWorkflowTransitionLaunch({
        workflow,
        team,
        overrides: {},
        profiles,
      });
      expect(withOmittedSkills?.skillIds).toEqual([999, 2]);

      const withNullWorkflowAndTeam = resolveWorkflowTransitionLaunch({
        workflow: null,
        team: null,
        overrides: {},
        profiles,
      });
      expect(withNullWorkflowAndTeam).toEqual({
        agentProfileId: 101,
        model: null,
        skillIds: [],
        nodeName: null,
        nodeInstruction: null,
        workflowName: "",
        teamName: null,
      });
    });
  });

  describe("hasLabelWorkflowLink", () => {
    it("returns false for empty labels, missing workflowIds, or empty workflowIds arrays", () => {
      expect(hasLabelWorkflowLink([])).toBe(false);
      expect(hasLabelWorkflowLink([{}])).toBe(false);
      expect(hasLabelWorkflowLink([{ workflowIds: [] }])).toBe(false);
    });

    it("returns true when at least one label contains a non-empty workflowIds array", () => {
      expect(
        hasLabelWorkflowLink([{ workflowIds: [] }, { workflowIds: [20] }]),
      ).toBe(true);
    });
  });

  describe("resolveInitialLaunchMode", () => {
    it("forces direct when isReopen is true even if workflows match and link exists", () => {
      expect(
        resolveInitialLaunchMode({
          isReopen: true,
          recommendedWorkflowIds: [20],
          hasWorkflowLoadError: false,
          hasAnyLabelWorkflowLink: true,
        }),
      ).toBe("direct");
    });

    it("returns workflow when recommendedWorkflowIds is non-empty and not reopening", () => {
      expect(
        resolveInitialLaunchMode({
          isReopen: false,
          recommendedWorkflowIds: [20],
          hasWorkflowLoadError: false,
          hasAnyLabelWorkflowLink: true,
        }),
      ).toBe("workflow");
    });

    it("keeps workflow only when both hasWorkflowLoadError and hasAnyLabelWorkflowLink are true", () => {
      expect(
        resolveInitialLaunchMode({
          isReopen: false,
          recommendedWorkflowIds: [],
          hasWorkflowLoadError: true,
          hasAnyLabelWorkflowLink: true,
        }),
      ).toBe("workflow");

      // 隔离 && 右支：加载失败但无工作流标签时回落到 direct
      expect(
        resolveInitialLaunchMode({
          isReopen: false,
          recommendedWorkflowIds: [],
          hasWorkflowLoadError: true,
          hasAnyLabelWorkflowLink: false,
        }),
      ).toBe("direct");

      // 隔离 && 左支：存在工作流标签链接但无加载错误（标签 ID 均已失效）时回落到 direct
      expect(
        resolveInitialLaunchMode({
          isReopen: false,
          recommendedWorkflowIds: [],
          hasWorkflowLoadError: false,
          hasAnyLabelWorkflowLink: true,
        }),
      ).toBe("direct");

      expect(
        resolveInitialLaunchMode({
          isReopen: false,
          recommendedWorkflowIds: [],
          hasWorkflowLoadError: false,
          hasAnyLabelWorkflowLink: false,
        }),
      ).toBe("direct");
    });
  });
});
