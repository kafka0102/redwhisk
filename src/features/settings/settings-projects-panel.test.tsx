import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ProjectSummary } from "../../app/app";
import { I18nProvider } from "../../shared/i18n/i18n";
import {
  deleteProject,
  removeProjectFromList,
  setProjectGlobalVisibility,
  setProjectPinned,
} from "../../shared/commands/project-management-commands";
import { SettingsProjectsPanel } from "./settings-projects-panel";

type ProjectRecord = Awaited<ReturnType<typeof setProjectGlobalVisibility>>;

vi.mock("../../shared/commands/project-management-commands", () => ({
  setProjectGlobalVisibility: vi.fn(),
  setProjectPinned: vi.fn(),
  removeProjectFromList: vi.fn(),
  deleteProject: vi.fn(),
}));

const setProjectGlobalVisibilityMock = vi.mocked(setProjectGlobalVisibility);
const setProjectPinnedMock = vi.mocked(setProjectPinned);
const removeProjectFromListMock = vi.mocked(removeProjectFromList);
const deleteProjectMock = vi.mocked(deleteProject);

function makeProject(overrides: Partial<ProjectSummary> = {}): ProjectSummary {
  return {
    id: 1,
    name: "Alpha",
    path: "/repo/alpha",
    worktreeLocation: "repo_sibling",
    worktreeSetupCommand: "",
    recentOpenedAt: "Today",
    status: "available",
    hasOpenWindow: false,
    hiddenInAll: false,
    pinnedAt: null,
    lastIssueActivityAt: null,
    createdAt: 1000,
    codeWorkspaces: [],
    ...overrides,
  };
}

function makeProjectRecord(
  overrides: Partial<ProjectRecord> = {},
): ProjectRecord {
  return {
    id: 1,
    name: "Alpha",
    repoPath: "/repo/alpha",
    worktreeLocation: "repo_sibling",
    worktreeSetupCommand: "",
    completionAction: "merge_to_base",
    prTarget: "issue_base",
    prDraft: false,
    confirmCompletionAction: true,
    createdAt: 1000,
    lastOpenedAt: 2000,
    hiddenInAll: false,
    pinnedAt: null,
    lastIssueActivityAt: null,
    codeWorkspaces: [],
    ...overrides,
  };
}

function renderPanel(
  projects: ProjectSummary[],
  callbacks: {
    onProjectUpdated?: (project: ProjectSummary) => void;
    onProjectRemoved?: (projectId: number) => void;
    onOpenProjectGeneral?: (projectId: number) => void;
  } = {},
) {
  return render(
    <I18nProvider fixedLocale="zh">
      <SettingsProjectsPanel
        projects={projects}
        onProjectUpdated={callbacks.onProjectUpdated}
        onProjectRemoved={callbacks.onProjectRemoved}
        onOpenProjectGeneral={callbacks.onOpenProjectGeneral ?? vi.fn()}
      />
    </I18nProvider>,
  );
}

