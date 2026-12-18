import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { listProjectChangeRequests } from "../../features/issues/change-request-commands";
import { listIssues } from "../../features/issues/issue-commands";
import {
  getIssueSyncStatus,
  ISSUE_SYNC_CHANGED_EVENT,
  syncProjectIssues,
} from "../../features/issues/issue-mirror-commands";
import {
  getProjectIssueSourceSettings,
  type ProjectIssueSourceSettings,
} from "../../features/settings/issue-source-commands";
import { listProjectLabels } from "../../features/settings/settings-commands";
import { PROJECT_LIST_CHANGED_EVENT } from "../../shared/commands/project-management-commands";
import { I18nProvider } from "../../shared/i18n/i18n";
import { SingleWindowIssuesView } from "./single-window-issues-view";
import {
  DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS,
  makeEmptyChangeRequestListResponse,
  makeSingleWindowProjectItem,
} from "./single-window-test-fixtures";
import { toSingleWindowProjectSummary } from "./single-window-types";

const tauriEventMocks = vi.hoisted(() => ({
  listeners: [] as Array<{
    eventName: string;
    callback: (event: { payload: unknown }) => void;
  }>,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    (eventName: string, callback: (event: { payload: unknown }) => void) => {
      const entry = { eventName, callback };
      tauriEventMocks.listeners.push(entry);
      return Promise.resolve(() => {
        const index = tauriEventMocks.listeners.indexOf(entry);
        if (index >= 0) {
          tauriEventMocks.listeners.splice(index, 1);
        }
      });
    },
  ),
}));

vi.mock("../../features/issues/change-request-commands", () => ({
  CHANGE_REQUEST_SYNC_CHANGED_EVENT: "change-request-sync-changed",
  listProjectChangeRequests: vi.fn(),
  syncProjectChangeRequests: vi.fn(),
}));

vi.mock("../../features/issues/change-request-panel", () => ({
  ChangeRequestPanel: () => <div data-testid="mock-pr-panel" />,
}));

vi.mock("../../features/issues/issue-commands", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../features/issues/issue-commands")
    >();
  return {
    ...actual,
    listIssues: vi.fn(),
  };
});

vi.mock("../../features/issues/issue-mirror-commands", () => ({
  ISSUE_SYNC_CHANGED_EVENT: "issue-sync-changed",
  getIssueSyncStatus: vi.fn(),
  syncProjectIssues: vi.fn(),
}));

vi.mock("../../features/settings/issue-source-commands", () => ({
  getProjectIssueSourceSettings: vi.fn(),
  updateProjectIssueSourceSettings: vi.fn(),
}));

vi.mock("../../features/settings/settings-commands", () => ({
  listProjectLabels: vi.fn(),
}));

vi.mock("../../features/issues/use-issue-auto-sync", () => ({
  usePageVisible: () => true,
  useIssueAutoSync: () => ({ noteManualResult: vi.fn() }),
}));

vi.mock("../../shared/window/use-window-focus", () => ({
  useWindowFocus: () => true,
}));

function emitTauriEvent(eventName: string, payload: unknown) {
  for (const listener of [...tauriEventMocks.listeners]) {
    if (listener.eventName === eventName) {
      listener.callback({ payload });
    }
  }
}

function makeSourceSettings(
  projectId: number,
  overrides: Partial<ProjectIssueSourceSettings> = {},
): ProjectIssueSourceSettings {
  return {
    ...DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS,
    projectId,
    issueSourceMode: "local",
    ...overrides,
  };
}

function renderAllIssuesView(
  projects = [
    toSingleWindowProjectSummary(makeSingleWindowProjectItem(1, "Alpha")),
    toSingleWindowProjectSummary(makeSingleWindowProjectItem(2, "Beta")),
  ],
  overrides: Partial<React.ComponentProps<typeof SingleWindowIssuesView>> = {},
) {
  return render(
    <I18nProvider initialLocale="zh">
      <SingleWindowIssuesView
        projects={projects}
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
        {...overrides}
      />
    </I18nProvider>,
  );
}

