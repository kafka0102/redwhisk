import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import { makeIssueBoardRecord } from "../../test/issue-fixture";
import { setRichTextEditorValue } from "../../test/rich-text-editor-helpers";
import {
  getProjectChangeRequest,
  listProjectChangeRequests,
  syncProjectChangeRequests,
  type ChangeRequestDetail,
  type ChangeRequestListResponse,
} from "./change-request-commands";
import {
  getIssueTimeline,
  getIssueWorktreeStatus,
  getProjectGitBranches,
  listIssues,
  updateIssue,
} from "./issue-commands";
import { getIssueDetail } from "./issue-detail/issue-detail-commands";
import {
  getIssueSyncStatus,
  type IssueBoardRecord,
} from "./issue-mirror-commands";
import { IssuesActivity } from "./issues-activity";
import { resetIssuePageStateCacheForTests } from "./issues-activity-cache";

const crossFeatureMocks = vi.hoisted(() => ({
  getProjectIssueSourceSettings: vi.fn(),
  updateProjectIssueSourceSettings: vi.fn(),
  listAgentProfiles: vi.fn(),
  listProjectLabels: vi.fn(),
  listSavedAgentSkills: vi.fn(),
  listAgentSessions: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => vi.fn()),
}));

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => `asset://${path}`,
}));

vi.mock("./change-request-commands", () => ({
  CHANGE_REQUEST_SYNC_CHANGED_EVENT: "change-request-sync-changed",
  getProjectChangeRequest: vi.fn(),
  listProjectChangeRequests: vi.fn(),
  syncProjectChangeRequests: vi.fn(async () => ({
    outcome: "skipped",
    errorCode: null,
  })),
}));

vi.mock("./issue-commands", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./issue-commands")>();
  return {
    ...actual,
    getIssueTimeline: vi.fn(async () => ({ entries: [] })),
    getIssueWorktreeStatus: vi.fn(async () => ({
      exists: false,
      canDelete: false,
      workspacePath: null,
      workspaceBranch: null,
    })),
    getProjectGitBranches: vi.fn(async () => ({
      currentBranch: "main",
      localBranches: ["main"],
    })),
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
    getIssueDetail: vi.fn(),
    refreshIssueRemoteAvailability: vi.fn(async () => null),
  };
});

vi.mock("./issue-mirror-commands", () => ({
  ISSUE_SYNC_CHANGED_EVENT: "issue-sync-changed",
  getIssueSyncStatus: vi.fn(async () => ({
    lastSyncedAt: null,
    syncError: null,
  })),
  syncProjectIssues: vi.fn(async () => ({
    outcome: "skipped",
    errorCode: null,
  })),
}));

vi.mock("../settings/issue-source-commands", () => ({
  getProjectIssueSourceSettings:
    crossFeatureMocks.getProjectIssueSourceSettings,
  updateProjectIssueSourceSettings:
    crossFeatureMocks.updateProjectIssueSourceSettings,
}));

vi.mock("../settings/settings-commands", () => ({
  listAgentProfiles: crossFeatureMocks.listAgentProfiles,
  listProjectLabels: crossFeatureMocks.listProjectLabels,
  listSavedAgentSkills: crossFeatureMocks.listSavedAgentSkills,
}));

vi.mock("../agents/agent-session-commands", () => ({
  listAgentSessions: crossFeatureMocks.listAgentSessions,
}));

vi.mock("./use-issue-auto-sync", () => ({
  usePageVisible: () => true,
  useIssueAutoSync: () => ({ noteManualResult: vi.fn() }),
}));

vi.mock("../../shared/window/use-window-focus", () => ({
  useWindowFocus: () => true,
}));

const listIssuesMock = vi.mocked(listIssues);
const updateIssueMock = vi.mocked(updateIssue);
const listCrMock = vi.mocked(listProjectChangeRequests);
const getCrDetailMock = vi.mocked(getProjectChangeRequest);
const getIssueDetailMock = vi.mocked(getIssueDetail);
vi.mocked(syncProjectChangeRequests);
vi.mocked(getIssueTimeline);
vi.mocked(getIssueWorktreeStatus);
vi.mocked(getProjectGitBranches);
vi.mocked(getIssueSyncStatus);

