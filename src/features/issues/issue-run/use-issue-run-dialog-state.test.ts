import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentProfileRecord } from "../../../shared/commands/agent-profile-commands";
import type { AgentTeamRecord } from "../../../shared/commands/agent-team-commands";
import type { WorkflowDefinitionRecord } from "../../../shared/commands/workflow-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { loadIssueRunContext } from "./issue-run-context-loader";
import { submitIssueRunLaunch } from "./issue-run-submit";
import {
  useIssueRunDialogState,
  type IssueRunDialogAgentDeps,
  type IssueRunDialogIssue,
} from "./use-issue-run-dialog-state";

vi.mock("./issue-run-context-loader", () => ({
  loadIssueRunContext: vi.fn(),
}));

vi.mock("./issue-run-submit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./issue-run-submit")>();
  return {
    ...actual,
    submitIssueRunLaunch: vi.fn(),
  };
});

vi.mock("./use-remote-issue-url", () => ({
  useRemoteIssueUrl: () => null,
}));

vi.mock("./use-run-agent-model", () => ({
  useRunAgentModel: () => ({
    selectedModelId: null,
    shouldSubmitModel: false,
  }),
}));

vi.mock("./use-launch-profile-models-cache", () => ({
  useLaunchProfileModelsCache: () => ({
    modelsByProfileId: {},
    ensureProfileModels: vi.fn(),
  }),
}));

const loadIssueRunContextMock = vi.mocked(loadIssueRunContext);
const submitIssueRunLaunchMock = vi.mocked(submitIssueRunLaunch);

const TEST_ISSUE: IssueRunDialogIssue = {
  id: 42,
  number: 42,
  title: "实现测试驱动拆分",
  description: "详述内容",
  attachments: [],
  labels: [],
  status: "backlog",
  linkedSessionId: null,
  linkedSessionAgentProfileId: null,
};

const TEST_PROFILE: AgentProfileRecord = {
  id: 101,
  name: "Codex",
  agentType: "codex",
  scope: "project",
  projectId: 1,
  displayMode: "json",
  command: "codex",
  mode: "",
  dangerous: false,
  defaultSkill: "",
  promptTemplate: "",
  del: 0,
  enabled: true,
  displayOrder: 0,
};

const TEST_TEAM: AgentTeamRecord = {
  id: 1,
  name: "Default Team",
  description: "",
  isDefault: true,
  enableLeader: false,
  leaderMemberId: null,
  maxDispatchRounds: 1,
  members: [],
  createdAt: 1,
  updatedAt: 1,
};

const TEST_WORKFLOW: WorkflowDefinitionRecord = {
  id: 10,
  name: "Default Workflow",
  defaultTeamId: 1,
  templateKey: null,
  isDefault: true,
  nodes: [],
  boundProjectNames: [],
  createdAt: 1,
  updatedAt: 1,
};

const STUB_DEPS: IssueRunDialogAgentDeps = {
  filterProfiles: (profiles) => [...profiles],
  pickDefaultProfile: (profiles) => profiles[0] ?? null,
  listSessions: vi.fn().mockResolvedValue({ sessions: [] }),
  listProfileModels: vi.fn(),
  resumeSession: vi.fn(),
};

function wrapper({ children }: { children: ReactNode }) {
  return createElement(I18nProvider, { fixedLocale: "zh", children });
}