describe("SingleWindowIssuesView All 视图远端入口与跨项目同步", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tauriEventMocks.listeners.length = 0;
    vi.mocked(listIssues).mockResolvedValue({
      issues: [],
      statusTotals: {
        planning: 0,
        backlog: 0,
        running: 0,
        review: 0,
        blocked: 0,
        completed: 0,
        cancelled: 0,
      },
    });
    vi.mocked(listProjectChangeRequests).mockResolvedValue(
      makeEmptyChangeRequestListResponse(),
    );
    vi.mocked(getIssueSyncStatus).mockResolvedValue({
      lastSyncedAt: null,
      syncError: null,
    });
    vi.mocked(syncProjectIssues).mockResolvedValue({ outcome: "synced" });
    vi.mocked(getProjectIssueSourceSettings).mockImplementation(async (id) =>
      makeSourceSettings(id, { issueSourceMode: "local" }),
    );
    vi.mocked(listProjectLabels).mockResolvedValue({ labels: [] });
  });

  it("All 新建入口过滤 hiddenInAll 项目，且全隐藏时保留添加项目入口", async () => {
    const user = userEvent.setup();
    const onRequestAddProject = vi.fn();
    const projects = [
      toSingleWindowProjectSummary({
        ...makeSingleWindowProjectItem(1, "HiddenOne"),
        hiddenInAll: true,
      }),
      toSingleWindowProjectSummary({
        ...makeSingleWindowProjectItem(2, "VisibleTwo"),
        hiddenInAll: false,
      }),
    ];

    const { rerender } = renderAllIssuesView(projects, { onRequestAddProject });
    await user.click(screen.getByRole("button", { name: "新建 Issue" }));
    const listbox = await screen.findByRole("listbox", {
      name: "选择新建 Issue 的项目",
    });
    expect(
      within(listbox).queryByRole("option", { name: "HiddenOne" }),
    ).not.toBeInTheDocument();
    expect(
      within(listbox).getByRole("option", { name: "VisibleTwo" }),
    ).toBeInTheDocument();

    await user.keyboard("{Escape}");

    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowIssuesView
          projects={[
            toSingleWindowProjectSummary({
              ...makeSingleWindowProjectItem(1, "HiddenOne"),
              hiddenInAll: true,
            }),
          ]}
          projectScope="all"
          issuesDrill={null}
          requestedIssue={null}
          issueCreateRequest={null}
          onAnchorProject={vi.fn()}
          onRequestAddProject={onRequestAddProject}
          onOpenAgentSession={vi.fn()}
          onOpenIssueInProject={vi.fn()}
          onCreateIssueInProject={vi.fn()}
          onExitIssuesDrill={vi.fn()}
          onOpenProjectSettingsLabels={vi.fn()}
          onOpenProjectSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "新建 Issue" }));
    const emptyListbox = await screen.findByRole("listbox", {
      name: "选择新建 Issue 的项目",
    });
    expect(within(emptyListbox).queryByRole("option")).not.toBeInTheDocument();
    await user.click(
      within(emptyListbox).getByRole("button", { name: "添加项目…" }),
    );
    expect(onRequestAddProject).toHaveBeenCalledTimes(1);
  });

  it("纯本地与全隐藏远端项目时不渲染同步工具栏；存在可见 remote/mixed 项目时渲染并仅同步可见远端项目", async () => {
    const user = userEvent.setup();
    const projects = [
      toSingleWindowProjectSummary({
        ...makeSingleWindowProjectItem(1, "VisibleRemote"),
        hiddenInAll: false,
      }),
      toSingleWindowProjectSummary({
        ...makeSingleWindowProjectItem(2, "HiddenRemote"),
        hiddenInAll: true,
      }),
      toSingleWindowProjectSummary({
        ...makeSingleWindowProjectItem(3, "VisibleLocal"),
        hiddenInAll: false,
      }),
    ];

    // 先将可见项目均设为 local（仅隐藏项目 2 为 remote）-> 不应渲染刷新工具栏
    vi.mocked(getProjectIssueSourceSettings).mockImplementation(async (id) =>
      id === 2
        ? makeSourceSettings(id, { issueSourceMode: "remote" })
        : makeSourceSettings(id, { issueSourceMode: "local" }),
    );

    renderAllIssuesView(projects);
    await act(async () => {
      await Promise.resolve();
    });
    expect(getProjectIssueSourceSettings).toHaveBeenCalledWith(1);
    expect(getProjectIssueSourceSettings).toHaveBeenCalledWith(3);
    expect(
      screen.queryByRole("button", { name: "刷新" }),
    ).not.toBeInTheDocument();
    expect(getProjectIssueSourceSettings).not.toHaveBeenCalledWith(2);

    // 收到 PROJECT_LIST_CHANGED_EVENT 后项目 1 切换为 remote -> 应立即显现 IssueSyncToolbar
    vi.mocked(getProjectIssueSourceSettings).mockImplementation(async (id) =>
      id === 1 || id === 2
        ? makeSourceSettings(id, { issueSourceMode: "remote" })
        : makeSourceSettings(id, { issueSourceMode: "local" }),
    );
    vi.mocked(getIssueSyncStatus).mockResolvedValue({
      lastSyncedAt: Date.now(),
      syncError: null,
    });

    act(() => {
      emitTauriEvent(PROJECT_LIST_CHANGED_EVENT, {
        projectId: 1,
        reason: "issue_source_settings",
      });
    });

    const refreshButton = await screen.findByRole("button", { name: "刷新" });
    expect(screen.getByText("已同步 刚刚")).toBeInTheDocument();

    // 点击刷新只同步可见 remote 项目 1，不调用隐藏项目 2 与 local 项目 3
    await user.click(refreshButton);
    await waitFor(() => {
      expect(syncProjectIssues).toHaveBeenCalledTimes(1);
    });
    expect(syncProjectIssues).toHaveBeenCalledWith(1, { fullSync: true });
    expect(syncProjectIssues).not.toHaveBeenCalledWith(2);
    expect(syncProjectIssues).not.toHaveBeenCalledWith(3);

    // 监听 ISSUE_SYNC_CHANGED_EVENT：忽略 local 项目 3，仅响应可见远端项目 1 刷新状态
    vi.mocked(getIssueSyncStatus).mockClear();
    vi.mocked(getIssueSyncStatus).mockResolvedValue({
      lastSyncedAt: null,
      syncError: "offline",
    });

    act(() => {
      emitTauriEvent(ISSUE_SYNC_CHANGED_EVENT, {
        projectId: 3,
        outcome: "synced",
      });
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(getIssueSyncStatus).not.toHaveBeenCalled();

    act(() => {
      emitTauriEvent(ISSUE_SYNC_CHANGED_EVENT, {
        projectId: 1,
        outcome: "cache_failed",
      });
    });
    await waitFor(() => {
      expect(screen.getByText("GitHub 当前离线")).toBeInTheDocument();
    });
  });

  it("切离 Issues Tab 到 Pull requests 后停用跨项目同步配置监听，切回后恢复", async () => {
    const user = userEvent.setup();
    const projects = [
      toSingleWindowProjectSummary({
        ...makeSingleWindowProjectItem(1, "VisibleRemote"),
        hiddenInAll: false,
      }),
    ];
    vi.mocked(getProjectIssueSourceSettings).mockResolvedValue(
      makeSourceSettings(1, { issueSourceMode: "remote" }),
    );
    vi.mocked(getIssueSyncStatus).mockResolvedValue({
      lastSyncedAt: Date.now(),
      syncError: null,
    });

    renderAllIssuesView(projects);
    await waitFor(() => {
      expect(screen.getByText("已同步 刚刚")).toBeInTheDocument();
    });

    // 切到 PR 列表：All Issues 跨项目同步停用，再触发 ISSUE_SYNC_CHANGED_EVENT 不再回读 Issue 同步状态
    await user.click(screen.getByRole("button", { name: /Pull requests/i }));
    vi.mocked(getIssueSyncStatus).mockClear();

    await act(async () => {
      emitTauriEvent(ISSUE_SYNC_CHANGED_EVENT, {
        projectId: 1,
        outcome: "synced",
      });
      await Promise.resolve();
    });
    expect(getIssueSyncStatus).not.toHaveBeenCalled();

    // 返回 Issues 看板后重新拉取配置与同步状态
    await user.click(screen.getByRole("button", { name: "返回" }));
    await waitFor(() => {
      expect(screen.getByText("已同步 刚刚")).toBeInTheDocument();
    });
    expect(getIssueSyncStatus).toHaveBeenCalledWith(1);
  });

  it("单项目态（projectScope = 1）不启用 All 跨项目同步且不为其它项目拉取配置或同步状态", async () => {
    const projects = [
      toSingleWindowProjectSummary({
        ...makeSingleWindowProjectItem(1, "Alpha"),
        hiddenInAll: false,
      }),
      toSingleWindowProjectSummary({
        ...makeSingleWindowProjectItem(2, "Beta"),
        hiddenInAll: false,
      }),
    ];
    vi.mocked(getProjectIssueSourceSettings).mockImplementation(async (id) =>
      makeSourceSettings(id, {
        issueSourceMode: "remote",
        connection: {
          ...DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS.connection,
          provider: "github",
          hostUrl: "https://github.com",
          repoPath: `org/repo-${id}`,
        },
      }),
    );
    vi.mocked(getIssueSyncStatus).mockResolvedValue({
      lastSyncedAt: Date.now(),
      syncError: null,
    });

    renderAllIssuesView(projects, { projectScope: 1, issuesDrill: null });

    expect(
      await screen.findByRole("region", { name: "Issues 看板" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "新建 Issue" }),
    ).toBeInTheDocument();
    expect(await screen.findByText("已同步 刚刚")).toBeInTheDocument();
    await waitFor(() => {
      expect(
        screen.queryByRole("status", { name: "正在加载 issues..." }),
      ).not.toBeInTheDocument();
    });
    expect(screen.queryByText("正在加载 issues...")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("region", { name: "全局 Issues 看板" }),
    ).not.toBeInTheDocument();

    await act(async () => {
      emitTauriEvent(ISSUE_SYNC_CHANGED_EVENT, {
        projectId: 2,
        outcome: "synced",
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(getProjectIssueSourceSettings).toHaveBeenCalledWith(1);
    expect(getIssueSyncStatus).toHaveBeenCalledWith(1);
    expect(getProjectIssueSourceSettings).not.toHaveBeenCalledWith(2);
    expect(getIssueSyncStatus).not.toHaveBeenCalledWith(2);
  });

  it("All 视图下钻单项目（issuesDrill = { projectId: 1 }）不启用 All 跨项目同步也不响应项目 2 的同步事件", async () => {
    const projects = [
      toSingleWindowProjectSummary({
        ...makeSingleWindowProjectItem(1, "Alpha"),
        hiddenInAll: false,
      }),
      toSingleWindowProjectSummary({
        ...makeSingleWindowProjectItem(2, "Beta"),
        hiddenInAll: false,
      }),
    ];
    vi.mocked(getProjectIssueSourceSettings).mockImplementation(async (id) =>
      makeSourceSettings(id, {
        issueSourceMode: "remote",
        connection: {
          ...DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS.connection,
          provider: "github",
          hostUrl: "https://github.com",
          repoPath: `org/repo-${id}`,
        },
      }),
    );
    vi.mocked(getIssueSyncStatus).mockResolvedValue({
      lastSyncedAt: Date.now(),
      syncError: null,
    });

    renderAllIssuesView(projects, {
      projectScope: "all",
      issuesDrill: { projectId: 1 },
    });

    expect(
      await screen.findByRole("region", { name: "Issues 看板" }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(
        screen.queryByRole("status", { name: "正在加载 issues..." }),
      ).not.toBeInTheDocument();
    });
    expect(screen.queryByText("正在加载 issues...")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "新建 Issue" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("region", { name: "全局 Issues 看板" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "刷新" }),
    ).not.toBeInTheDocument();

    await act(async () => {
      emitTauriEvent(ISSUE_SYNC_CHANGED_EVENT, {
        projectId: 2,
        outcome: "cache_failed",
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(getProjectIssueSourceSettings).toHaveBeenCalledWith(1);
    expect(getIssueSyncStatus).toHaveBeenCalledWith(1);
    expect(getProjectIssueSourceSettings).not.toHaveBeenCalledWith(2);
    expect(getIssueSyncStatus).not.toHaveBeenCalledWith(2);
    expect(
      screen.queryByRole("button", { name: "刷新" }),
    ).not.toBeInTheDocument();
  });
});