describe("SettingsProjectsPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("进入页快照将 hiddenInAll 项目沉底并渲染分割线，且当前页切换隐藏保持原地不跳动，重新挂载后沉底", async () => {
    const user = userEvent.setup();
    const initialProjects = [
      makeProject({
        id: 1,
        name: "Hidden One",
        path: "/repo/h1",
        hiddenInAll: true,
        createdAt: 3000,
      }),
      makeProject({
        id: 2,
        name: "Visible One",
        path: "/repo/v1",
        hiddenInAll: false,
        createdAt: 4000,
      }),
      makeProject({
        id: 3,
        name: "Visible Two",
        path: "/repo/v2",
        hiddenInAll: false,
        createdAt: 1000,
      }),
    ];

    setProjectGlobalVisibilityMock.mockResolvedValue(
      makeProjectRecord({
        id: 2,
        name: "Visible One",
        repoPath: "/repo/v1",
        hiddenInAll: true,
        createdAt: 4000,
      }),
    );

    const onProjectUpdated = vi.fn();
    const { rerender, unmount } = render(
      <I18nProvider fixedLocale="zh">
        <SettingsProjectsPanel
          projects={initialProjects}
          onProjectUpdated={onProjectUpdated}
          onOpenProjectGeneral={vi.fn()}
        />
      </I18nProvider>,
    );

    const rows = screen.getAllByRole("row").slice(1);
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("Visible One"),
      expect.stringContaining("Visible Two"),
      expect.stringContaining("Hidden One"),
    ]);
    expect(rows[0].className).not.toContain(
      "settings-projects-table__row--hidden",
    );
    expect(rows[0].className).not.toContain(
      "settings-projects-table__row--hidden-divider",
    );
    expect(rows[2].className).toContain("settings-projects-table__row--hidden");
    expect(rows[2].className).toContain(
      "settings-projects-table__row--hidden-divider",
    );

    const toggle = within(rows[0]).getByRole("switch");
    expect(toggle).toHaveAttribute("aria-checked", "true");
    await user.click(toggle);

    expect(setProjectGlobalVisibilityMock).toHaveBeenCalledWith({
      projectId: 2,
      hiddenInAll: true,
    });
    expect(onProjectUpdated).toHaveBeenCalledTimes(1);

    const updatedProjects = [
      initialProjects[0],
      makeProject({
        id: 2,
        name: "Visible One",
        path: "/repo/v1",
        hiddenInAll: true,
        createdAt: 4000,
      }),
      initialProjects[2],
    ];
    rerender(
      <I18nProvider fixedLocale="zh">
        <SettingsProjectsPanel
          projects={updatedProjects}
          onProjectUpdated={onProjectUpdated}
          onOpenProjectGeneral={vi.fn()}
        />
      </I18nProvider>,
    );

    const rowsAfterToggle = screen.getAllByRole("row").slice(1);
    expect(rowsAfterToggle[0].textContent).toContain("Visible One");
    expect(within(rowsAfterToggle[0]).getByRole("switch")).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(
      within(rowsAfterToggle[0]).getByText("全局隐藏"),
    ).toBeInTheDocument();

    unmount();

    renderPanel(updatedProjects);
    const rowsAfterRemount = screen.getAllByRole("row").slice(1);
    expect(rowsAfterRemount.map((row) => row.textContent)).toEqual([
      expect.stringContaining("Visible Two"),
      expect.stringContaining("Visible One"),
      expect.stringContaining("Hidden One"),
    ]);
    expect(rowsAfterRemount[1].className).toContain(
      "settings-projects-table__row--hidden-divider",
    );
    expect(rowsAfterRemount[2].className).not.toContain(
      "settings-projects-table__row--hidden-divider",
    );
  });

  it("所有项目在进入时均已隐藏时，首行不附加沉底分隔线", () => {
    renderPanel([
      makeProject({ id: 1, name: "Hidden A", hiddenInAll: true }),
      makeProject({ id: 2, name: "Hidden B", hiddenInAll: true }),
    ]);

    const rows = screen.getAllByRole("row").slice(1);
    expect(rows[0].className).not.toContain(
      "settings-projects-table__row--hidden-divider",
    );
    expect(rows[1].className).not.toContain(
      "settings-projects-table__row--hidden-divider",
    );
  });

  it("筛选分段展示实时计数（5 个项目含 2 个隐藏）并可切换全部/全局展示/全局隐藏", async () => {
    const user = userEvent.setup();
    const projects = [
      makeProject({ id: 1, name: "V1", path: "/r/1", hiddenInAll: false }),
      makeProject({ id: 2, name: "V2", path: "/r/2", hiddenInAll: false }),
      makeProject({ id: 3, name: "V3", path: "/r/3", hiddenInAll: false }),
      makeProject({ id: 4, name: "H1", path: "/r/4", hiddenInAll: true }),
      makeProject({ id: 5, name: "H2", path: "/r/5", hiddenInAll: true }),
    ];

    renderPanel(projects);

    const allButton = screen.getByRole("button", { name: "全部 (5)" });
    const visibleButton = screen.getByRole("button", { name: "全局展示 (3)" });
    const hiddenButton = screen.getByRole("button", { name: "全局隐藏 (2)" });
    expect(allButton).toHaveAttribute("aria-pressed", "true");

    await user.click(visibleButton);
    expect(visibleButton).toHaveAttribute("aria-pressed", "true");
    expect(screen.getAllByRole("row").slice(1)).toHaveLength(3);
    expect(screen.queryByText("H1")).toBeNull();

    await user.click(hiddenButton);
    expect(hiddenButton).toHaveAttribute("aria-pressed", "true");
    const hiddenRows = screen.getAllByRole("row").slice(1);
    expect(hiddenRows).toHaveLength(2);
    expect(hiddenRows[0].className).not.toContain(
      "settings-projects-table__row--hidden-divider",
    );

    await user.click(allButton);
    expect(screen.getAllByRole("row").slice(1)).toHaveLength(5);
  });

  it("搜索框独立按项目名称或按仓库路径大小写不敏感匹配，并区分无项目与无匹配空态", async () => {
    const user = userEvent.setup();
    const { unmount } = renderPanel([]);

    expect(screen.getByText("暂无项目")).toBeInTheDocument();
    expect(screen.queryByText("没有匹配的项目")).toBeNull();
    unmount();

    renderPanel([
      makeProject({
        id: 1,
        name: "Phoenix",
        path: "/repos/frontend-only",
      }),
      makeProject({
        id: 2,
        name: "Backend",
        path: "/repos/rust-core-service",
      }),
    ]);

    const searchInput = screen.getByRole("searchbox");

    // 仅命中项目名（路径不含 phoenix）
    await user.type(searchInput, "PHOENIX");
    expect(screen.getAllByRole("row").slice(1)).toHaveLength(1);
    expect(screen.getByText("Phoenix")).toBeInTheDocument();

    // 仅命中路径（名称不含 rust-core）
    await user.clear(searchInput);
    await user.type(searchInput, "RUST-CORE");
    expect(screen.getAllByRole("row").slice(1)).toHaveLength(1);
    expect(screen.getByText("Backend")).toBeInTheDocument();

    // 无匹配空态
    await user.clear(searchInput);
    await user.type(searchInput, "nonexistent-keyword");
    expect(screen.getByText("没有匹配的项目")).toBeInTheDocument();
    expect(screen.queryByText("暂无项目")).toBeNull();
  });

  it("渲染置顶/全局隐藏/路径不可用角标与最近 Issue 活动相对时间或占位符", () => {
    const recentMs = Date.now() - 5 * 60 * 1000;
    renderPanel([
      makeProject({
        id: 1,
        name: "Pinned Missing",
        path: "/repo/missing",
        pinnedAt: 1000,
        hiddenInAll: true,
        status: "missing",
        lastIssueActivityAt: recentMs,
      }),
      makeProject({
        id: 2,
        name: "Plain Project",
        path: "/repo/plain",
        pinnedAt: null,
        hiddenInAll: false,
        status: "available",
        lastIssueActivityAt: null,
      }),
      makeProject({
        id: 3,
        name: "Zero Activity",
        path: "/repo/zero",
        pinnedAt: null,
        hiddenInAll: false,
        status: "available",
        lastIssueActivityAt: 0,
      }),
      makeProject({
        id: 4,
        name: "NaN Activity",
        path: "/repo/nan",
        pinnedAt: null,
        hiddenInAll: false,
        status: "available",
        lastIssueActivityAt: Number.NaN,
      }),
      makeProject({
        id: 5,
        name: "Infinity Activity",
        path: "/repo/infinity",
        pinnedAt: null,
        hiddenInAll: false,
        status: "available",
        lastIssueActivityAt: Number.POSITIVE_INFINITY,
      }),
    ]);

    const rows = screen.getAllByRole("row").slice(1);
    const missingRow = rows.find((r) =>
      r.textContent?.includes("Pinned Missing"),
    )!;
    const plainRow = rows.find((r) =>
      r.textContent?.includes("Plain Project"),
    )!;
    const zeroRow = rows.find((r) => r.textContent?.includes("Zero Activity"))!;
    const nanRow = rows.find((r) => r.textContent?.includes("NaN Activity"))!;
    const infinityRow = rows.find((r) =>
      r.textContent?.includes("Infinity Activity"),
    )!;

    expect(within(missingRow).getByText("置顶")).toBeInTheDocument();
    expect(within(missingRow).getByText("全局隐藏")).toBeInTheDocument();
    expect(within(missingRow).getByText("隐藏")).toBeInTheDocument();
    expect(within(missingRow).getByText("路径不可用")).toBeInTheDocument();
    expect(within(missingRow).getByText("5 分钟前")).toBeInTheDocument();

    expect(within(plainRow).queryByText("全局隐藏")).toBeNull();
    expect(within(plainRow).getByText("展示")).toBeInTheDocument();
    expect(within(plainRow).queryByText("路径不可用")).toBeNull();
    expect(within(plainRow).getByText("—")).toBeInTheDocument();
    expect(within(zeroRow).getByText("—")).toBeInTheDocument();
    expect(within(nanRow).getByText("—")).toBeInTheDocument();
    expect(within(infinityRow).getByText("—")).toBeInTheDocument();
  });

  it("切换全局视角展示在省略 onProjectUpdated 时仍原地更新状态，保留 status 与 hasOpenWindow，并在失败或并发时防护", async () => {
    const user = userEvent.setup();
    let resolveVisibility!: (value: ProjectRecord) => void;
    setProjectGlobalVisibilityMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveVisibility = resolve;
        }),
    );

    const { unmount } = renderPanel([
      makeProject({
        id: 7,
        name: "Solo",
        path: "/repo/solo",
        status: "missing",
        hasOpenWindow: false,
        hiddenInAll: false,
      }),
    ]);

    const row = screen.getAllByRole("row").slice(1)[0];
    const toggle = within(row).getByRole("switch");
    const pinButton = within(row).getByRole("button", { name: "置顶" });
    const removeButton = within(row).getByRole("button", { name: "移除" });
    expect(pinButton).toBeEnabled();
    expect(removeButton).toBeEnabled();
    expect(removeButton).not.toHaveAttribute("title");

    await user.click(toggle);

    // 并发请求在途时禁用同行的 Switch、置顶与移除按钮（即使 hasOpenWindow 为 false）
    expect(toggle).toHaveAttribute("aria-disabled", "true");
    expect(pinButton).toBeDisabled();
    expect(removeButton).toBeDisabled();
    expect(removeButton).not.toHaveAttribute("title");
    await user.click(toggle);
    expect(setProjectGlobalVisibilityMock).toHaveBeenCalledTimes(1);

    resolveVisibility(
      makeProjectRecord({
        id: 7,
        name: "Solo",
        repoPath: "/repo/solo",
        hiddenInAll: true,
      }),
    );

    await waitFor(() => {
      expect(toggle).not.toHaveAttribute("aria-disabled", "true");
      expect(toggle).toHaveAttribute("aria-checked", "false");
    });
    expect(pinButton).toBeEnabled();
    expect(removeButton).toBeEnabled();
    expect(within(row).getByText("全局隐藏")).toBeInTheDocument();
    expect(within(row).getByText("路径不可用")).toBeInTheDocument();
    unmount();

    // 传入 onProjectUpdated 验证字段保留，以及失败分支
    const onProjectUpdated = vi.fn();
    setProjectGlobalVisibilityMock
      .mockResolvedValueOnce(
        makeProjectRecord({
          id: 8,
          name: "Preserve Fields",
          repoPath: "/repo/preserve-new",
          hiddenInAll: false,
          pinnedAt: 555,
          lastIssueActivityAt: 666,
          createdAt: 777,
        }),
      )
      .mockRejectedValueOnce({
        code: "PROJECT_NOT_FOUND",
        message: "项目不存在",
      });

    renderPanel(
      [
        makeProject({
          id: 8,
          name: "Preserve Fields",
          path: "/repo/preserve",
          status: "missing",
          hasOpenWindow: true,
          hiddenInAll: true,
        }),
      ],
      { onProjectUpdated },
    );

    const switchEl = screen.getByRole("switch");
    await user.click(switchEl);
    expect(setProjectGlobalVisibilityMock).toHaveBeenCalledWith({
      projectId: 8,
      hiddenInAll: false,
    });
    expect(onProjectUpdated).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 8,
        path: "/repo/preserve-new",
        status: "missing",
        hasOpenWindow: true,
        hiddenInAll: false,
        pinnedAt: 555,
        lastIssueActivityAt: 666,
        createdAt: 777,
      }),
    );
    expect(screen.getByRole("button", { name: "移除" })).toBeDisabled();

    await user.click(switchEl);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Project 不存在。",
    );
    expect(onProjectUpdated).toHaveBeenCalledTimes(1);
    expect(switchEl).toHaveAttribute("aria-checked", "true");
  });

  it("支持置顶与取消置顶、失败错误提示及点击常规设置跳转", async () => {
    const user = userEvent.setup();
    const onOpenProjectGeneral = vi.fn();
    const onProjectUpdated = vi.fn();

    setProjectPinnedMock
      .mockResolvedValueOnce(
        makeProjectRecord({
          id: 2,
          name: "IdleProj",
          repoPath: "/repo/idle",
          pinnedAt: 9999,
        }),
      )
      .mockResolvedValueOnce(
        makeProjectRecord({
          id: 2,
          name: "IdleProj",
          repoPath: "/repo/idle",
          pinnedAt: null,
        }),
      )
      .mockRejectedValueOnce({
        code: "INTERNAL",
        message: "置顶失败",
      });

    renderPanel(
      [makeProject({ id: 2, name: "IdleProj", path: "/repo/idle" })],
      {
        onOpenProjectGeneral,
        onProjectUpdated,
      },
    );

    await user.click(screen.getByRole("button", { name: "置顶" }));
    expect(setProjectPinnedMock).toHaveBeenNthCalledWith(1, {
      projectId: 2,
      pinned: true,
    });
    expect(onProjectUpdated).toHaveBeenCalledTimes(1);

    const unpinBtn = screen.getByRole("button", { name: "已置顶" });
    expect(unpinBtn).toHaveAttribute("aria-pressed", "true");
    await user.click(unpinBtn);
    expect(setProjectPinnedMock).toHaveBeenNthCalledWith(2, {
      projectId: 2,
      pinned: false,
    });
    expect(onProjectUpdated).toHaveBeenCalledTimes(2);

    await user.click(screen.getByRole("button", { name: "置顶" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("置顶失败");
    expect(onProjectUpdated).toHaveBeenCalledTimes(2);

    await user.click(screen.getByRole("button", { name: "常规设置" }));
    expect(onOpenProjectGeneral).toHaveBeenCalledWith(2);
  });

  it("hasOpenWindow 为 true 时禁用移除按钮并展示提示原因", () => {
    renderPanel([makeProject({ id: 1, name: "OpenWin", hasOpenWindow: true })]);

    const removeButton = screen.getByRole("button", { name: "移除" });
    expect(removeButton).toBeDisabled();
    expect(removeButton).toHaveAttribute(
      "title",
      "该项目正在其他窗口中打开，请先关闭对应窗口后再移除",
    );
  });

  it("hasOpenWindow 为 false 时打开统一移除弹窗，分别验证仅从列表移除、彻底删除历史、错误保留弹窗及省略 onProjectRemoved", async () => {
    const user = userEvent.setup();
    const onProjectRemoved = vi.fn();

    removeProjectFromListMock
      .mockRejectedValueOnce({
        code: "PROJECT_VALIDATION_FAILED",
        reason: "projectRunningTurnActive",
        message: "Project has active running turn",
      })
      .mockResolvedValueOnce(undefined);
    deleteProjectMock.mockResolvedValueOnce(undefined);

    const { unmount } = renderPanel(
      [
        makeProject({ id: 1, name: "First Proj", hasOpenWindow: false }),
        makeProject({ id: 2, name: "Second Proj", hasOpenWindow: false }),
      ],
      { onProjectRemoved },
    );

    const rows = screen.getAllByRole("row").slice(1);
    const firstRow = rows.find((r) => r.textContent?.includes("First Proj"))!;

    // 1. 失败时保留弹窗并展示错误
    await user.click(within(firstRow).getByRole("button", { name: "移除" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("checkbox")).not.toBeChecked();
    await user.click(
      within(dialog).getByRole("button", { name: "从列表移除" }),
    );

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "该项目存在正在运行的会话，请先停止后再移除或删除。",
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(onProjectRemoved).not.toHaveBeenCalled();

    // 2. 再次确认软移除成功
    await user.click(
      within(dialog).getByRole("button", { name: "从列表移除" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(removeProjectFromListMock).toHaveBeenCalledWith({ projectId: 1 });
    expect(deleteProjectMock).not.toHaveBeenCalled();
    expect(onProjectRemoved).toHaveBeenCalledWith(1);
    expect(screen.queryByText("First Proj")).toBeNull();

    // 3. 勾选彻底删除历史确认调用 deleteProject
    const secondRow = screen
      .getAllByRole("row")
      .slice(1)
      .find((r) => r.textContent?.includes("Second Proj"))!;
    await user.click(within(secondRow).getByRole("button", { name: "移除" }));
    const dialog2 = screen.getByRole("dialog");
    await user.click(within(dialog2).getByRole("checkbox"));
    await user.click(
      within(dialog2).getByRole("button", { name: "彻底删除项目及数据" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(deleteProjectMock).toHaveBeenCalledWith({ projectId: 2 });
    expect(onProjectRemoved).toHaveBeenCalledWith(2);

    unmount();

    // 4. 省略 onProjectRemoved 时仍正常移除并更新列表
    removeProjectFromListMock.mockResolvedValueOnce(undefined);
    renderPanel([
      makeProject({ id: 3, name: "Third Proj", hasOpenWindow: false }),
    ]);
    await user.click(screen.getByRole("button", { name: "移除" }));
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "从列表移除",
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(screen.getByText("暂无项目")).toBeInTheDocument();
  });
});
