import { beforeEach, describe, expect, it } from "vitest";

import type { LaunchAgentProfile } from "./standalone-session-commands";
import {
  buildStartStandaloneAgentSessionInput,
  getStandaloneCreatePreferences,
  resetStandaloneCreatePreferencesForTests,
  resolveStandaloneDraftInitialContext,
  resolveStandaloneInitialWorkspaceMode,
  resolveStandaloneTargetBranch,
  saveStandaloneCreatePreferences,
} from "./standalone-session-preferences";

const PROFILES: LaunchAgentProfile[] = [
  {
    id: 101,
    name: "Codex",
    agentType: "codex",
    scope: "global",
    projectId: null,
    displayMode: "json",
    enabled: true,
    displayOrder: 0,
  },
  {
    id: 102,
    name: "OpenCode",
    agentType: "opencode",
    scope: "project",
    projectId: 1,
    displayMode: "tui",
    enabled: true,
    displayOrder: 1,
  },
];

describe("standalone-session-preferences", () => {
  beforeEach(() => {
    resetStandaloneCreatePreferencesForTests();
  });

  it("resolveStandaloneInitialWorkspaceMode enforces worktree on mainline branches and respects memory otherwise", () => {
    expect(
      resolveStandaloneInitialWorkspaceMode("main", "current_branch"),
    ).toBe("worktree");
    expect(
      resolveStandaloneInitialWorkspaceMode(" master ", "current_branch"),
    ).toBe("worktree");
    expect(resolveStandaloneInitialWorkspaceMode("feature/x", "worktree")).toBe(
      "worktree",
    );
    expect(
      resolveStandaloneInitialWorkspaceMode("feature/x", "current_branch"),
    ).toBe("current_branch");
    expect(resolveStandaloneInitialWorkspaceMode("feature/x")).toBe(
      "current_branch",
    );
  });

  it("resolveStandaloneTargetBranch follows selected -> currentBranch -> first localBranch -> empty", () => {
    expect(
      resolveStandaloneTargetBranch(
        { currentBranch: "main", localBranches: ["main", "develop"] },
        "develop",
      ),
    ).toBe("develop");
    expect(
      resolveStandaloneTargetBranch({
        currentBranch: "  feature/a  ",
        localBranches: ["main", "feature/a"],
      }),
    ).toBe("feature/a");
    expect(
      resolveStandaloneTargetBranch({
        currentBranch: "   ",
        localBranches: ["develop", "main"],
      }),
    ).toBe("develop");
    expect(
      resolveStandaloneTargetBranch({
        currentBranch: "",
        localBranches: [],
      }),
    ).toBe("");
  });

  it("resolveStandaloneDraftInitialContext combines global launch preference and project fallback", () => {
    expect(
      resolveStandaloneDraftInitialContext({
        profiles: PROFILES,
        branches: { currentBranch: "feature/x", localBranches: ["feature/x"] },
        rememberedAgentProfileId: 102,
        projectPreference: {
          agentProfileId: 101,
          workspaceMode: "worktree",
        },
      }),
    ).toEqual({
      initialProfileId: 102,
      workspaceMode: "worktree",
      targetBranch: "feature/x",
    });

    expect(
      resolveStandaloneDraftInitialContext({
        profiles: PROFILES,
        branches: { currentBranch: "main", localBranches: ["main"] },
        rememberedAgentProfileId: 999,
      }),
    ).toEqual({
      initialProfileId: 101,
      workspaceMode: "worktree",
      targetBranch: "main",
    });
  });

  it("buildStartStandaloneAgentSessionInput handles worktree, setup command, and model gating cleanly", () => {
    expect(
      buildStartStandaloneAgentSessionInput({
        projectId: 7,
        agentProfileId: 102,
        workspaceMode: "worktree",
        targetBranch: "main",
        worktreeSetupCommand: "  pnpm install  ",
        modelId: "  paid-model  ",
        shouldIncludeModel: true,
      }),
    ).toEqual({
      projectId: 7,
      agentProfileId: 102,
      workspaceMode: "worktree",
      targetBranch: "main",
      worktreeSetupCommand: "pnpm install",
      model: "paid-model",
    });

    expect(
      buildStartStandaloneAgentSessionInput({
        projectId: 7,
        agentProfileId: 101,
        workspaceMode: "worktree",
        targetBranch: "",
        worktreeSetupCommand: "   ",
        modelId: "   ",
        shouldIncludeModel: true,
      }),
    ).toEqual({
      projectId: 7,
      agentProfileId: 101,
      workspaceMode: "worktree",
    });

    expect(
      buildStartStandaloneAgentSessionInput({
        projectId: 7,
        agentProfileId: 101,
        workspaceMode: "current_branch",
        targetBranch: "main",
        worktreeSetupCommand: "pnpm install",
        modelId: "gpt-5.3-codex",
        shouldIncludeModel: false,
      }),
    ).toEqual({
      projectId: 7,
      agentProfileId: 101,
      workspaceMode: "current_branch",
    });

    expect(
      buildStartStandaloneAgentSessionInput({
        projectId: 7,
        agentProfileId: 101,
        workspaceMode: "current_branch",
        targetBranch: "",
        modelId: null,
        shouldIncludeModel: true,
      }),
    ).toEqual({
      projectId: 7,
      agentProfileId: 101,
      workspaceMode: "current_branch",
    });

    // requestId 可选参数隔离测试：省略 / null / 纯空白时不携带，非空时裁剪后透传
    const withNullReq = buildStartStandaloneAgentSessionInput({
      projectId: 7,
      agentProfileId: 101,
      workspaceMode: "current_branch",
      targetBranch: "",
      modelId: null,
      shouldIncludeModel: false,
      requestId: null,
    });
    expect("requestId" in withNullReq).toBe(false);

    const withBlankReq = buildStartStandaloneAgentSessionInput({
      projectId: 7,
      agentProfileId: 101,
      workspaceMode: "current_branch",
      targetBranch: "",
      modelId: null,
      shouldIncludeModel: false,
      requestId: "   ",
    });
    expect("requestId" in withBlankReq).toBe(false);

    expect(
      buildStartStandaloneAgentSessionInput({
        projectId: 7,
        agentProfileId: 101,
        workspaceMode: "current_branch",
        targetBranch: "",
        modelId: null,
        shouldIncludeModel: false,
        requestId: "  req-123  ",
      }),
    ).toEqual({
      projectId: 7,
      agentProfileId: 101,
      workspaceMode: "current_branch",
      requestId: "req-123",
    });

    // initialAttachments 可选参数隔离测试：省略 / null / 空数组时不携带，非空时透传
    const withNullAtt = buildStartStandaloneAgentSessionInput({
      projectId: 7,
      agentProfileId: 102,
      workspaceMode: "current_branch",
      targetBranch: "",
      modelId: null,
      shouldIncludeModel: false,
      initialAttachments: null,
    });
    expect("initialAttachments" in withNullAtt).toBe(false);

    const withEmptyAtt = buildStartStandaloneAgentSessionInput({
      projectId: 7,
      agentProfileId: 102,
      workspaceMode: "current_branch",
      targetBranch: "",
      modelId: null,
      shouldIncludeModel: false,
      initialAttachments: [],
    });
    expect("initialAttachments" in withEmptyAtt).toBe(false);

    expect(
      buildStartStandaloneAgentSessionInput({
        projectId: 7,
        agentProfileId: 102,
        workspaceMode: "current_branch",
        targetBranch: "",
        modelId: null,
        shouldIncludeModel: false,
        initialAttachments: [
          { sourcePath: "/tmp/spec.png", displayName: "spec.png" },
        ],
      }),
    ).toEqual({
      projectId: 7,
      agentProfileId: 102,
      workspaceMode: "current_branch",
      initialAttachments: [
        { sourcePath: "/tmp/spec.png", displayName: "spec.png" },
      ],
    });
  });

  it("saves, reads, and resets project preferences in memory", () => {
    expect(getStandaloneCreatePreferences(42)).toBeUndefined();
    saveStandaloneCreatePreferences(42, {
      agentProfileId: 102,
      workspaceMode: "worktree",
    });
    expect(getStandaloneCreatePreferences(42)).toEqual({
      agentProfileId: 102,
      workspaceMode: "worktree",
    });
    resetStandaloneCreatePreferencesForTests();
    expect(getStandaloneCreatePreferences(42)).toBeUndefined();
  });

  it("caps preferencesByProject at 64 entries and refreshes LRU order on read", () => {
    for (let projectId = 1; projectId <= 64; projectId += 1) {
      saveStandaloneCreatePreferences(projectId, {
        agentProfileId: 100 + projectId,
        workspaceMode: "worktree",
      });
    }

    // 读取 project 1 应刷新其 LRU 顺序到末尾。
    expect(getStandaloneCreatePreferences(1)).toEqual({
      agentProfileId: 101,
      workspaceMode: "worktree",
    });

    // 写入第 65 个项目应淘汰最旧未读的 project 2。
    saveStandaloneCreatePreferences(65, {
      agentProfileId: 165,
      workspaceMode: "current_branch",
    });

    expect(getStandaloneCreatePreferences(1)).toEqual({
      agentProfileId: 101,
      workspaceMode: "worktree",
    });
    expect(getStandaloneCreatePreferences(2)).toBeUndefined();
    expect(getStandaloneCreatePreferences(65)).toEqual({
      agentProfileId: 165,
      workspaceMode: "current_branch",
    });

    // 更新已有项目不应淘汰其它项目。
    saveStandaloneCreatePreferences(3, {
      agentProfileId: 999,
      workspaceMode: "current_branch",
    });
    expect(getStandaloneCreatePreferences(3)).toEqual({
      agentProfileId: 999,
      workspaceMode: "current_branch",
    });
    expect(getStandaloneCreatePreferences(4)).toEqual({
      agentProfileId: 104,
      workspaceMode: "worktree",
    });
  });
});