const backlogIssue: IssueBoardRecord = makeIssueBoardRecord({
  id: 101,
  number: 42,
  title: "Editable backlog issue",
  description: "Initial backlog description",
  status: "backlog",
  source: "local",
});

const runningIssue: IssueBoardRecord = makeIssueBoardRecord({
  id: 102,
  number: 43,
  title: "Readonly running issue",
  description: "Running task description",
  status: "running",
  source: "local",
});

function makeCrListResponse(): ChangeRequestListResponse {
  return {
    rows: [
      {
        id: 1,
        projectId: 1,
        provider: "github",
        number: 77,
        title: "Persistent tab PR",
        url: "https://github.com/acme/alpha/pull/77",
        state: "open",
        authorLogin: "alice",
        sourceBranch: "feat/tabs",
        targetBranch: "main",
        reviewDecision: null,
        checksOk: 1,
        checksFailed: 0,
        checksPending: 0,
        remoteUpdatedAt: Date.parse("2026-11-07T14:58:00Z"),
        linkedIssues: [],
      },
    ],
    tabCount: 1,
    counts: { open: 1, closed: 0 },
    pullRequestRefs: [],
    lastSyncedAt: null,
    syncError: null,
  };
}

function makeCrDetail(): ChangeRequestDetail {
  return {
    id: 1,
    provider: "github",
    number: 77,
    title: "Persistent tab PR",
    url: "https://github.com/acme/alpha/pull/77",
    state: "open",
    body: "PR body",
    authorLogin: "alice",
    sourceBranch: "feat/tabs",
    targetBranch: "main",
    commitCount: 1,
    additions: 3,
    deletions: 1,
    labels: [],
    reviewers: [],
    mergeable: "mergeable",
    mergeStateStatus: "clean",
    reviewDecision: null,
    blockingReasons: [],
    mergeMethod: null,
    mergeCommitSha: null,
    detailStatus: "fresh",
    detailError: null,
    files: [],
    checks: [],
    reviews: [],
    comments: [],
    linkedIssues: [],
    readySupported: false,
    reviewSupported: false,
    supportedMergeMethods: ["merge"],
    sourceBranchDeleted: false,
  };
}

function remoteMixedSettings() {
  return {
    projectId: 1,
    issueSourceMode: "mixed",
    issueDisplayMode: "board",
    issueSyncScope: "all_open",
    issueSyncLabel: null,
    issueSyncEnabled: false,
    issueSyncIntervalSeconds: 90,
    issueWritebackCloseOnComplete: false,
    issueWritebackCloseOnPrMerge: false,
    issueWritebackComment: false,
    issueCreateSource: "local",
    localIssueCount: 2,
    remoteIssueCount: 0,
    connection: {
      provider: "github",
      hostUrl: null,
      repoPath: "acme/alpha",
      login: "alice",
      cliInstalled: true,
      cliAuthenticated: true,
      authStatus: "ready",
      checkedAt: 1_700_000_000_000,
    },
  };
}