describe("useIssueRunDialogState", () => {
  beforeEach(() => {
    loadIssueRunContextMock.mockReset();
    submitIssueRunLaunchMock.mockReset();
    submitIssueRunLaunchMock.mockResolvedValue({
      issueId: 42,
      sessionId: 501,
    });
    loadIssueRunContextMock.mockResolvedValue({
      profiles: [TEST_PROFILE],
      savedSkills: [],
      skillUsageRanking: null,
      rememberedLaunch: null,
      initialLaunchMode: "direct",
      initialProfileId: TEST_PROFILE.id,
      initialSkillId: null,
      workflows: [TEST_WORKFLOW],
      teams: [TEST_TEAM],
      initialWorkflowId: TEST_WORKFLOW.id,
      initialTeamId: TEST_TEAM.id,
      workflowError: null,
      workspaceMode: "current_branch",
      targetBranch: "main",
      branchState: {
        currentBranch: "main",
        localBranches: ["main"],
        hasWorktreeInclude: false,
      },
    });
  });

  it("direct 模式在加载后向 submit 传入非空 directPromptSnapshot，workflow 模式传入空串", async () => {
    const onStarted = vi.fn();
    const { result } = renderHook(
      () =>
        useIssueRunDialogState({
          issue: TEST_ISSUE,
          projectId: 1,
          projectDefaultWorkflowId: null,
          worktreeSetupCommand: "",
          deps: STUB_DEPS,
          onStarted,
        }),
      { wrapper },
    );

    expect(result.current.isLoadingProfiles).toBe(true);

    await waitFor(() => {
      expect(result.current.isLoadingProfiles).toBe(false);
      expect(result.current.isStartDisabled).toBe(false);
    });

    await act(async () => {
      await result.current.handleStart();
    });

    expect(submitIssueRunLaunchMock).toHaveBeenCalledWith(
      expect.objectContaining({
        launchMode: "direct",
        directPromptSnapshot: "详述内容",
      }),
    );

    act(() => {
      result.current.setLaunchMode("workflow");
    });

    await act(async () => {
      await result.current.handleStart();
    });

    expect(submitIssueRunLaunchMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        launchMode: "workflow",
        directPromptSnapshot: "",
      }),
    );
  });

  it("将 loadIssueRunContext 返回的 skillUsageRanking 应用于 rankedSkills，并在 projectId 切换时隔离旧值", async () => {
    const skillAlpha = {
      id: 1,
      name: "alpha",
      scope: "project" as const,
      projectId: 1,
      skillPaths: [],
      sourceKind: "local" as const,
      sourceOrigin: "workspace",
      sourceUrl: null,
      managedPath: null,
      contentSha256: null,
      summary: "",
    };
    const skillBeta = { ...skillAlpha, id: 2, name: "beta" };
    loadIssueRunContextMock.mockResolvedValueOnce({
      profiles: [TEST_PROFILE],
      savedSkills: [skillAlpha, skillBeta],
      skillUsageRanking: {
        scene: "issue_launch",
        recentUsage: [
          {
            skillKey: "beta",
            skillName: "beta",
            usageCount: 4,
            lastUsedAt: 100,
          },
        ],
        teamRoleSkills: [],
      },
      rememberedLaunch: null,
      initialLaunchMode: "direct",
      initialProfileId: TEST_PROFILE.id,
      initialSkillId: null,
      workflows: [TEST_WORKFLOW],
      teams: [TEST_TEAM],
      initialWorkflowId: TEST_WORKFLOW.id,
      initialTeamId: TEST_TEAM.id,
      workflowError: null,
      workspaceMode: "current_branch",
      targetBranch: "main",
      branchState: {
        currentBranch: "main",
        localBranches: ["main"],
        hasWorktreeInclude: false,
      },
    });

    let resolveSecondProject!: (
      value: Awaited<ReturnType<typeof loadIssueRunContext>>,
    ) => void;
    loadIssueRunContextMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSecondProject = resolve;
        }),
    );

    const { result, rerender } = renderHook(
      ({ projectId }: { projectId: number }) =>
        useIssueRunDialogState({
          issue: TEST_ISSUE,
          projectId,
          projectDefaultWorkflowId: null,
          worktreeSetupCommand: "",
          deps: STUB_DEPS,
          onStarted: vi.fn(),
        }),
      { initialProps: { projectId: 1 }, wrapper },
    );

    await waitFor(() => {
      expect(result.current.isLoadingProfiles).toBe(false);
    });
    expect(result.current.rankedSkills.ordered.map((s) => s.name)).toEqual([
      "beta",
      "alpha",
    ]);

    rerender({ projectId: 2 });
    expect(result.current.rankedSkills.ordered.map((s) => s.name)).toEqual([
      "alpha",
      "beta",
    ]);

    await act(async () => {
      resolveSecondProject({
        profiles: [TEST_PROFILE],
        savedSkills: [skillAlpha, skillBeta],
        skillUsageRanking: null,
        rememberedLaunch: null,
        initialLaunchMode: "direct",
        initialProfileId: TEST_PROFILE.id,
        initialSkillId: null,
        workflows: [TEST_WORKFLOW],
        teams: [TEST_TEAM],
        initialWorkflowId: TEST_WORKFLOW.id,
        initialTeamId: TEST_TEAM.id,
        workflowError: null,
        workspaceMode: "current_branch",
        targetBranch: "main",
        branchState: {
          currentBranch: "main",
          localBranches: ["main"],
          hasWorktreeInclude: false,
        },
      });
    });
    await waitFor(() => {
      expect(result.current.isLoadingProfiles).toBe(false);
    });
    expect(result.current.rankedSkills.ordered.map((s) => s.name)).toEqual([
      "alpha",
      "beta",
    ]);
  });
});
