import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  getProjectChangeRequest,
  listProjectChangeRequests,
  syncProjectChangeRequests,
  type ChangeRequestDetail,
  type ChangeRequestListResponse,
} from "../../features/issues/change-request-commands";
import { getProjectIssueSourceSettings } from "../../features/settings/issue-source-commands";
import { I18nProvider } from "../../shared/i18n/i18n";
import {
  DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS,
  makeEmptyChangeRequestListResponse,
  makeSingleWindowProjectItem,
} from "./single-window-test-fixtures";
import { toSingleWindowProjectSummary } from "./single-window-types";
import { SingleWindowPrsView } from "./single-window-prs-view";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => vi.fn()),
}));

vi.mock("../../features/issues/change-request-commands", () => ({
  CHANGE_REQUEST_SYNC_CHANGED_EVENT: "change-request-sync-changed",
  getProjectChangeRequest: vi.fn(),
  listProjectChangeRequests: vi.fn(),
  syncProjectChangeRequests: vi.fn(),
}));

vi.mock("../../features/settings/issue-source-commands", () => ({
  getProjectIssueSourceSettings: vi.fn(),
}));

vi.mock("../../features/issues/use-issue-auto-sync", () => ({
  usePageVisible: () => true,
  useIssueAutoSync: () => ({ noteManualResult: vi.fn() }),
}));

vi.mock("../../shared/window/use-window-focus", () => ({
  useWindowFocus: () => true,
}));

const listMock = vi.mocked(listProjectChangeRequests);
const syncMock = vi.mocked(syncProjectChangeRequests);
const getDetailMock = vi.mocked(getProjectChangeRequest);
const getSettingsMock = vi.mocked(getProjectIssueSourceSettings);

const PROJECTS = [
  toSingleWindowProjectSummary(makeSingleWindowProjectItem(1, "alpha")),
  toSingleWindowProjectSummary(makeSingleWindowProjectItem(2, "beta")),
];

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

function renderView(
  props: Partial<React.ComponentProps<typeof SingleWindowPrsView>> = {},
) {
  return render(
    <I18nProvider fixedLocale="zh">
      <SingleWindowPrsView
        projects={PROJECTS}
        projectScope="all"
        onAnchorProject={vi.fn()}
        onRequestAddProject={vi.fn()}
        onOpenIssueInProject={vi.fn()}
        onOpenProjectSettings={vi.fn()}
        {...props}
      />
    </I18nProvider>,
  );
}

