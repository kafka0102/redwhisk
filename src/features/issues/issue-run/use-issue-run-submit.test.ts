import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SavedAgentSkillRecord } from "../../../shared/agent-skills/managed-skill-commands";
import type { AgentProfileRecord } from "../../../shared/commands/agent-profile-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { submitIssueRunLaunch } from "./issue-run-submit";
import type { IssueRunDialogIssue } from "./use-issue-run-dialog-state";
import { useIssueRunSubmit } from "./use-issue-run-submit";

vi.mock("./issue-run-submit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./issue-run-submit")>();
  return {
    ...actual,
    submitIssueRunLaunch: vi.fn(),
  };
});

const submitIssueRunLaunchMock = vi.mocked(submitIssueRunLaunch);

const TEST_ISSUE: IssueRunDialogIssue = {
  id: 42,
  number: 42,
  title: "测试 Issue 启动提交 Hook",
  description: "详情",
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

const TEST_SKILL: SavedAgentSkillRecord = {
  id: 7,
  name: "tdd",
  scope: "project",
  projectId: 1,
  skillPaths: [],
  sourceKind: "local",
  sourceOrigin: "/tmp/tdd",
  sourceUrl: null,
  managedPath: null,
  contentSha256: null,
  summary: "TDD skill",
};

function wrapper({ children }: { children: ReactNode }) {
  return createElement(I18nProvider, { fixedLocale: "zh", children });
}

describe("useIssueRunSubmit", () => {
  beforeEach(() => {
    submitIssueRunLaunchMock.mockReset();
    submitIssueRunLaunchMock.mockResolvedValue({
      issueId: 42,
      sessionId: 501,
    });
  });

  it("在途时阻止并发重入，并正确透传 selectedSkill 与 undefined 回退 null", async () => {
    let resolveLaunch:
      | ((value: { issueId: number; sessionId: number }) => void)
      | undefined;
    submitIssueRunLaunchMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveLaunch = resolve;
        }),
    );

    const setStatusMessage = vi.fn();
    const onStartAttempt = vi.fn();
    const onStarted = vi.fn();

    const initialProps: {
      selectedSkill: SavedAgentSkillRecord | undefined;
    } = {
      selectedSkill: TEST_SKILL,
    };

    const { result, rerender } = renderHook(
      ({
        selectedSkill,
      }: {
        selectedSkill: SavedAgentSkillRecord | undefined;
      }) =>
        useIssueRunSubmit({
          issue: TEST_ISSUE,
          projectId: 1,
          worktreeSetupCommand: "",
          workspaceMode: "current_branch",
          effectiveTargetBranch: "main",
          hasWorktreeInclude: false,
          isReopen: false,
          launchMode: "direct",
          selectedProfile: TEST_PROFILE,
          selectedModelId: null,
          shouldSubmitModel: false,
          selectedWorkflowId: null,
          selectedTeamId: null,
          selectedWorkflow: null,
          workflowLaunchResolution: null,
          profiles: [TEST_PROFILE],
          overrides: {},
          selectedSkill,
          selectedSkillId: selectedSkill?.id ?? null,
          directPromptSnapshot: "Prompt body",
          resumeSession: vi.fn(),
          setStatusMessage,
          onStartAttempt,
          onStarted,
        }),
      { initialProps, wrapper },
    );

    let firstPromise: Promise<void> | undefined;
    act(() => {
      firstPromise = result.current.handleStart();
      void result.current.handleStart();
    });

    expect(result.current.isStarting).toBe(true);
    expect(submitIssueRunLaunchMock).toHaveBeenCalledTimes(1);
    expect(submitIssueRunLaunchMock).toHaveBeenCalledWith(
      expect.objectContaining({
        selectedSkill: TEST_SKILL,
      }),
    );
    expect(onStartAttempt).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveLaunch?.({ issueId: 42, sessionId: 501 });
      await firstPromise;
    });

    expect(result.current.isStarting).toBe(false);
    expect(onStarted).toHaveBeenCalledWith({ issueId: 42, sessionId: 501 });

    rerender({ selectedSkill: undefined });
    await act(async () => {
      await result.current.handleStart();
    });

    expect(submitIssueRunLaunchMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        selectedSkill: null,
      }),
    );
  });

  it("遇到 AGENT_SESSION_ALREADY_EXISTS 时复用已有会话，普通异常回显错误并通知 onStartError", async () => {
    const setStatusMessage = vi.fn();
    const onStartError = vi.fn();
    const onStarted = vi.fn();

    const { result } = renderHook(
      () =>
        useIssueRunSubmit({
          issue: TEST_ISSUE,
          projectId: 1,
          worktreeSetupCommand: "",
          workspaceMode: "current_branch",
          effectiveTargetBranch: "main",
          isReopen: false,
          launchMode: "direct",
          selectedProfile: TEST_PROFILE,
          selectedModelId: null,
          shouldSubmitModel: false,
          selectedWorkflowId: null,
          selectedTeamId: null,
          selectedWorkflow: null,
          workflowLaunchResolution: null,
          profiles: [TEST_PROFILE],
          overrides: {},
          selectedSkill: undefined,
          selectedSkillId: null,
          directPromptSnapshot: "Prompt body",
          resumeSession: vi.fn(),
          setStatusMessage,
          onStartError,
          onStarted,
        }),
      { wrapper },
    );

    submitIssueRunLaunchMock.mockRejectedValueOnce({
      code: "AGENT_SESSION_ALREADY_EXISTS",
      message: "session already exists",
      details: [{ "@type": "AgentSession", sessionId: 88 }],
    });

    await act(async () => {
      await result.current.handleStart();
    });

    expect(onStarted).toHaveBeenCalledWith({ issueId: 42, sessionId: 88 });
    expect(onStartError).not.toHaveBeenCalled();
    expect(setStatusMessage).toHaveBeenCalledTimes(1);
    expect(setStatusMessage).toHaveBeenCalledWith(null);
    expect(result.current.isStarting).toBe(false);

    submitIssueRunLaunchMock.mockRejectedValueOnce(
      new Error("launch exploded"),
    );

    await act(async () => {
      await result.current.handleStart();
    });

    expect(setStatusMessage).toHaveBeenLastCalledWith("launch exploded");
    expect(onStartError).toHaveBeenCalledTimes(1);
    expect(result.current.isStarting).toBe(false);
  });
});
