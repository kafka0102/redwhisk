import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  getProjectChangeRequest,
  listProjectChangeRequests,
  syncProjectChangeRequests,
  type ChangeRequestDetail,
  type ChangeRequestListResponse,
} from "../../features/issues/change-request-commands";
import {
  getIssueWorktreeStatus,
  getProjectGitBranches,
  listIssues,
  updateIssue,
} from "../../features/issues/issue-commands";
import { getIssueDetail } from "../../features/issues/issue-detail/issue-detail-commands";
import { type IssueBoardRecord } from "../../features/issues/issue-mirror-commands";
import { IssuesActivity } from "../../features/issues/issues-activity";
import {
  issuePageStateCache,
  resetIssuePageStateCacheForTests,
} from "../../features/issues/issues-activity-cache";
import { getProjectIssueSourceSettings } from "../../features/settings/issue-source-commands";
import { PROJECT_LIST_CHANGED_EVENT } from "../../shared/commands/project-management-commands";
import { I18nProvider } from "../../shared/i18n/i18n";
import { makeIssueBoardRecord } from "../../test/issue-fixture";
import { isTauriDragRegionTarget } from "../../test/tauri-drag-region";
import { SingleWindowGlobalIssuesBoard } from "./single-window-global-issues-board";
import { SingleWindowIssuesView } from "./single-window-issues-view";
import {
  DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS,
  makeEmptyAgentProfileListResponse,
  makeEmptyChangeRequestListResponse,
  makeEmptyProjectLabelListResponse,
  makeEmptySavedAgentSkillListResponse,
  makeSingleWindowProjectItem,
} from "./single-window-test-fixtures";
import {
  toSingleWindowProjectSummary,
  type SingleWindowPrimaryView,
  type SingleWindowProjectScope,
} from "./single-window-types";
import { useSingleWindowIssueNavigation } from "./use-single-window-issue-navigation";

const tauriEventMocks = vi.hoisted(() => ({
  listeners: [] as Array<{
    eventName: string;
    callback: (event: { payload: unknown }) => void;
  }>,
  unlisten: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    (eventName: string, callback: (event: { payload: unknown }) => void) => {
      const entry = { eventName, callback };
      tauriEventMocks.listeners.push(entry);
      return Promise.resolve(() => {
        tauriEventMocks.unlisten();
        const index = tauriEventMocks.listeners.indexOf(entry);
        if (index >= 0) {
          tauriEventMocks.listeners.splice(index, 1);
        }
      });
    },
  ),
}));

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => `asset://${path}`,
}));

vi.mock("../../features/issues/change-request-commands", () => ({
  CHANGE_REQUEST_SYNC_CHANGED_EVENT: "change-request-sync-changed",
  getProjectChangeRequest: vi.fn(),
  listProjectChangeRequests: vi.fn(),
  syncProjectChangeRequests: vi.fn(),
}));

vi.mock("../../features/issues/issue-commands", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../features/issues/issue-commands")
    >();
  return {
    ...actual,
    getIssueTimeline: vi.fn(async () => ({ entries: [] })),
    getIssueWorktreeStatus: vi.fn(),
    getProjectGitBranches: vi.fn(),
    listIssues: vi.fn(),
    updateIssue: vi.fn(),
  };
});

vi.mock(
  "../../features/issues/issue-detail/issue-detail-commands",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../features/issues/issue-detail/issue-detail-commands")
      >();
    return {
      ...actual,
      getIssueDetail: vi.fn(),
      refreshIssueRemoteAvailability: vi.fn(async () => null),
    };
  },
);