describe("SingleWindowPrsView", () => {
  beforeEach(() => {
    listMock.mockReset().mockResolvedValue(makeAggregatedResponse());
    syncMock.mockReset().mockResolvedValue({
      outcome: "synced",
      errorCode: null,
    });
    getDetailMock.mockReset().mockResolvedValue(makeDetail(42));
    getSettingsMock.mockReset().mockResolvedValue({
      ...DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS,
      projectId: 1,
      issueSourceMode: "remote",
    });
  });

  it("无项目时渲染项目添加引导且不请求 CR 列表", async () => {
    renderView({ projects: [] });

    expect(
      screen.getByRole("region", { name: "选择一个项目以继续" }),
    ).toBeInTheDocument();
    await Promise.resolve();
    expect(listMock).not.toHaveBeenCalled();
  });

  it("All 态渲染跨项目聚合列表与项目 chip，空态在 sourceMode=mixed 且 provider=null 时正确展示", async () => {
    renderView({ projectScope: "all" });

    expect(
      screen.getByRole("heading", { name: "Pull Requests" }),
    ).toBeInTheDocument();

    await waitFor(() => {
      expect(listMock).toHaveBeenCalledWith({
        projectId: null,
        filter: "open",
      });
      expect(
        screen.getByRole("heading", { name: "Beta PR feature" }),
      ).toBeInTheDocument();
    });

    const row = document.querySelector(".change-request-row") as HTMLElement;
    expect(within(row).getByText("beta")).toBeInTheDocument();
    expect(row.querySelector(".sw-project-dot")).not.toBeNull();

    listMock.mockResolvedValueOnce({
      rows: [],
      tabCount: 0,
      counts: { open: 0, closed: 0 },
      pullRequestRefs: [],
      lastSyncedAt: null,
      syncError: null,
    });

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /Closed/ }));

    await waitFor(() => {
      expect(screen.getByText("没有关闭的 Pull request")).toBeInTheDocument();
    });
  });

  it("All 态点击行使用 row.projectId 打开详情并隐藏外层顶栏，点关联 Issue 回跳对应项目", async () => {
    const user = userEvent.setup();
    const onOpenIssueInProject = vi.fn();
    renderView({ projectScope: "all", onOpenIssueInProject });

    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: "Beta PR feature" }),
      ).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Beta PR feature" }));

    await waitFor(() => {
      expect(getDetailMock).toHaveBeenCalledWith({
        projectId: 2,
        provider: "github",
        number: 42,
      });
    });

    // 详情打开时隐藏外层 Pull Requests 列表顶栏，避免双重顶栏
    expect(
      screen.queryByRole("heading", { name: "Pull Requests" }),
    ).not.toBeInTheDocument();

    await user.click(
      await screen.findByRole("button", { name: "#305 · Linked" }),
    );
    expect(onOpenIssueInProject).toHaveBeenCalledWith(2, { issueId: 305 });
  });

  it("All 态点击刷新按项目列表顺序调用 syncProjectChangeRequests", async () => {
    const user = userEvent.setup();
    const order: number[] = [];
    syncMock.mockImplementation(async (id) => {
      order.push(id);
      return { outcome: "synced", errorCode: null };
    });

    renderView({ projectScope: "all" });
    await waitFor(() => {
      expect(listMock).toHaveBeenCalled();
    });

    await user.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() => {
      expect(order).toEqual([1, 2]);
    });
  });

  it("单项目范围请求对应 projectId 且无项目 chip，详情打开时隐藏外层顶栏", async () => {
    const user = userEvent.setup();
    listMock.mockResolvedValue({
      ...makeAggregatedResponse(),
      rows: [
        {
          ...makeAggregatedResponse().rows[0],
          projectId: 1,
          title: "Alpha PR feature",
        },
      ],
    });
    renderView({ projectScope: 1 });

    await waitFor(() => {
      expect(getSettingsMock).toHaveBeenCalledWith(1);
      expect(listMock).toHaveBeenCalledWith({
        projectId: 1,
        filter: "open",
      });
      expect(
        screen.getByRole("heading", { name: "Alpha PR feature" }),
      ).toBeInTheDocument();
    });

    const row = document.querySelector(".change-request-row") as HTMLElement;
    expect(row.querySelector(".sw-issue-project-badge")).toBeNull();
    expect(screen.getByRole("button", { name: "刷新" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Alpha PR feature" }));
    await waitFor(() => {
      expect(
        screen.queryByRole("heading", { name: "Pull Requests" }),
      ).not.toBeInTheDocument();
    });
  });

  it("单项目本地模式不展示刷新按钮，外部传入 openDetail 返回时触发 onOpenDetailConsumed", async () => {
    const user = userEvent.setup();
    const onOpenDetailConsumed = vi.fn();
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

    const { rerender } = renderView({
      projectScope: 1,
      openDetail: { projectId: 1, provider: "github", number: 42 },
      onOpenDetailConsumed,
    });

    await waitFor(() => {
      expect(getDetailMock).toHaveBeenCalledWith({
        projectId: 1,
        provider: "github",
        number: 42,
      });
    });

    await user.click(await screen.findByRole("button", { name: /返回/ }));
    expect(onOpenDetailConsumed).toHaveBeenCalledTimes(1);

    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowPrsView
          projects={PROJECTS}
          projectScope={1}
          openDetail={null}
          onOpenDetailConsumed={onOpenDetailConsumed}
          onAnchorProject={vi.fn()}
          onRequestAddProject={vi.fn()}
          onOpenIssueInProject={vi.fn()}
          onOpenProjectSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      screen.queryByRole("button", { name: "刷新" }),
    ).not.toBeInTheDocument();
  });

  it("PRs 视图顶栏具备 data-tauri-drag-region", async () => {
    const { container } = renderView({ projectScope: "all" });

    await waitFor(() => {
      expect(listMock).toHaveBeenCalled();
    });

    const header = container.querySelector(
      ".sw-prs-shell > .issue-surface-header",
    );
    expect(header).not.toBeNull();
    expect(header).toHaveAttribute("data-tauri-drag-region");
  });
});
