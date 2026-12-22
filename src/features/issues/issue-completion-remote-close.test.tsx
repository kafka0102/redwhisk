import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CommandError } from "../../shared/commands/command-error";
import { I18nProvider } from "../../shared/i18n/i18n";
import { DEFAULT_ISSUE_BOARD_STAGE_SETTINGS } from "../../shared/issues/issue-stages";
import { makeIssueBoardRecord } from "../../test/issue-fixture";
import {
  advanceIssueStatus,
  completeIssueFlow,
  deleteIssueWorktree,
  getIssueSummary,
  getIssueTimeline,
  getIssueWorktreeStatus,
  getProjectGitBranches,
  listIssues,
  markIssueReview,
  type CompleteIssueFlowResult,
  type IssueRecord,
} from "./issue-commands";
import { INITIAL_LANE_TOTALS } from "./issue-lane-helpers";
import { IssuesActivity } from "./issues-activity";
import { resetIssuePageStateCacheForTests } from "./issues-activity-cache";

vi.mock("./issue-commands", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./issue-commands")>();
  return {
    ...actual,
    advanceIssueStatus: vi.fn(),
    completeIssueFlow: vi.fn(),
    deleteIssueWorktree: vi.fn(),
    getIssueSummary: vi.fn(),
    getIssueTimeline: vi.fn(),
    getIssueWorktreeStatus: vi.fn(),
    getProjectGitBranches: vi.fn(),
    listIssues: vi.fn(),
    markIssueReview: vi.fn(),
  };
});

vi.mock("./issue-detail/issue-detail-commands", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("./issue-detail/issue-detail-commands")
    >();
  return {
    ...actual,
    getIssueDetail: vi.fn(async () => ({
      comments: [],
      actions: [],
      links: [],
      changeRequests: [],
    })),
  };
});

vi.mock("../agents/agent-session-commands", () => ({
  injectAgentSessionPrompt: vi.fn(),
  listAgentProfileModels: vi.fn(async () => ({
    models: [],
    isReadOnly: false,
    capabilities: {
      modelTypeLabel: "Codex",
      canShowModel: true,
      supportsModelSwitching: true,
      supportsReasoningEffort: false,
      supportsModes: true,
      supportsTuiResume: false,
    },
  })),
  listAgentSessions: vi.fn(async () => ({ sessions: [] })),
  resumeAgentSession: vi.fn(),
}));

vi.mock("../../shared/commands/agent-profile-commands", () => ({
  listAgentProfiles: vi.fn(async () => ({ profiles: [] })),
}));

vi.mock("../../shared/commands/agent-team-commands", () => ({
  listAgentTeams: vi.fn(async () => ({ teams: [] })),
}));

vi.mock("../../shared/commands/workflow-commands", () => ({
  listWorkflowDefinitions: vi.fn(async () => ({ workflows: [] })),
}));

vi.mock("../../shared/agent-skills/managed-skill-commands", () => ({
  listSavedAgentSkills: vi.fn(async () => ({ skills: [] })),
}));

vi.mock("../settings/settings-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../settings/settings-commands")>();
  return {
    ...actual,
    listProjectLabels: vi.fn(async () => ({ labels: [] })),
  };
});

vi.mock("../settings/issue-source-commands", () => ({
  getProjectIssueSourceSettings: vi.fn(async (projectId: number) => ({
    projectId,
    issueSourceMode: "local",
    issueDisplayMode: "board",
    issueSyncScope: "all_open",
    issueSyncLabel: null,
    issueSyncEnabled: false,
    issueSyncIntervalSeconds: 90,
    issueWritebackCloseOnComplete: true,
    issueWritebackCloseOnPrMerge: false,
    issueWritebackComment: false,
    issueCreateSource: "local",
    localIssueCount: 1,
    remoteIssueCount: 1,
    connection: {
      provider: "github",
      hostUrl: "https://github.com",
      repoPath: "owner/repo",
      login: "dev",
      cliInstalled: true,
      cliAuthenticated: true,
      authStatus: "authenticated",
      checkedAt: 0,
    },
  })),
  updateProjectIssueSourceSettings: vi.fn(),
}));

vi.mock(
  "../../shared/issues/issue-board-stage-commands",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../shared/issues/issue-board-stage-commands")
      >();
    return {
      ...actual,
      getIssueBoardStageSettings: vi.fn(
        async () => DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
      ),
    };
  },
);

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => undefined),
}));

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: vi.fn((path: string) => `asset://${path}`),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
  save: vi.fn(),
}));

vi.mock("../../shared/toast", () => ({
  toast: {
    success: vi.fn(),
  },
}));