vi.mock("../../features/issues/issue-mirror-commands", () => ({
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

vi.mock("../../features/settings/issue-source-commands", () => ({
  getProjectIssueSourceSettings: vi.fn(),
  updateProjectIssueSourceSettings: vi.fn(),
}));

vi.mock("../../features/settings/settings-commands", () => ({
  listAgentProfiles: vi.fn(async () => makeEmptyAgentProfileListResponse()),
  listProjectLabels: vi.fn(async () => makeEmptyProjectLabelListResponse()),
  listSavedAgentSkills: vi.fn(async () =>
    makeEmptySavedAgentSkillListResponse(),
  ),
}));

vi.mock("../../features/agents/agent-session-commands", () => ({
  listAgentSessions: vi.fn(async () => ({ sessions: [] })),
}));

vi.mock("../../features/issues/use-issue-auto-sync", () => ({
  usePageVisible: () => true,
  useIssueAutoSync: () => ({ noteManualResult: vi.fn() }),
}));

vi.mock("../../shared/window/use-window-focus", () => ({
  useWindowFocus: () => true,
}));

const listCrMock = vi.mocked(listProjectChangeRequests);
const syncCrMock = vi.mocked(syncProjectChangeRequests);
const getCrDetailMock = vi.mocked(getProjectChangeRequest);
const getSettingsMock = vi.mocked(getProjectIssueSourceSettings);
const listIssuesMock = vi.mocked(listIssues);
const updateIssueMock = vi.mocked(updateIssue);
const getIssueDetailMock = vi.mocked(getIssueDetail);

const PROJECTS = [
  toSingleWindowProjectSummary(makeSingleWindowProjectItem(1, "alpha")),
  toSingleWindowProjectSummary(makeSingleWindowProjectItem(2, "beta")),
];

function makeIssue(
  overrides: Partial<IssueBoardRecord> = {},
): IssueBoardRecord {
  return makeIssueBoardRecord({
    id: 305,
    projectId: 2,
    number: 305,
    title: "Linked issue 305",
    status: "running",
    ...overrides,
  });
}

function makeAggregatedResponse(): ChangeRequestListResponse {
  return makeEmptyChangeRequestListResponse({
    rows: [
      {
        id: 11,
        projectId: 2,
        provider: "github",
        number: 42,
        title: "Beta PR feature",
        url: "https://github.com/acme/beta/pull/42",
        state: "open",
        authorLogin: "alice",
        sourceBranch: "feat/beta",
        targetBranch: "main",
        reviewDecision: null,
        checksOk: 2,
        checksFailed: 0,
        checksPending: 0,
        remoteUpdatedAt: Date.now() - 60_000,
        linkedIssues: [
          { issueId: 305, label: "#305 · Linked", linkKind: "closing" },
        ],
      },
    ],
    tabCount: 1,
    counts: { open: 1, closed: 0 },
    lastSyncedAt: Date.now() - 30_000,
  });
}

function makeDetail(number: number): ChangeRequestDetail {
  return {
    id: 11,
    provider: "github",
    number,
    title: "Beta PR feature",
    url: `https://github.com/acme/beta/pull/${number}`,
    state: "open",
    body: "PR body",
    authorLogin: "alice",
    sourceBranch: "feat/beta",
    targetBranch: "main",
    commitCount: 1,
    additions: 5,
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
    linkedIssues: [
      { issueId: 305, label: "#305 · Linked", linkKind: "closing" },
    ],
    readySupported: false,
    reviewSupported: false,
    supportedMergeMethods: ["merge"],
    sourceBranchDeleted: false,
  };
}

function renderUnifiedView(
  props: Partial<React.ComponentProps<typeof SingleWindowIssuesView>> = {},
) {
  return render(
    <I18nProvider fixedLocale="zh">
      <SingleWindowIssuesView
        projects={PROJECTS}
        projectScope="all"
        issuesDrill={null}
        requestedIssue={null}
        issueCreateRequest={null}
        onAnchorProject={vi.fn()}
        onRequestAddProject={vi.fn()}
        onOpenAgentSession={vi.fn()}
        onOpenIssueInProject={vi.fn()}
        onCreateIssueInProject={vi.fn()}
        onExitIssuesDrill={vi.fn()}
        onOpenProjectSettingsLabels={vi.fn()}
        onOpenProjectSettings={vi.fn()}
        {...props}
      />
    </I18nProvider>,
  );
}

describe("SingleWindowIssuesView PR 图标入口与全宽 PR 列表→独立详情流", () => {
  beforeAll(async () => {
    await import("../../features/issues/issue-detail/issue-editable-page");
    await import("../../features/issues/issue-detail/issue-read-only-page");
    await import("../../features/issues/change-request-detail");
  });

  beforeEach(() => {
    resetIssuePageStateCacheForTests();
    tauriEventMocks.listeners.length = 0;
    tauriEventMocks.unlisten.mockReset();
    listCrMock.mockReset().mockResolvedValue(makeAggregatedResponse());
    syncCrMock.mockReset().mockResolvedValue({
      outcome: "synced",
      errorCode: null,
    });
    getCrDetailMock.mockReset().mockResolvedValue(makeDetail(42));
    getSettingsMock.mockReset().mockResolvedValue({
      ...DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS,
      projectId: 1,
      issueSourceMode: "remote",
    });
    vi.mocked(getProjectGitBranches).mockResolvedValue({
      currentBranch: "main",
      localBranches: ["main"],
    });
    vi.mocked(getIssueWorktreeStatus).mockResolvedValue({
      exists: false,
      branchName: null,
      worktreePath: null,
      isDirty: false,
    } as never);
    listIssuesMock.mockReset().mockResolvedValue({
      issues: [
        makeIssue({
          id: 305,
          projectId: 2,
          number: 305,
          title: "Linked issue 305",
          status: "running",
          source: "remote",
          provider: "github",
          externalNumber: 305,
          pullRequestUrl: "https://github.com/acme/beta/pull/42",
        }),
      ],
      statusTotals: {
        planning: 0,
        backlog: 0,
        running: 1,
        review: 0,
        blocked: 0,
        completed: 0,
        cancelled: 0,
      },
    });
    getIssueDetailMock.mockReset().mockResolvedValue({
      projection: null,
      linkedChangeRequests: [
        {
          provider: "github",
          number: 42,
          title: "Beta PR feature",
          url: "https://github.com/acme/beta/pull/42",
          state: "open",
          checksOk: 2,
          checksFailed: 0,
          checksPending: 0,
          sourceBranch: "feat/beta",
          targetBranch: "main",
        },
      ],
      writebackPending: false,
      writebackError: null,
      unavailableBanner: null,
      links: [],
      availableSources: [],
    });
  });

  it("无项目时渲染项目添加引导且不请求 CR 列表", async () => {
    renderUnifiedView({ projects: [] });

    expect(
      screen.getByRole("region", { name: "选择一个项目以继续" }),
    ).toBeInTheDocument();
    await Promise.resolve();
    expect(listCrMock).not.toHaveBeenCalled();
  });

  it("All 态不再渲染双 Tab，最右侧 PR 图标按钮展示开放计数并进入全宽 PR 列表（含项目 chip 与空态）", async () => {
    const user = userEvent.setup();
    renderUnifiedView({ projectScope: "all" });

    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.getByRole("heading", { name: "Issues" })).toBeInTheDocument();
    const prEntryBtn = await screen.findByRole("button", {
      name: /Pull requests/i,
    });
    await waitFor(() => {
      expect(
        prEntryBtn.querySelector(".issue-board-pr-btn__count"),
      ).toHaveTextContent("1");
    });

    await user.click(prEntryBtn);
    expect(
      screen.getByRole("heading", { name: "Pull Requests" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "返回" })).toHaveTextContent(
      "返回",
    );
    expect(
      await screen.findByRole("heading", { name: "Beta PR feature" }),
    ).toBeInTheDocument();
    expect(listCrMock).toHaveBeenCalledWith({
      projectId: null,
      filter: "open",
    });

    const row = document.querySelector(".change-request-row") as HTMLElement;
    expect(within(row).getByText("beta")).toBeInTheDocument();
    expect(row.querySelector(".sw-project-dot")).not.toBeNull();
    expect(row).toHaveTextContent("#42");
    expect(row).toHaveTextContent("#305");
    expect(row).toHaveTextContent("feat/beta → main");
    expect(row).toHaveTextContent("OPEN");

    listCrMock.mockResolvedValueOnce({
      rows: [],
      tabCount: 0,
      counts: { open: 0, closed: 0 },
      pullRequestRefs: [],
      lastSyncedAt: null,
      syncError: null,
    });

    await user.click(screen.getByRole("button", { name: /Closed/ }));
    expect(
      await screen.findByText("没有关闭的 Pull request"),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();
  });

  it("All 态点击 PR 行进入独立 PR 详情页（无外层列表顶栏），点返回回 PR 列表，再点返回回 Issues，点关联 Issue 切回 Issues", async () => {
    const user = userEvent.setup();
    const onOpenIssueInProject = vi.fn();
    renderUnifiedView({ projectScope: "all", onOpenIssueInProject });

    await user.click(
      await screen.findByRole("button", { name: /Pull requests/i }),
    );
    await user.click(
      await screen.findByRole("button", { name: "Beta PR feature" }),
    );

    expect(await screen.findByRole("tablist")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "#42 · Beta PR feature" }),
    ).toBeInTheDocument();
    expect(getCrDetailMock).toHaveBeenCalledWith({
      projectId: 2,
      provider: "github",
      number: 42,
    });

    expect(
      screen.queryByRole("tab", { name: /^Issues|Pull requests/i }),
    ).toBeNull();
    expect(
      screen.queryByRole("heading", { name: "Pull Requests" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "刷新" }),
    ).not.toBeInTheDocument();

    // 详情页点「返回」：退回 PR 列表并恢复列表顶栏与刷新按钮
    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(
      await screen.findByRole("heading", { name: "Pull Requests" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "刷新" })).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "#42 · Beta PR feature" }),
    ).not.toBeInTheDocument();

    // 重新进入详情，点击关联 Issue 回跳对应项目并退出 PR 视图
    await user.click(screen.getByRole("button", { name: "Beta PR feature" }));
    await user.click(
      await screen.findByRole("button", { name: "#305 · Linked" }),
    );
    expect(onOpenIssueInProject).toHaveBeenCalledWith(2, { issueId: 305 });
    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();
  });

  it("All 态 PR 列表点击刷新按可见项目列表顺序调用 syncProjectChangeRequests", async () => {
    const user = userEvent.setup();
    const order: number[] = [];
    syncCrMock.mockImplementation(async (id) => {
      order.push(id);
      return { outcome: "synced", errorCode: null };
    });

    renderUnifiedView({ projectScope: "all" });
    await user.click(
      await screen.findByRole("button", { name: /Pull requests/i }),
    );
    const refreshButton = await screen.findByRole("button", { name: "刷新" });
    await user.click(refreshButton);

    await waitFor(() => {
      expect(order).toEqual([1, 2]);
    });
  });

  it("单项目范围使用右上角 PR 图标进入全宽 PR 列表（无项目 chip），点行进独立 PR 详情，两级返回回到看板", async () => {
    const user = userEvent.setup();
    listCrMock.mockResolvedValue({
      ...makeAggregatedResponse(),
      rows: [
        {
          ...makeAggregatedResponse().rows[0],
          projectId: 1,
          title: "Alpha PR feature",
        },
      ],
    });
    getCrDetailMock.mockResolvedValueOnce({
      ...makeDetail(42),
      title: "Alpha PR feature",
    });
    renderUnifiedView({ projectScope: 1 });

    expect(screen.queryByRole("tab")).toBeNull();
    const prEntryBtn = await screen.findByRole("button", {
      name: /Pull requests/i,
    });
    await waitFor(() => {
      expect(
        prEntryBtn.querySelector(".issue-board-pr-btn__count"),
      ).toHaveTextContent("1");
    });

    await user.click(prEntryBtn);
    expect(
      await screen.findByRole("heading", { name: "Alpha PR feature" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Pull Requests" }),
    ).toBeInTheDocument();
    expect(getSettingsMock).toHaveBeenCalledWith(1);
    expect(listCrMock).toHaveBeenCalledWith({
      projectId: 1,
      filter: "open",
    });

    const row = document.querySelector(".change-request-row") as HTMLElement;
    expect(row.querySelector(".sw-issue-project-badge")).toBeNull();
    expect(screen.getByRole("button", { name: "刷新" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Alpha PR feature" }));
    expect(
      await screen.findByRole("heading", { name: "#42 · Alpha PR feature" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Pull Requests" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "刷新" }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(
      await screen.findByRole("button", { name: "Alpha PR feature" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "刷新" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(
      await screen.findByRole("region", { name: "Issues 看板" }),
    ).toBeInTheDocument();
  });

  it("单项目本地模式隐藏 PR 计数与刷新按钮，外部传入 prsOpenDetail 命中项目时直达详情并返回触发 onPrOpenDetailConsumed", async () => {
    const user = userEvent.setup();
    const onPrOpenDetailConsumed = vi.fn();
    getSettingsMock.mockResolvedValueOnce({
      ...DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS,
      projectId: 1,
      issueSourceMode: "local",
      issueCreateSource: "local",
      connection: {
        ...DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS.connection,
        provider: null,
        cliInstalled: false,
        cliAuthenticated: false,
        authStatus: "not_forge",
      },
    });

    const { rerender, unmount } = renderUnifiedView({
      projectScope: 1,
      prsOpenDetail: { projectId: 1, provider: "github", number: 42 },
      onPrOpenDetailConsumed,
    });

    expect(await screen.findByRole("tablist")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "#42 · Beta PR feature" }),
    ).toBeInTheDocument();
    expect(getCrDetailMock).toHaveBeenCalledWith({
      projectId: 1,
      provider: "github",
      number: 42,
    });
    expect(
      screen.queryByRole("tab", { name: /^Issues|Pull requests/i }),
    ).toBeNull();

    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(onPrOpenDetailConsumed).toHaveBeenCalledTimes(1);

    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowIssuesView
          projects={PROJECTS}
          projectScope={1}
          issuesDrill={null}
          requestedIssue={null}
          issueCreateRequest={null}
          prsOpenDetail={null}
          onPrOpenDetailConsumed={onPrOpenDetailConsumed}
          onAnchorProject={vi.fn()}
          onRequestAddProject={vi.fn()}
          onOpenAgentSession={vi.fn()}
          onOpenIssueInProject={vi.fn()}
          onCreateIssueInProject={vi.fn()}
          onExitIssuesDrill={vi.fn()}
          onOpenProjectSettingsLabels={vi.fn()}
          onOpenProjectSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      screen.queryByRole("button", { name: "刷新" }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "返回" }));
    const localPrBtn = await screen.findByRole("button", {
      name: /Pull requests/i,
    });
    expect(localPrBtn.querySelector(".issue-board-pr-btn__count")).toBeNull();
    expect(localPrBtn).not.toHaveTextContent("0");
    unmount();

    // 隔离反例：prsOpenDetail 指向项目 2 时，单项目 1 不打开项目 2 的 PR 详情
    resetIssuePageStateCacheForTests();
    getCrDetailMock.mockClear();
    renderUnifiedView({
      projectScope: 1,
      prsOpenDetail: { projectId: 2, provider: "github", number: 42 },
      onPrOpenDetailConsumed: vi.fn(),
    });
    expect(
      await screen.findByRole("region", { name: "Issues 看板" }),
    ).toBeInTheDocument();
    expect(getCrDetailMock).not.toHaveBeenCalled();
  });

  it("All 态顶部统一 IssueBoardHeader 具备 data-tauri-drag-region='deep'，PR 详情页顶栏独立承载拖拽区且无双顶栏", async () => {
    const user = userEvent.setup();
    const { container } = renderUnifiedView({ projectScope: "all" });

    await user.click(
      await screen.findByRole("button", { name: /Pull requests/i }),
    );
    expect(
      await screen.findByRole("heading", { name: "Beta PR feature" }),
    ).toBeInTheDocument();

    const header = container.querySelector(
      ".sw-global-issues-shell > .issue-surface-header",
    )!;
    expect(header).not.toBeNull();
    expect(header).toHaveAttribute("data-tauri-drag-region", "deep");
    expect(isTauriDragRegionTarget(header)).toBe(true);
    expect(
      isTauriDragRegionTarget(screen.getByRole("button", { name: "返回" })),
    ).toBe(false);

    await user.click(screen.getByRole("button", { name: "Beta PR feature" }));
    expect(
      await screen.findByRole("heading", { name: "#42 · Beta PR feature" }),
    ).toBeInTheDocument();

    expect(
      container.querySelector(
        ".sw-global-issues-shell > .issue-surface-header--activity",
      ),
    ).toBeNull();
    const detailHeader = container.querySelector(
      ".sw-global-issues-shell > .issue-page--fullscreen .issue-surface-header--fullscreen",
    )!;
    expect(detailHeader).not.toBeNull();
    expect(detailHeader).toHaveAttribute("data-tauri-drag-region", "deep");
  });

  it("All 态过滤 hiddenInAll 项目的 sync 目标，全隐藏时仍展示空态而非添加引导；收到 project-list-changed 时重载且卸载清理", async () => {
    const user = userEvent.setup();
    const projectsWithHidden = [
      toSingleWindowProjectSummary({
        ...makeSingleWindowProjectItem(1, "alpha"),
        hiddenInAll: false,
      }),
      toSingleWindowProjectSummary({
        ...makeSingleWindowProjectItem(2, "beta-hidden"),
        hiddenInAll: true,
      }),
    ];

    const first = renderUnifiedView({
      projects: projectsWithHidden,
      projectScope: "all",
    });

    await user.click(
      await screen.findByRole("button", { name: /Pull requests/i }),
    );
    await user.click(await screen.findByRole("button", { name: "刷新" }));
    await waitFor(() => {
      expect(syncCrMock).toHaveBeenCalledTimes(1);
    });
    expect(syncCrMock).toHaveBeenCalledWith(1);

    const callsBeforeEvent = listCrMock.mock.calls.length;
    await act(async () => {
      for (const listener of tauriEventMocks.listeners) {
        if (listener.eventName === PROJECT_LIST_CHANGED_EVENT) {
          listener.callback({
            payload: { projectId: 2, reason: "global_visibility_changed" },
          });
        }
      }
    });
    await waitFor(() => {
      expect(listCrMock).toHaveBeenCalledTimes(callsBeforeEvent + 1);
    });

    first.unmount();
    expect(tauriEventMocks.unlisten).toHaveBeenCalled();

    // 全部项目均全局隐藏时（projects.length > 0），不退回项目引导且不触发任何项目同步
    listCrMock.mockClear();
    listCrMock.mockResolvedValueOnce(makeEmptyChangeRequestListResponse());
    syncCrMock.mockClear();
    const allHidden = projectsWithHidden.map((project) => ({
      ...project,
      hiddenInAll: true,
    }));
    renderUnifiedView({ projects: allHidden, projectScope: "all" });

    await user.click(
      await screen.findByRole("button", { name: /Pull requests/i }),
    );
    expect(
      screen.queryByRole("region", { name: "选择一个项目以继续" }),
    ).not.toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "刷新" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "刷新" }));
    expect(syncCrMock).not.toHaveBeenCalled();
  });

  it("隔离边界：切入隐藏单项目正常加载同步；单项目与无项目时不因 project-list-changed 触发重载", async () => {
    const user = userEvent.setup();
    const hiddenProjects = [
      toSingleWindowProjectSummary({
        ...makeSingleWindowProjectItem(2, "beta-hidden"),
        hiddenInAll: true,
      }),
    ];

    // 1) 单项目（即使 hiddenInAll=true）正常请求与同步，且不响应 PROJECT_LIST_CHANGED_EVENT 重载
    const singleView = renderUnifiedView({
      projects: hiddenProjects,
      projectScope: 2,
    });
    await user.click(
      await screen.findByRole("button", { name: /Pull requests/i }),
    );
    expect(
      await screen.findByRole("heading", { name: "Beta PR feature" }),
    ).toBeInTheDocument();
    expect(getSettingsMock).toHaveBeenCalledWith(2);
    expect(listCrMock).toHaveBeenCalledWith({
      projectId: 2,
      filter: "open",
    });

    await user.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() => {
      expect(syncCrMock).toHaveBeenCalledWith(2);
    });

    const listCallsBeforeEvent = listCrMock.mock.calls.length;
    await act(async () => {
      for (const listener of tauriEventMocks.listeners) {
        if (listener.eventName === PROJECT_LIST_CHANGED_EVENT) {
          listener.callback({
            payload: { projectId: 2, reason: "global_visibility_changed" },
          });
        }
      }
    });
    expect(listCrMock).toHaveBeenCalledTimes(listCallsBeforeEvent);
    singleView.unmount();

    // 2) All 态但 projects 为空时，不订阅且不因 PROJECT_LIST_CHANGED_EVENT 触发重载
    listCrMock.mockClear();
    renderUnifiedView({ projects: [], projectScope: "all" });
    await act(async () => {
      for (const listener of tauriEventMocks.listeners) {
        if (listener.eventName === PROJECT_LIST_CHANGED_EVENT) {
          listener.callback({
            payload: { projectId: 1, reason: "created" },
          });
        }
      }
    });
    expect(listCrMock).not.toHaveBeenCalled();
  });

  it("All 态 Issue 只读详情跳转关联 PR 同容器直达 PR 详情，点击关联 Issue 切回 Issue 详情", async () => {
    const user = userEvent.setup();
    const onOpenChangeRequest = vi.fn();
    const onOpenIssueInProject = vi.fn();

    // 1. 若未传外部 onOpenChangeRequest，SingleWindowIssuesView 自行切到 PR 详情
    const { rerender } = renderUnifiedView({
      projectScope: "all",
      issuesDrill: { projectId: 2 },
      requestedIssue: { issueId: 305 },
      onOpenIssueInProject,
    });

    await user.click(await screen.findByRole("button", { name: "应用内查看" }));
    expect(
      await screen.findByRole("heading", { name: "#42 · Beta PR feature" }),
    ).toBeInTheDocument();

    // 2. 从 PR 详情点关联 Issue，退出 PR 视图回到 Issue 详情并触发目标 Issue 打开
    await user.click(
      await screen.findByRole("button", { name: "#305 · Linked" }),
    );
    expect(onOpenIssueInProject).toHaveBeenCalledWith(2, { issueId: 305 });
    expect(
      await screen.findByRole("region", { name: "Issue 详情" }),
    ).toBeInTheDocument();

    // 3. 传入外部 onOpenChangeRequest（工作台路径）：跳 PR 回调并直达详情
    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowIssuesView
          projects={PROJECTS}
          projectScope="all"
          issuesDrill={{ projectId: 2 }}
          requestedIssue={{ issueId: 305 }}
          issueCreateRequest={null}
          onAnchorProject={vi.fn()}
          onRequestAddProject={vi.fn()}
          onOpenAgentSession={vi.fn()}
          onOpenChangeRequest={onOpenChangeRequest}
          onOpenIssueInProject={onOpenIssueInProject}
          onCreateIssueInProject={vi.fn()}
          onExitIssuesDrill={vi.fn()}
          onOpenProjectSettingsLabels={vi.fn()}
          onOpenProjectSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    await user.click(await screen.findByRole("button", { name: "应用内查看" }));
    expect(onOpenChangeRequest).toHaveBeenCalledWith(2, {
      provider: "github",
      number: 42,
    });
  });

  it("All 态已存在外部 prsOpenDetail 时点击详情「返回」消费并回退 PR 列表", async () => {
    const user = userEvent.setup();
    const onPrOpenDetailConsumed = vi.fn();

    renderUnifiedView({
      projectScope: "all",
      prsOpenDetail: { projectId: 2, provider: "github", number: 42 },
      onPrOpenDetailConsumed,
    });

    expect(
      await screen.findByRole("heading", { name: "#42 · Beta PR feature" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(
      await screen.findByRole("button", { name: "Beta PR feature" }),
    ).toBeInTheDocument();
    expect(onPrOpenDetailConsumed).toHaveBeenCalled();
  });

  it("All 态外部 prop 增量更新、projectScope 切换及缺省项目行渲染保持稳定", async () => {
    const user = userEvent.setup();
    const onPrOpenDetailConsumed = vi.fn();

    listCrMock.mockResolvedValue({
      ...makeAggregatedResponse(),
      rows: [
        ...makeAggregatedResponse().rows,
        {
          ...makeAggregatedResponse().rows[0],
          id: 99,
          projectId: 999,
          number: 99,
          title: "Orphan project PR",
        },
      ],
      tabCount: 2,
      counts: { open: 2, closed: 0 },
    });

    const baseProps = {
      projects: PROJECTS,
      projectScope: "all" as const,
      issuesDrill: null,
      requestedIssue: null,
      issueCreateRequest: null,
      prsOpenDetail: null,
      onPrOpenDetailConsumed,
      onAnchorProject: vi.fn(),
      onRequestAddProject: vi.fn(),
      onOpenAgentSession: vi.fn(),
      onOpenIssueInProject: vi.fn(),
      onCreateIssueInProject: vi.fn(),
      onExitIssuesDrill: vi.fn(),
      onOpenProjectSettingsLabels: vi.fn(),
      onOpenProjectSettings: vi.fn(),
    };

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowIssuesView {...baseProps} />
      </I18nProvider>,
    );

    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();

    await user.click(
      await screen.findByRole("button", { name: /Pull requests/i }),
    );
    expect(
      await screen.findByRole("heading", { name: "Orphan project PR" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Beta PR feature" }),
    ).toBeInTheDocument();

    // 挂载后从 null 传入 prsOpenDetail -> 自动打开详情；点返回回 PR 列表并消费，再点返回回全局 Issues 看板
    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowIssuesView
          {...baseProps}
          prsOpenDetail={{ projectId: 2, provider: "github", number: 42 }}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("heading", { name: "#42 · Beta PR feature" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(onPrOpenDetailConsumed).toHaveBeenCalledTimes(1);
    expect(
      await screen.findByRole("heading", { name: "Pull Requests" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();

    // 停留在 PR 列表时外部传入 issuesDrill -> 自动切回 Issues 视图并进入项目详情
    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowIssuesView {...baseProps} prsOpenDetail={null} />
      </I18nProvider>,
    );
    await user.click(
      await screen.findByRole("button", { name: /Pull requests/i }),
    );
    expect(
      await screen.findByRole("heading", { name: "Beta PR feature" }),
    ).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowIssuesView
          {...baseProps}
          issuesDrill={{ projectId: 2 }}
          requestedIssue={{ issueId: 305 }}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("region", { name: "Issue 详情" }),
    ).toBeInTheDocument();

    // scope 切到单项目再切回 All 时复位回 Issues；若切回 All 同时携带 prsOpenDetail 则直达 PR 详情
    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowIssuesView {...baseProps} projectScope={1} />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("region", { name: "Issues 看板" }),
    ).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowIssuesView {...baseProps} projectScope="all" />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowIssuesView {...baseProps} projectScope={1} />
      </I18nProvider>,
    );
    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowIssuesView
          {...baseProps}
          projectScope="all"
          prsOpenDetail={{ projectId: 2, provider: "github", number: 42 }}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("heading", { name: "#42 · Beta PR feature" }),
    ).toBeInTheDocument();

    // 隔离兜底：issuesDrill 或单项目 projectScope 指向已删除项目 ID 时安全回退，不崩溃
    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowIssuesView
          {...baseProps}
          projectScope="all"
          issuesDrill={{ projectId: 999 }}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowIssuesView
          {...baseProps}
          projectScope={999}
          issuesDrill={null}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("region", { name: "Issues 看板" }),
    ).toBeInTheDocument();
  });

  it("单项目态挂起后更新 requestedChangeRequest、点返回消费回列表再返回看板；useSingleWindowIssueNavigation 路由与清缓存正确", async () => {
    const user = userEvent.setup();
    const onPrOpenDetailConsumed = vi.fn();
    const singleProps = {
      projects: PROJECTS,
      projectScope: 1 as const,
      issuesDrill: null,
      requestedIssue: null,
      issueCreateRequest: null,
      prsOpenDetail: null as {
        projectId: number;
        provider: string;
        number: number;
      } | null,
      onPrOpenDetailConsumed,
      onAnchorProject: vi.fn(),
      onRequestAddProject: vi.fn(),
      onOpenAgentSession: vi.fn(),
      onOpenIssueInProject: vi.fn(),
      onCreateIssueInProject: vi.fn(),
      onExitIssuesDrill: vi.fn(),
      onOpenProjectSettingsLabels: vi.fn(),
      onOpenProjectSettings: vi.fn(),
    };

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowIssuesView {...singleProps} />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("region", { name: "Issues 看板" }),
    ).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowIssuesView
          {...singleProps}
          prsOpenDetail={{ projectId: 1, provider: "github", number: 42 }}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("heading", { name: "#42 · Beta PR feature" }),
    ).toBeInTheDocument();

    // PR 详情点「返回」 -> 关闭 PR 详情回 PR 列表并消费
    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(
      await screen.findByRole("button", { name: "Beta PR feature" }),
    ).toBeInTheDocument();
    expect(onPrOpenDetailConsumed).toHaveBeenCalledTimes(1);

    // 再打开新 PR 详情后，连续点两次「返回」回到 Issues 看板并消费
    getCrDetailMock.mockResolvedValueOnce(makeDetail(43));
    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowIssuesView
          {...singleProps}
          prsOpenDetail={{ projectId: 1, provider: "github", number: 43 }}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("heading", { name: "#43 · Beta PR feature" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(onPrOpenDetailConsumed).toHaveBeenCalledTimes(2);
    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(
      await screen.findByRole("region", { name: "Issues 看板" }),
    ).toBeInTheDocument();

    // renderHook 锁定 useSingleWindowIssueNavigation.openChangeRequestInProject
    const projectScopeRef = { current: 1 as SingleWindowProjectScope };
    const setProjectScope = vi.fn();
    const setActiveView = vi.fn();
    issuePageStateCache.set(1, {
      dialogMode: "create",
      form: { title: "x", description: "", attachments: [], labelIds: [] },
      previousSelectedIssueId: null,
      selectedIssueId: null,
      isReadOnlyEditRequested: false,
      issueSnapshot: null,
    });
    issuePageStateCache.set(2, {
      dialogMode: "create",
      form: { title: "y", description: "", attachments: [], labelIds: [] },
      previousSelectedIssueId: null,
      selectedIssueId: null,
      isReadOnlyEditRequested: false,
      issueSnapshot: null,
    });

    const { result } = renderHook(() =>
      useSingleWindowIssueNavigation({
        projectScopeRef,
        workspaceProjectId: 1,
        setProjectScope: setProjectScope as React.Dispatch<
          React.SetStateAction<SingleWindowProjectScope>
        >,
        onTouchProjectMru: vi.fn(),
        setActiveView: setActiveView as React.Dispatch<
          React.SetStateAction<SingleWindowPrimaryView>
        >,
      }),
    );

    // 同单项目 1 跳 PR 保持 scope=1、清缓存 1、切至 issues 视图
    act(() => {
      result.current.openChangeRequestInProject(1, {
        provider: "github",
        number: 51,
      });
    });
    expect(issuePageStateCache.has(1)).toBe(false);
    expect(setProjectScope).not.toHaveBeenCalled();
    expect(setActiveView).toHaveBeenCalledWith("issues");
    expect(result.current.prsOpenDetail).toEqual({
      projectId: 1,
      provider: "github",
      number: 51,
    });

    // 跨项目 2 跳 PR 切回 all、清缓存 2、切至 issues 视图
    act(() => {
      result.current.openChangeRequestInProject(2, {
        provider: "github",
        number: 52,
      });
    });
    expect(issuePageStateCache.has(2)).toBe(false);
    expect(setProjectScope).toHaveBeenCalledWith("all");
    expect(projectScopeRef.current).toBe("all");
    expect(result.current.prsOpenDetail).toEqual({
      projectId: 2,
      provider: "github",
      number: 52,
    });
  });

  it("All 态下钻单项目详情点返回直接回全局看板；保存中忽略外层切页请求", async () => {
    const user = userEvent.setup();
    const onExitIssuesDrill = vi.fn();

    const first = renderUnifiedView({
      projectScope: "all",
      issuesDrill: { projectId: 2 },
      requestedIssue: { issueId: 305 },
      onExitIssuesDrill,
    });

    expect(
      await screen.findByRole("region", { name: "Issue 详情" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(onExitIssuesDrill).toHaveBeenCalledTimes(1);
    first.unmount();

    // 隔离锁定 IssuesActivity.externalPaneRequest 在 isSaving=true 时忽略切换，保存完成后正常生效
    resetIssuePageStateCacheForTests();
    listIssuesMock.mockResolvedValue({
      issues: [
        makeIssue({
          id: 401,
          projectId: 1,
          number: 401,
          title: "Editable backlog",
          status: "backlog",
          source: "local",
        }),
      ],
      statusTotals: {
        planning: 0,
        backlog: 1,
        running: 0,
        review: 0,
        blocked: 0,
        completed: 0,
        cancelled: 0,
      },
    });
    let resolveUpdate!: (issue: IssueBoardRecord) => void;
    updateIssueMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveUpdate = resolve as (issue: IssueBoardRecord) => void;
        }),
    );

    const onExternalPaneApplied = vi.fn();
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          hideBoardHeader
          onCloseToParent={vi.fn()}
          externalPaneRequest={null}
          onExternalPaneApplied={onExternalPaneApplied}
        />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "Editable backlog" }),
    );
    await user.click(await screen.findByRole("button", { name: "编辑" }));
    const titleInput = (await screen.findByLabelText(
      "标题",
    )) as HTMLInputElement;
    await user.clear(titleInput);
    await user.type(titleInput, "Saving backlog");
    await user.click(screen.getByRole("button", { name: "保存" }));

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          hideBoardHeader
          onCloseToParent={vi.fn()}
          externalPaneRequest={{ pane: "pullRequests", token: 1 }}
          onExternalPaneApplied={onExternalPaneApplied}
        />
      </I18nProvider>,
    );
    expect(onExternalPaneApplied).not.toHaveBeenCalled();

    await act(async () => {
      resolveUpdate(
        makeIssue({
          id: 401,
          projectId: 1,
          number: 401,
          title: "Saving backlog",
          status: "backlog",
          source: "local",
        }),
      );
    });
    const detail = await screen.findByRole("region", { name: "Issue 详情" });
    expect(
      within(detail).getByRole("heading", { name: /Saving backlog/ }),
    ).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          hideBoardHeader
          onCloseToParent={vi.fn()}
          externalPaneRequest={{ pane: "pullRequests", token: 2 }}
          onExternalPaneApplied={onExternalPaneApplied}
        />
      </I18nProvider>,
    );
    await waitFor(() => {
      expect(onExternalPaneApplied).toHaveBeenCalledWith("pullRequests");
    });
  });

  it("SingleWindowGlobalIssuesBoard 回调真实聚合总数，All 态顶部 Issues Tab 同步渲染真实聚合总数（省略 onIssueCountChange 不崩溃）", async () => {
    const user = userEvent.setup();
    listIssuesMock.mockResolvedValue({
      issues: [
        makeIssue({
          id: 501,
          projectId: 1,
          number: 501,
          title: "Alpha 待办",
          status: "backlog",
        }),
        makeIssue({
          id: 502,
          projectId: 2,
          number: 502,
          title: "Beta 进行中",
          status: "running",
        }),
      ],
      statusTotals: {
        planning: 0,
        backlog: 2,
        running: 3,
        review: 1,
        blocked: 0,
        completed: 4,
        cancelled: 0,
      },
    });

    // 1. SingleWindowGlobalIssuesBoard 省略 onIssueCountChange 正常渲染；传入时回调 statusTotals 累加总计 10（不等于 issues.length=2）
    const omittedView = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowGlobalIssuesBoard
          projects={PROJECTS}
          onOpenIssue={vi.fn()}
          onCreateIssueInProject={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("button", { name: "Alpha 待办" }),
    ).toBeInTheDocument();
    omittedView.unmount();

    const onIssueCountChange = vi.fn();
    const boardView = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowGlobalIssuesBoard
          projects={PROJECTS}
          onIssueCountChange={onIssueCountChange}
          onOpenIssue={vi.fn()}
          onCreateIssueInProject={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Alpha 待办" }),
      ).toBeInTheDocument();
      expect(onIssueCountChange).toHaveBeenLastCalledWith(10);
    });
    boardView.unmount();

    // 2. SingleWindowIssuesView All 态顶部 Issues 标题渲染真实聚合总数 10，切至 PR 列表后再返回仍保留该计数
    renderUnifiedView({ projectScope: "all" });
    expect(screen.queryByRole("tab")).toBeNull();
    const header = document.querySelector(
      ".sw-global-issues-shell > .issue-surface-header",
    ) as HTMLElement;
    await waitFor(() => {
      expect(header.querySelector(".issue-board-tab__count")).toHaveTextContent(
        "10",
      );
    });

    await user.click(screen.getByRole("button", { name: /Pull requests/i }));
    expect(
      await screen.findByRole("heading", { name: "Beta PR feature" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(
      await screen.findByRole("button", { name: "Alpha 待办" }),
    ).toBeInTheDocument();
    expect(
      document
        .querySelector(".sw-global-issues-shell > .issue-surface-header")
        ?.querySelector(".issue-board-tab__count"),
    ).toHaveTextContent("10");
  });
});
