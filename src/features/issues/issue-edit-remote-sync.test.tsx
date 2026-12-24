import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CommandError } from "../../shared/commands/command-error";
import { I18nProvider } from "../../shared/i18n/i18n";
import { DEFAULT_ISSUE_BOARD_STAGE_SETTINGS } from "../../shared/issues/issue-stages";
import { makeIssueBoardRecord } from "../../test/issue-fixture";
import {
  getIssueSummary,
  getIssueTimeline,
  getIssueWorktreeStatus,
  getProjectGitBranches,
  listIssues,
  updateIssue,
  type IssueRecord,
} from "./issue-commands";
import { INITIAL_LANE_TOTALS } from "./issue-lane-helpers";
import { IssuesActivity } from "./issues-activity";
import { resetIssuePageStateCacheForTests } from "./issues-activity-cache";

vi.mock("./issue-commands", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./issue-commands")>();
  return {
    ...actual,
    getIssueSummary: vi.fn(),
    getIssueTimeline: vi.fn(),
    getIssueWorktreeStatus: vi.fn(),
    getProjectGitBranches: vi.fn(),
    listIssues: vi.fn(),
    updateIssue: vi.fn(),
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

const updateIssueMock = vi.mocked(updateIssue);
const listIssuesMock = vi.mocked(listIssues);
const getIssueSummaryMock = vi.mocked(getIssueSummary);
const getIssueTimelineMock = vi.mocked(getIssueTimeline);
const getIssueWorktreeStatusMock = vi.mocked(getIssueWorktreeStatus);
const getProjectGitBranchesMock = vi.mocked(getProjectGitBranches);

function makeRemoteUpdateError(
  reason: string,
  detail: string,
  failedTargets: string[],
): CommandError {
  return {
    code: "FORGE_UNAVAILABLE",
    reason: "remoteUpdateFailed",
    message: "Failed to update remote issue(s) before saving.",
    details: [
      {
        "@type": "RemoteUpdate",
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

function setupIssueMocks(issue: ReturnType<typeof makeIssueBoardRecord>) {
  listIssuesMock.mockResolvedValue({
    issues: [issue],
    statusTotals: { ...INITIAL_LANE_TOTALS, backlog: 1 },
  });
  getIssueSummaryMock.mockResolvedValue({
    issue,
    sessionStartedAt: null,
    sessionClosedAt: null,
    completion: null,
    diagnostics: [],
  });
}

async function openEditAndSubmit(
  user: ReturnType<typeof userEvent.setup>,
  newTitle: string,
) {
  const editButton = await screen.findByRole(
    "button",
    { name: "编辑" },
    { timeout: 5000 },
  );
  await user.click(editButton);

  const titleInput = await screen.findByPlaceholderText("Issue 标题");
  await user.clear(titleInput);
  await user.type(titleInput, newTitle);
  await user.click(screen.getByRole("button", { name: "保存" }));
  return titleInput;
}

describe("IssuesActivity 编辑 Issue 远端同步失败重试弹窗", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    updateIssueMock.mockReset();
    listIssuesMock.mockReset();
    getIssueSummaryMock.mockReset();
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
  });

  it("首败弹窗支持勾选重试、再败重置勾选、取消勾选跳过保存并回到只读详情页", async () => {
    const user = userEvent.setup();
    const issue = makeIssueBoardRecord({
      id: 51,
      number: 51,
      projectId: 1,
      title: "Original Remote Issue",
      status: "backlog",
      description: "Initial body",
    });
    const updatedIssue: IssueRecord = {
      ...issue,
      title: "Updated Remote Issue",
      updatedAt: 2_000,
    };
    setupIssueMocks(issue);
    updateIssueMock
      .mockRejectedValueOnce(
        makeRemoteUpdateError("offline", "GH #51: offline", ["GH #51"]),
      )
      .mockRejectedValueOnce(
        makeRemoteUpdateError("forbidden", "GL #52: forbidden", ["GL #52"]),
      )
      .mockResolvedValueOnce(updatedIssue);

    render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} requestedIssueId={issue.id} />
      </I18nProvider>,
    );

    await openEditAndSubmit(user, "Updated Remote Issue");

    const firstDialog = await screen.findByRole("dialog", {
      name: "远端 Issue 同步失败",
    });
    expect(firstDialog).toHaveTextContent("当前网络不可用，无法连接远端平台。");
    expect(firstDialog).toHaveTextContent("GH #51");
    const firstCheckbox = within(firstDialog).getByRole("checkbox", {
      name: "重试同步到远端 Issue",
    });
    expect(firstCheckbox).toBeChecked();

    await user.click(within(firstDialog).getByRole("button", { name: "确认" }));

    await waitFor(() => {
      expect(updateIssueMock).toHaveBeenCalledTimes(2);
    });
    expect(updateIssueMock.mock.calls[0]?.[0]).not.toHaveProperty(
      "skipRemoteSync",
    );
    expect(updateIssueMock.mock.calls[1]?.[0]).not.toHaveProperty(
      "skipRemoteSync",
    );

    const secondDialog = await screen.findByRole("dialog", {
      name: "远端 Issue 同步失败",
    });
    expect(secondDialog).toHaveTextContent("没有权限更新该远端 Issue。");
    expect(secondDialog).toHaveTextContent("GL #52");
    const secondCheckbox = within(secondDialog).getByRole("checkbox", {
      name: "重试同步到远端 Issue",
    });
    expect(secondCheckbox).toBeChecked();

    await user.click(secondCheckbox);
    expect(secondCheckbox).not.toBeChecked();
    await user.click(
      within(secondDialog).getByRole("button", { name: "确认" }),
    );

    await waitFor(() => {
      expect(updateIssueMock).toHaveBeenCalledTimes(3);
    });
    expect(updateIssueMock.mock.calls[2]?.[0]).toMatchObject({
      projectId: 1,
      issueId: 51,
      title: "Updated Remote Issue",
      skipRemoteSync: true,
    });

    await waitFor(() => {
      expect(
        screen.queryByPlaceholderText("Issue 标题"),
      ).not.toBeInTheDocument();
    });
    expect(screen.getByText("Updated Remote Issue")).toBeInTheDocument();
  });

  it("弹窗点击取消后停留在编辑页且无红字错误", async () => {
    const user = userEvent.setup();
    const issue = makeIssueBoardRecord({
      id: 52,
      number: 52,
      projectId: 1,
      title: "Cancel Stay In Editor",
      status: "backlog",
      description: "Initial body",
    });
    setupIssueMocks(issue);
    updateIssueMock.mockRejectedValueOnce(
      makeRemoteUpdateError("offline", "GH #52: offline", ["GH #52"]),
    );

    render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} requestedIssueId={issue.id} />
      </I18nProvider>,
    );

    await openEditAndSubmit(user, "Edited Before Cancel");

    const dialog = await screen.findByRole("dialog", {
      name: "远端 Issue 同步失败",
    });
    await user.click(within(dialog).getByRole("button", { name: "取消" }));

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "远端 Issue 同步失败" }),
      ).not.toBeInTheDocument();
    });
    expect(screen.getByPlaceholderText("Issue 标题")).toHaveValue(
      "Edited Before Cancel",
    );
    expect(
      screen.queryByText("无法同步更新远端 Issue，请重试或取消勾选以跳过。"),
    ).not.toBeInTheDocument();
    expect(updateIssueMock).toHaveBeenCalledTimes(1);
  });

  it("非 remoteUpdateFailed 保存错误显示内联错误且不弹出重试弹窗", async () => {
    const user = userEvent.setup();
    const issue = makeIssueBoardRecord({
      id: 53,
      number: 53,
      projectId: 1,
      title: "Inline Error Issue",
      status: "backlog",
      description: "Initial body",
    });
    setupIssueMocks(issue);
    updateIssueMock.mockRejectedValueOnce(new Error("local db locked"));

    render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} requestedIssueId={issue.id} />
      </I18nProvider>,
    );

    await openEditAndSubmit(user, "Edited Inline Fail");

    expect(await screen.findByText("local db locked")).toBeInTheDocument();
    expect(
      screen.queryByRole("dialog", { name: "远端 Issue 同步失败" }),
    ).not.toBeInTheDocument();
  });

  it("切换项目后旧项目的 remoteUpdateFailed 不弹出弹窗并静默退出", async () => {
    const user = userEvent.setup();
    const issue = makeIssueBoardRecord({
      id: 54,
      number: 54,
      projectId: 1,
      title: "Project Switch Issue",
      status: "backlog",
      description: "Initial body",
    });
    listIssuesMock.mockImplementation(async (args) => {
      if (args.projectId === 1) {
        return {
          issues: [issue],
          statusTotals: { ...INITIAL_LANE_TOTALS, backlog: 1 },
        };
      }
      return {
        issues: [],
        statusTotals: { ...INITIAL_LANE_TOTALS },
      };
    });
    getIssueSummaryMock.mockResolvedValue({
      issue,
      sessionStartedAt: null,
      sessionClosedAt: null,
      completion: null,
      diagnostics: [],
    });

    let rejectUpdate!: (error: unknown) => void;
    updateIssueMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectUpdate = reject;
        }),
    );

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} requestedIssueId={issue.id} />
      </I18nProvider>,
    );

    await openEditAndSubmit(user, "Edited Before Switch");
    await waitFor(() => {
      expect(updateIssueMock).toHaveBeenCalledTimes(1);
    });

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={2} />
      </I18nProvider>,
    );
    await waitFor(() => {
      expect(listIssuesMock).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: 2 }),
      );
    });

    await act(async () => {
      rejectUpdate(
        makeRemoteUpdateError("offline", "GH #54: offline", ["GH #54"]),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(
      screen.queryByRole("dialog", { name: "远端 Issue 同步失败" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("无法同步更新远端 Issue，请重试或取消勾选以跳过。"),
    ).not.toBeInTheDocument();
  });
});