const advanceIssueStatusMock = vi.mocked(advanceIssueStatus);
const completeIssueFlowMock = vi.mocked(completeIssueFlow);
const listIssuesMock = vi.mocked(listIssues);
const getIssueSummaryMock = vi.mocked(getIssueSummary);
const getIssueTimelineMock = vi.mocked(getIssueTimeline);
const getIssueWorktreeStatusMock = vi.mocked(getIssueWorktreeStatus);
const getProjectGitBranchesMock = vi.mocked(getProjectGitBranches);
const deleteIssueWorktreeMock = vi.mocked(deleteIssueWorktree);
const markIssueReviewMock = vi.mocked(markIssueReview);

function makeRemoteCloseError(
  reason: string,
  detail: string,
  failedTargets: string[],
): CommandError {
  return {
    code: "FORGE_UNAVAILABLE",
    reason: "remoteCloseFailed",
    message: "Failed to close remote issue(s) before completion.",
    details: [
      {
        "@type": "RemoteClose",
        reason,
        detail,
        failedTargets,
      },
      {
        "@type": "Cause",
        message: detail,
      },
    ],
  };
}

function makeFlowResult(
  action: CompleteIssueFlowResult["action"],
  issue: IssueRecord,
  overrides: Partial<CompleteIssueFlowResult> = {},
): CompleteIssueFlowResult {
  return {
    action,
    issue,
    flow: null,
    message: overrides.message ?? `action:${action}`,
    mergeBlockReason: null,
    targetBranch: "main",
    workspaceBranch: "feat/remote-close",
    workspacePath: "/tmp/wt-remote-close",
    actualPath: "/tmp/wt-remote-close",
    drifted: false,
    sessionId: issue.linkedSessionId,
    ...overrides,
  };
}

async function advanceStatusToCompleted(
  user: ReturnType<typeof userEvent.setup>,
) {
  const trigger = await screen.findByRole(
    "button",
    { name: "打开状态选项" },
    { timeout: 5000 },
  );
  await user.click(trigger);
  const doneOption = await screen.findByRole("menuitem", { name: "已完成" });
  await user.click(doneOption);
}

