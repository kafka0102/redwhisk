import { beforeEach, describe, expect, it, vi } from "vitest";

import { startWorkflowRun } from "../../../shared/commands/workflow-run-commands";
import { getIssueWorktreeStatus, startAgentSession } from "../issue-commands";
import {
  submitIssueRunLaunch,
  type SubmitIssueRunLaunchInput,
} from "./issue-run-submit";

vi.mock("../../../shared/commands/workflow-run-commands", () => ({
  startWorkflowRun: vi.fn(),
}));

vi.mock("../issue-commands", async (orig) => {
  const actual = await orig<typeof import("../issue-commands")>();
  return {
    ...actual,
    getIssueWorktreeStatus: vi.fn(),
    startAgentSession: vi.fn(),
  };
});

const startWorkflowRunMock = vi.mocked(startWorkflowRun);
const startAgentSessionMock = vi.mocked(startAgentSession);
const getIssueWorktreeStatusMock = vi.mocked(getIssueWorktreeStatus);

const PROFILE = {
  id: 101,
  name: "Codex",
  agentType: "codex" as const,
  scope: "project" as const,
  projectId: 1,
  displayMode: "json" as const,
  command: "codex",
  mode: "",
  dangerous: false,
  defaultSkill: "",
  promptTemplate: "",
  del: 0,
  enabled: true,
  displayOrder: 0,
};

function makeInput(
  overrides: Partial<SubmitIssueRunLaunchInput> = {},
): SubmitIssueRunLaunchInput {
  return {
    projectId: 1,
    issue: {
      id: 42,
      title: "实现工作流启动",
      description: "详述",
      attachments: [],
    },
    isReopen: false,
    linkedSessionId: null,
    launchMode: "workflow",
    workspaceMode: "current_branch",
    effectiveTargetBranch: "main",
    worktreeSetupCommand: "  pnpm install  ",
    worktreeOccupiedMessage: "occupied",
    selectedWorkflowId: 10,
    selectedTeamId: 2,
    overrides: {},
    selectedProfile: PROFILE,
    selectedSkill: null,
    selectedSkillId: null,
    directPromptSnapshot: "direct prompt",
    selectedModelId: "gpt-5",
    shouldSubmitModel: true,
    resumeSession: vi.fn().mockResolvedValue({}),
    ...overrides,
  };
}

describe("submitIssueRunLaunch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getIssueWorktreeStatusMock.mockResolvedValue({
      exists: false,
      canDelete: false,
      workspacePath: null,
      workspaceBranch: null,
    });
  });

  it("workflow 模式直调 startWorkflowRun 并透传参数，非 AI 首节点返回 sessionId=null 与 runId", async () => {
    startWorkflowRunMock.mockResolvedValue({
      run: { id: 77, issueId: 42, anchorSessionId: null },
      nodes: [],
    } as never);

    const res = await submitIssueRunLaunch(
      makeInput({
        workspaceMode: "worktree",
        effectiveTargetBranch: "feat/x",
        overrides: {
          "n-impl": { agentProfileId: 101, model: "gpt-5.4" },
        },
        skippedNodeIds: ["n-opt"],
      }),
    );

    expect(startAgentSessionMock).not.toHaveBeenCalled();
    expect(startWorkflowRunMock).toHaveBeenCalledWith({
      projectId: 1,
      issueId: 42,
      workflowId: 10,
      teamId: 2,
      overrides: [{ nodeId: "n-impl", agentProfileId: 101, model: "gpt-5.4" }],
      skippedNodeIds: ["n-opt"],
      workspaceMode: "worktree",
      targetBranch: "feat/x",
      worktreeSetupCommand: "pnpm install",
    });
    expect(res).toEqual({ issueId: 42, sessionId: null, runId: 77 });
  });

  it("workflow 模式含 AI 首节点及空或省略 skippedNodeIds 时返回 anchorSessionId 与 runId", async () => {
    startWorkflowRunMock.mockResolvedValue({
      run: { id: 88, issueId: 42, anchorSessionId: 901 },
      nodes: [],
    } as never);

    const res = await submitIssueRunLaunch(makeInput({ skippedNodeIds: [] }));
    expect(startWorkflowRunMock).toHaveBeenCalledWith(
      expect.not.objectContaining({ skippedNodeIds: expect.anything() }),
    );
    expect("skippedNodeIds" in startWorkflowRunMock.mock.calls[0][0]).toBe(
      false,
    );
    expect(res).toEqual({ issueId: 42, sessionId: 901, runId: 88 });

    const omittedRes = await submitIssueRunLaunch(makeInput());
    expect(startWorkflowRunMock).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ skippedNodeIds: expect.anything() }),
    );
    expect("skippedNodeIds" in startWorkflowRunMock.mock.calls[1][0]).toBe(
      false,
    );
    expect(omittedRes).toEqual({ issueId: 42, sessionId: 901, runId: 88 });
  });

  it("direct 模式与 reopen 及 worktree 占用校验保持不变", async () => {
    startAgentSessionMock.mockResolvedValue({ issueId: 42, sessionId: 303 });
    const directRes = await submitIssueRunLaunch(
      makeInput({
        launchMode: "direct",
        selectedSkill: {
          id: 5,
          name: "tdd",
          scope: "global",
          projectId: null,
          skillPaths: [],
          sourceKind: "managed",
          sourceOrigin: "git",
          sourceUrl: null,
          managedPath: null,
          contentSha256: null,
          summary: "",
        },
        selectedSkillId: 5,
      }),
    );
    expect(startWorkflowRunMock).not.toHaveBeenCalled();
    expect(startAgentSessionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 1,
        issueId: 42,
        agentProfileId: 101,
        promptSnapshot: "direct prompt",
        workflowSkillName: "tdd",
        skillIds: [5],
        model: "gpt-5",
      }),
    );
    expect(directRes).toEqual({ issueId: 42, sessionId: 303 });

    await submitIssueRunLaunch(
      makeInput({
        launchMode: "direct",
        shouldSubmitModel: false,
        selectedSkillId: null,
      }),
    );
    expect(startAgentSessionMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        workflowSkillName: null,
        skillIds: undefined,
      }),
    );

    const resumeSession = vi.fn().mockResolvedValue({});
    const reopenRes = await submitIssueRunLaunch(
      makeInput({
        isReopen: true,
        linkedSessionId: 55,
        workspaceMode: "worktree",
        effectiveTargetBranch: "fix/55",
        resumeSession,
      }),
    );
    expect(resumeSession).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 55,
      reopenCompleted: true,
      workspaceBranch: "fix/55",
    });
    expect(reopenRes).toEqual({ issueId: 42, sessionId: 55 });

    await submitIssueRunLaunch(
      makeInput({
        isReopen: true,
        linkedSessionId: 55,
        workspaceMode: "current_branch",
        resumeSession,
      }),
    );
    expect(resumeSession).toHaveBeenLastCalledWith({
      projectId: 1,
      sessionId: 55,
      reopenCompleted: true,
      workspaceBranch: null,
    });

    getIssueWorktreeStatusMock.mockResolvedValueOnce({
      exists: true,
      canDelete: true,
      workspacePath: "/tmp/wt",
      workspaceBranch: "feat/occupied",
    });
    await expect(
      submitIssueRunLaunch(makeInput({ workspaceMode: "worktree" })),
    ).rejects.toThrow("occupied");
  });
});