describe("IssuesActivity 常驻顶部 Tab 栏与未保存守卫", () => {
  beforeAll(async () => {
    await import("./issue-detail/issue-editable-page");
    await import("./issue-detail/issue-read-only-page");
    await import("./change-request-detail");
  });

  beforeEach(() => {
    resetIssuePageStateCacheForTests();
    listIssuesMock.mockReset().mockResolvedValue({
      issues: [backlogIssue, runningIssue],
      statusTotals: {
        planning: 0,
        backlog: 1,
        running: 1,
        review: 0,
        blocked: 0,
        completed: 0,
        cancelled: 0,
      },
    });
    updateIssueMock.mockReset();
    listCrMock.mockReset().mockResolvedValue(makeCrListResponse());
    getCrDetailMock.mockReset().mockResolvedValue(makeCrDetail());
    getIssueDetailMock.mockReset().mockRejectedValue(new Error("unavailable"));
    crossFeatureMocks.getProjectIssueSourceSettings
      .mockReset()
      .mockResolvedValue(remoteMixedSettings());
    crossFeatureMocks.updateProjectIssueSourceSettings
      .mockReset()
      .mockResolvedValue(remoteMixedSettings());
    crossFeatureMocks.listAgentProfiles
      .mockReset()
      .mockResolvedValue({ profiles: [] });
    crossFeatureMocks.listProjectLabels
      .mockReset()
      .mockResolvedValue({ labels: [] });
    crossFeatureMocks.listSavedAgentSkills
      .mockReset()
      .mockResolvedValue({ skills: [] });
    crossFeatureMocks.listAgentSessions
      .mockReset()
      .mockResolvedValue({ sessions: [] });
  });

  it("省略 hideBoardHeader 时默认渲染 IssueBoardHeader，传 hideBoardHeader={true} 时隐藏", async () => {
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} />
      </I18nProvider>,
    );

    expect(
      await screen.findByRole("button", { name: "Editable backlog issue" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Issues" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Pull requests/i }),
    ).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} hideBoardHeader />
      </I18nProvider>,
    );

    expect(
      screen.queryByRole("heading", { name: "Issues" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Pull requests/i }),
    ).not.toBeInTheDocument();
  });

  it("在新建、编辑、只读详情与 PR 详情打开时隐藏外层顶栏与同步栏，返回后恢复；local 模式无刷新按钮", async () => {
    const user = userEvent.setup();
    const first = render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} />
      </I18nProvider>,
    );

    expect(
      await screen.findByRole("button", { name: "Editable backlog issue" }),
    ).toBeInTheDocument();
    // 看板列表态：显示 Issues 顶栏、PR 入口图标且显示同步刷新按钮
    expect(screen.getByRole("heading", { name: "Issues" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Pull requests/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "刷新" })).toBeInTheDocument();

    // 1. 新建表单打开：隐藏外层看板顶栏与刷新按钮，独立顶栏显示「返回」
    await user.click(screen.getByRole("button", { name: "新建 Issue" }));
    expect(
      await screen.findByRole("form", { name: "新建 Issue" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Issues" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "刷新" }),
    ).not.toBeInTheDocument();

    // 返回看板
    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(
      await screen.findByRole("button", { name: "Editable backlog issue" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "刷新" })).toBeInTheDocument();

    // 2. 详情与编辑表单打开：隐藏外层顶栏与刷新按钮
    await user.click(
      screen.getByRole("button", { name: "Editable backlog issue" }),
    );
    await user.click(await screen.findByRole("button", { name: "编辑" }));
    expect(
      await screen.findByRole("textbox", { name: "标题" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Issues" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "刷新" }),
    ).not.toBeInTheDocument();

    // 编辑返回详情，再返回看板
    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(
      await screen.findByRole("region", { name: "Issue 详情" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(
      await screen.findByRole("button", { name: "Readonly running issue" }),
    ).toBeInTheDocument();

    // 3. 只读详情打开：隐藏外层顶栏与刷新按钮，点「返回」回看板
    await user.click(
      screen.getByRole("button", { name: "Readonly running issue" }),
    );
    expect(
      await screen.findByRole("region", { name: "Issue 详情" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Issues" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "刷新" }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "Readonly running issue" }),
    ).toBeInTheDocument();

    // 4. 点右上角 PR 图标切至全宽 PR 列表，再点 PR 行进入独立详情（隐藏列表顶栏与刷新按钮），点「返回」回 PR 列表
    await user.click(screen.getByRole("button", { name: /Pull requests/i }));
    expect(
      await screen.findByRole("heading", { name: "Persistent tab PR" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Pull Requests" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "刷新" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Persistent tab PR" }));
    expect(await screen.findByRole("tablist")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "#77 · Persistent tab PR" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Pull Requests" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "刷新" }),
    ).not.toBeInTheDocument();

    // 5. 在 PR 详情态点击「返回」：退回 PR 列表并恢复列表顶栏与刷新按钮
    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(
      screen.queryByRole("heading", { name: "#77 · Persistent tab PR" }),
    ).not.toBeInTheDocument();
    expect(
      await screen.findByRole("heading", { name: "Persistent tab PR" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "刷新" })).toBeInTheDocument();
    first.unmount();
    resetIssuePageStateCacheForTests();

    // 6. 传入 onOpenChangeRequest（单窗口外部 handler 态）：不展示 PR 入口按钮但保留 Issues 标题，打开详情时隐藏外层顶栏与刷新栏
    const external = render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} onOpenChangeRequest={vi.fn()} />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("button", { name: "刷新" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Issues" })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Pull requests/i }),
    ).not.toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Readonly running issue" }),
    );
    expect(
      await screen.findByRole("region", { name: "Issue 详情" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Issues" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "刷新" }),
    ).not.toBeInTheDocument();
    external.unmount();
    resetIssuePageStateCacheForTests();

    // 7. local 模式下切到 PR 列表态时不显示刷新按钮
    crossFeatureMocks.getProjectIssueSourceSettings.mockResolvedValue({
      ...remoteMixedSettings(),
      issueSourceMode: "local",
      connection: {
        provider: null,
        hostUrl: null,
        repoPath: null,
        login: null,
        cliInstalled: false,
        cliAuthenticated: false,
        authStatus: "unknown",
        checkedAt: 1_700_000_000_000,
      },
    });
    render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} />
      </I18nProvider>,
    );
    await user.click(
      await screen.findByRole("button", { name: /Pull requests/i }),
    );
    expect(
      await screen.findByRole("button", { name: "去设置连接" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "刷新" }),
    ).not.toBeInTheDocument();
  });

  it("无改动编辑直接切页不弹窗；脏编辑外部切页弹出确认框，保存中忽略切页", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} externalPaneRequest={null} />
      </I18nProvider>,
    );

    // 无改动编辑 -> externalPaneRequest 回 issues 直接回看板且无弹窗
    await user.click(
      await screen.findByRole("button", { name: "Editable backlog issue" }),
    );
    await user.click(await screen.findByRole("button", { name: "编辑" }));
    expect(
      await screen.findByRole("textbox", { name: "标题" }),
    ).toBeInTheDocument();
    rerender(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          externalPaneRequest={{ pane: "issues", token: 1 }}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "Editable backlog issue" }),
    ).toBeInTheDocument();

    // 脏编辑（改标题）-> externalPaneRequest 切 pullRequests 弹出确认框：取消留在表单且保留输入；确认切至 PR 列表
    await user.click(
      screen.getByRole("button", { name: "Editable backlog issue" }),
    );
    await user.click(await screen.findByRole("button", { name: "编辑" }));
    const titleInput = await screen.findByRole("textbox", { name: "标题" });
    await user.clear(titleInput);
    await user.type(titleInput, "Dirty title draft");
    rerender(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          externalPaneRequest={{ pane: "pullRequests", token: 2 }}
        />
      </I18nProvider>,
    );

    const cancelDialog = await screen.findByRole("dialog");
    await user.click(
      within(cancelDialog).getByRole("button", { name: "取消" }),
    );
    expect(screen.getByRole("textbox", { name: "标题" })).toHaveValue(
      "Dirty title draft",
    );

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          externalPaneRequest={{ pane: "pullRequests", token: 3 }}
        />
      </I18nProvider>,
    );
    const confirmDialog = await screen.findByRole("dialog");
    await user.click(
      within(confirmDialog).getByRole("button", { name: /放弃|确认|确定/ }),
    );
    expect(
      await screen.findByRole("heading", { name: "Persistent tab PR" }),
    ).toBeInTheDocument();

    // 返回 Issues，修改富文本描述 -> externalPaneRequest 回 issues 弹出确认框，取消保留编辑，确认返回看板
    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(
      await screen.findByRole("button", { name: "Editable backlog issue" }),
    );
    await user.click(await screen.findByRole("button", { name: "编辑" }));
    await setRichTextEditorValue("Edited description body");

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          externalPaneRequest={{ pane: "issues", token: 4 }}
        />
      </I18nProvider>,
    );
    const cancelReturnDialog = await screen.findByRole("dialog");
    await user.click(
      within(cancelReturnDialog).getByRole("button", { name: "取消" }),
    );
    expect(screen.getByRole("textbox", { name: "标题" })).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          externalPaneRequest={{ pane: "issues", token: 5 }}
        />
      </I18nProvider>,
    );
    const confirmReturnDialog = await screen.findByRole("dialog");
    await user.click(
      within(confirmReturnDialog).getByRole("button", {
        name: /放弃|确认|确定/,
      }),
    );
    expect(
      await screen.findByRole("button", { name: "Editable backlog issue" }),
    ).toBeInTheDocument();

    // 保存中（isSaving === true）忽略 externalPaneRequest
    let resolveSave!: (value: IssueBoardRecord) => void;
    updateIssueMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSave = resolve as (value: IssueBoardRecord) => void;
        }),
    );
    await user.click(
      screen.getByRole("button", { name: "Editable backlog issue" }),
    );
    await user.click(await screen.findByRole("button", { name: "编辑" }));
    const savingTitleInput = await screen.findByRole("textbox", {
      name: "标题",
    });
    await user.clear(savingTitleInput);
    await user.type(savingTitleInput, "Saving title");
    await user.click(screen.getByRole("button", { name: "保存" }));

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          externalPaneRequest={{ pane: "pullRequests", token: 6 }}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "标题" })).toBeInTheDocument();

    resolveSave({
      ...backlogIssue,
      title: "Saving title",
    });
    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: /Saving title/ }),
      ).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(
      await screen.findByRole("button", { name: "Saving title" }),
    ).toBeInTheDocument();

    // 新建表单无改动直切 vs 有输入弹窗确认
    await user.click(screen.getByRole("button", { name: "新建 Issue" }));
    expect(
      await screen.findByRole("form", { name: "新建 Issue" }),
    ).toBeInTheDocument();
    rerender(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          externalPaneRequest={{ pane: "pullRequests", token: 7 }}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(
      await screen.findByRole("heading", { name: "Persistent tab PR" }),
    ).toBeInTheDocument();

    // 返回 Issues，新建页输入标题后 externalPaneRequest 弹确认框
    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(await screen.findByRole("button", { name: "新建 Issue" }));
    const createTitleInput = await screen.findByRole("textbox", {
      name: "标题",
    });
    await user.type(createTitleInput, "Unsaved new issue");
    rerender(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          externalPaneRequest={{ pane: "pullRequests", token: 8 }}
        />
      </I18nProvider>,
    );
    const createCancelDialog = await screen.findByRole("dialog");
    await user.click(
      within(createCancelDialog).getByRole("button", { name: "取消" }),
    );
    expect(screen.getByRole("textbox", { name: "标题" })).toHaveValue(
      "Unsaved new issue",
    );

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          externalPaneRequest={{ pane: "pullRequests", token: 9 }}
        />
      </I18nProvider>,
    );
    const createConfirmDialog = await screen.findByRole("dialog");
    await user.click(
      within(createConfirmDialog).getByRole("button", { name: "放弃更改" }),
    );
    expect(
      await screen.findByRole("heading", { name: "Persistent tab PR" }),
    ).toBeInTheDocument();
  });

  it("onCloseToParent 隔离：省略时退回内部看板；传入时新建/只读返回触发回调，只读进编辑点返回先回只读不触发", async () => {
    const user = userEvent.setup();
    const onCloseToParent = vi.fn();

    // 1. 省略 onCloseToParent 时，只读详情点返回回内部看板
    const first = render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} />
      </I18nProvider>,
    );
    await user.click(
      await screen.findByRole("button", { name: "Readonly running issue" }),
    );
    expect(
      await screen.findByRole("region", { name: "Issue 详情" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(
      await screen.findByRole("button", { name: "Readonly running issue" }),
    ).toBeInTheDocument();
    first.unmount();
    resetIssuePageStateCacheForTests();

    // 2. 传入 onCloseToParent：从只读进编辑点返回先回只读（不调用 onCloseToParent），再点只读返回才调用
    const second = render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} onCloseToParent={onCloseToParent} />
      </I18nProvider>,
    );
    await user.click(
      await screen.findByRole("button", { name: "Readonly running issue" }),
    );
    await user.click(
      await screen.findByRole("button", { name: "更多 issue 操作" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "编辑 Issue" }),
    );
    expect(
      await screen.findByRole("textbox", { name: "标题" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(onCloseToParent).not.toHaveBeenCalled();
    expect(
      await screen.findByRole("region", { name: "Issue 详情" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(onCloseToParent).toHaveBeenCalledTimes(1);
    second.unmount();
    resetIssuePageStateCacheForTests();

    // 3. 传入 onCloseToParent 时，新建页点返回直接触发 onCloseToParent
    onCloseToParent.mockClear();
    const third = render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          createRequestToken={1}
          onCloseToParent={onCloseToParent}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("form", { name: "新建 Issue" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(onCloseToParent).toHaveBeenCalledTimes(1);
    third.unmount();
    resetIssuePageStateCacheForTests();

    // 4. 传入 onCloseToParent 时，脏编辑切 PR 不触发 onCloseToParent；脏编辑切回 issues 确认后触发 onCloseToParent
    onCloseToParent.mockClear();
    const fourth = render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          requestedIssue={{ issueId: backlogIssue.id }}
          externalPaneRequest={null}
          onCloseToParent={onCloseToParent}
        />
      </I18nProvider>,
    );
    const fourthDetail = await screen.findByRole("region", {
      name: "Issue 详情",
    });
    await within(fourthDetail).findByRole("heading", {
      name: /Editable backlog issue/,
    });
    await user.click(
      within(fourthDetail).getByRole("button", { name: "编辑" }),
    );
    const editTitle = await screen.findByRole("textbox", { name: "标题" });
    await user.type(editTitle, " modified");
    fourth.rerender(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          requestedIssue={{ issueId: backlogIssue.id }}
          externalPaneRequest={{ pane: "pullRequests", token: 1 }}
          onCloseToParent={onCloseToParent}
        />
      </I18nProvider>,
    );
    const switchDialog = await screen.findByRole("dialog");
    await user.click(
      within(switchDialog).getByRole("button", { name: "放弃更改" }),
    );
    expect(
      await screen.findByRole("heading", { name: "Persistent tab PR" }),
    ).toBeInTheDocument();
    expect(onCloseToParent).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(
      await screen.findByRole("button", { name: "Editable backlog issue" }),
    );
    await user.click(await screen.findByRole("button", { name: "编辑" }));
    const dirtyTitleAgain = await screen.findByRole("textbox", {
      name: "标题",
    });
    await user.type(dirtyTitleAgain, " dirty again");
    fourth.rerender(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          requestedIssue={{ issueId: backlogIssue.id }}
          externalPaneRequest={{ pane: "issues", token: 2 }}
          onCloseToParent={onCloseToParent}
        />
      </I18nProvider>,
    );
    const exitDialog = await screen.findByRole("dialog");
    await user.click(
      within(exitDialog).getByRole("button", { name: "放弃更改" }),
    );
    expect(onCloseToParent).toHaveBeenCalledTimes(1);
    fourth.unmount();
    resetIssuePageStateCacheForTests();

    // 5. 传入 onCloseToParent 时，backlog 详情页点左上角返回直接触发 onCloseToParent
    onCloseToParent.mockClear();
    const fifth = render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          requestedIssue={{ issueId: backlogIssue.id }}
          onCloseToParent={onCloseToParent}
        />
      </I18nProvider>,
    );
    const fifthDetail = await screen.findByRole("region", {
      name: "Issue 详情",
    });
    await within(fifthDetail).findByRole("heading", {
      name: /Editable backlog issue/,
    });
    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(onCloseToParent).toHaveBeenCalledTimes(1);
    fifth.unmount();
    resetIssuePageStateCacheForTests();

    // 6. 从 Session 进入只读详情时返回优先跳转原 Session，不调用 onCloseToParent
    onCloseToParent.mockClear();
    const onOpenAgentsActivity = vi.fn();
    render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          requestedIssue={{
            issueId: runningIssue.id,
            source: "session",
            sessionId: 99,
          }}
          onOpenAgentsActivity={onOpenAgentsActivity}
          onCloseToParent={onCloseToParent}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("region", { name: "Issue 详情" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(onOpenAgentsActivity).toHaveBeenCalledWith(99);
    expect(onCloseToParent).not.toHaveBeenCalled();
  });
});