describe("IssuesActivity 远端关闭失败重试弹窗接线", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetIssuePageStateCacheForTests();
    getIssueTimelineMock.mockResolvedValue({ entries: [] });
    getIssueWorktreeStatusMock.mockResolvedValue({
      exists: false,
      canDelete: false,
      workspacePath: null,
      workspaceBranch: null,
    });
    getProjectGitBranchesMock.mockResolvedValue({
      currentBranch: "main",
      localBranches: ["main"],
    });
    deleteIssueWorktreeMock.mockResolvedValue({
      issueId: 0,
      deleted: true,
      workspacePath: null,
    });
  });

  it("无 Session 转完成遇 remoteCloseFailed 时隐藏 LoadingDialog，支持勾选重试与取消勾选跳过", async () => {
    const user = userEvent.setup();
    const issue = makeIssueBoardRecord({
      id: 41,
      number: 41,
      projectId: 1,
      title: "No Session Remote Close",
      status: "review",
      linkedSessionId: null,
      linkedSessionStatus: null,
    });
    const completedIssue = makeIssueBoardRecord({
      ...issue,
      status: "completed",
      updatedAt: 2_000,
    });
    listIssuesMock.mockResolvedValue({
      issues: [issue],
      statusTotals: { ...INITIAL_LANE_TOTALS, review: 1 },
    });
    getIssueSummaryMock.mockResolvedValue({
      issue,
      sessionStartedAt: null,
      sessionClosedAt: null,
      completion: null,
      diagnostics: [],
    });
    advanceIssueStatusMock
      .mockRejectedValueOnce(
        makeRemoteCloseError("offline", "owner/repo#41: offline", [
          "owner/repo#41",
        ]),
      )
      .mockRejectedValueOnce(
        makeRemoteCloseError("forbidden", "owner/repo#42: forbidden", [
          "owner/repo#42",
        ]),
      )
      .mockResolvedValueOnce(completedIssue);

    render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} requestedIssueId={issue.id} />
      </I18nProvider>,
    );

    await advanceStatusToCompleted(user);

    const firstDialog = await screen.findByRole("dialog", {
      name: "远端 Issue 关闭失败",
    });
    expect(screen.queryByText("正在更新状态...")).not.toBeInTheDocument();
    expect(firstDialog).toHaveTextContent("当前网络不可用，无法连接远端平台。");
    expect(firstDialog).toHaveTextContent("owner/repo#41");
    const firstCheckbox = within(firstDialog).getByRole("checkbox", {
      name: "重试关闭远端 Issue",
    });
    expect(firstCheckbox).toBeChecked();

    await user.click(within(firstDialog).getByRole("button", { name: "确认" }));

    await waitFor(() => {
      expect(advanceIssueStatusMock).toHaveBeenCalledTimes(2);
    });
    expect(advanceIssueStatusMock).toHaveBeenNthCalledWith(1, {
      projectId: 1,
      issueId: 41,
      targetStatus: "completed",
    });
    expect(advanceIssueStatusMock).toHaveBeenNthCalledWith(2, {
      projectId: 1,
      issueId: 41,
      targetStatus: "completed",
    });

    const secondDialog = await screen.findByRole("dialog", {
      name: "远端 Issue 关闭失败",
    });
    expect(screen.queryByText("正在更新状态...")).not.toBeInTheDocument();
    expect(secondDialog).toHaveTextContent("没有权限关闭该远端 Issue。");
    expect(secondDialog).toHaveTextContent("owner/repo#42");
    const secondCheckbox = within(secondDialog).getByRole("checkbox", {
      name: "重试关闭远端 Issue",
    });
    expect(secondCheckbox).toBeChecked();

    await user.click(secondCheckbox);
    expect(secondCheckbox).not.toBeChecked();
    await user.click(
      within(secondDialog).getByRole("button", { name: "确认" }),
    );

    await waitFor(() => {
      expect(advanceIssueStatusMock).toHaveBeenNthCalledWith(3, {
        projectId: 1,
        issueId: 41,
        targetStatus: "completed",
        skipRemoteClose: true,
      });
    });
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "远端 Issue 关闭失败" }),
      ).not.toBeInTheDocument();
    });
  });

  it("带 Session completeIssueFlow 返回 prompt_remote_close_retry 时经 IssueCompletionPrompts 弹窗，支持 retry 与 skip", async () => {
    const user = userEvent.setup();
    const issue = makeIssueBoardRecord({
      id: 52,
      number: 52,
      projectId: 1,
      title: "Linked Session Remote Close",
      status: "review",
      linkedSessionId: 502,
      linkedSessionStatus: "closed",
    });
    const completedIssue = makeIssueBoardRecord({
      ...issue,
      status: "completed",
      updatedAt: 3_000,
    });
    listIssuesMock.mockResolvedValue({
      issues: [issue],
      statusTotals: { ...INITIAL_LANE_TOTALS, review: 1 },
    });
    getIssueSummaryMock.mockResolvedValue({
      issue,
      sessionStartedAt: null,
      sessionClosedAt: null,
      completion: null,
      diagnostics: [],
    });
    completeIssueFlowMock
      .mockResolvedValueOnce(
        makeFlowResult("prompt_remote_close_retry", issue, {
          message: "promptRemoteCloseRetry",
          remoteCloseError: {
            reason: "rate_limited",
            detail: "owner/repo#52: rate_limited",
            failedTargets: ["owner/repo#52"],
          },
        }),
      )
      .mockResolvedValueOnce(
        makeFlowResult("prompt_remote_close_retry", issue, {
          message: "promptRemoteCloseRetry",
          remoteCloseError: {
            reason: "offline",
            detail: "promptRemoteCloseRetry",
            failedTargets: ["owner/repo#53"],
          },
        }),
      )
      .mockResolvedValueOnce(makeFlowResult("completed", completedIssue));

    render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} requestedIssueId={issue.id} />
      </I18nProvider>,
    );

    await advanceStatusToCompleted(user);

    const firstDialog = await screen.findByRole("dialog", {
      name: "远端 Issue 关闭失败",
    });
    expect(screen.queryByText("提交中...")).not.toBeInTheDocument();
    expect(screen.queryByText("正在更新状态...")).not.toBeInTheDocument();
    expect(firstDialog).toHaveTextContent("远端平台请求过于频繁，请稍后重试。");
    expect(firstDialog).toHaveTextContent("owner/repo#52");

    await user.click(within(firstDialog).getByRole("button", { name: "确认" }));

    await waitFor(() => {
      expect(completeIssueFlowMock).toHaveBeenCalledTimes(2);
    });
    expect(completeIssueFlowMock.mock.calls[1][0]).toMatchObject({
      projectId: 1,
      issueId: 52,
      remoteCloseDecision: "retry",
    });

    const secondDialog = await screen.findByRole("dialog", {
      name: "远端 Issue 关闭失败",
    });
    expect(secondDialog).not.toHaveTextContent("promptRemoteCloseRetry");
    expect(secondDialog).toHaveTextContent("owner/repo#53");
    const secondCheckbox = within(secondDialog).getByRole("checkbox", {
      name: "重试关闭远端 Issue",
    });
    await user.click(secondCheckbox);
    await user.click(
      within(secondDialog).getByRole("button", { name: "确认" }),
    );

    await waitFor(() => {
      expect(completeIssueFlowMock).toHaveBeenCalledTimes(3);
    });
    expect(completeIssueFlowMock.mock.calls[2][0]).toMatchObject({
      projectId: 1,
      issueId: 52,
      remoteCloseDecision: "skip",
    });
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "远端 Issue 关闭失败" }),
      ).not.toBeInTheDocument();
    });
    expect(markIssueReviewMock).not.toHaveBeenCalled();
  });
});
