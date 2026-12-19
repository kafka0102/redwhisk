import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UpdateStatus } from "../../shared/commands/app-update-commands";
import i18n from "../../shared/i18n/i18n-instance";
import { I18nProvider } from "../../shared/i18n/i18n";
import { DEFAULT_ACTIVITY_SIDEBAR_WIDTH } from "../../shared/layout/sidebar-width";
import { getProjectIconColor } from "../../shared/project/project-icon-color";
import { makeAgentSession } from "../../test/agent-session-fixture";
import { isTauriDragRegionTarget } from "../../test/tauri-drag-region";
import type { ProjectSummary } from "../app";
import {
  SingleWindowActivityBar,
  type SingleWindowActivityBarProps,
} from "./single-window-activity-bar";
import {
  SingleWindowHeader,
  type SingleWindowHeaderProps,
} from "./single-window-header";
import {
  ProjectScopePopover,
  type ProjectScopePopoverProps,
} from "./single-window-sidebar-popovers";
import {
  formatStatusTabCount,
  SINGLE_WINDOW_SIDEBAR_DEFAULT_WIDTH,
  SINGLE_WINDOW_SIDEBAR_MAX_WIDTH,
} from "./single-window-types";
import {
  SingleWindowSidebar,
  type SingleWindowSidebarProps,
} from "./single-window-sidebar";
import { SingleWindowSidebarStatusFilter } from "./single-window-sidebar-status-filter";

const updateStatusMocks = vi.hoisted(() => ({
  status: null as UpdateStatus | null,
  dismiss: vi.fn(),
}));

vi.mock("../../features/app-update/use-update-status", () => ({
  useUpdateStatus: () => ({
    status: updateStatusMocks.status,
    dismiss: updateStatusMocks.dismiss,
  }),
}));

beforeEach(() => {
  updateStatusMocks.status = null;
  updateStatusMocks.dismiss.mockReset();
});

function makeProject(overrides: Partial<ProjectSummary> = {}): ProjectSummary {
  return {
    id: 1,
    name: "redwhisk",
    path: "/tmp/redwhisk",
    worktreeLocation: "repo_sibling",
    worktreeSetupCommand: "",
    recentOpenedAt: "Opened just now",
    status: "available",
    codeWorkspaces: [],
    ...overrides,
  };
}

function renderSidebar(
  overrides: Partial<SingleWindowSidebarProps> = {},
  initialLocale: "zh" | "en" = "zh",
) {
  const props: SingleWindowSidebarProps = {
    projects: [
      makeProject({ id: 1, name: "redwhisk", path: "/tmp/redwhisk" }),
      makeProject({ id: 2, name: "acme-api", path: "/tmp/acme" }),
    ],
    allSessions: [
      makeAgentSession({
        sessionId: 101,
        projectId: 1,
        projectName: "redwhisk",
        issueId: null,
        issueTitle: null,
        issueStatus: null,
        title: "修复单窗口布局",
        status: "running",
        isTurnRunning: true,
        agentProfileName: "Codex",
      }),
      makeAgentSession({
        sessionId: 102,
        projectId: 2,
        projectName: "acme-api",
        issueId: 20,
        issueTitle: "评审登录流程",
        issueStatus: "review",
        status: "running",
        agentProfileName: "Claude",
      }),
      makeAgentSession({
        sessionId: 103,
        projectId: 1,
        projectName: "redwhisk",
        issueId: null,
        issueTitle: null,
        issueStatus: null,
        title: "已完成的构建",
        status: "closed",
        logPath: "/tmp/session-logs/archive/p/s.jsonl",
        agentProfileName: "OpenCode",
      }),
    ],
    projectScope: "all",
    statusTab: "running",
    selectedSessionId: null,
    isDraftActive: false,
    onStartDraft: vi.fn(),
    onSelectStatusTab: vi.fn(),
    onSelectSession: vi.fn(),
    onRequestAddProject: vi.fn(),
    ...overrides,
  };

  return {
    ...render(
      <I18nProvider initialLocale={initialLocale}>
        <SingleWindowSidebar {...props} />
      </I18nProvider>,
    ),
    props,
  };
}

function renderActivityBar(
  overrides: Partial<SingleWindowActivityBarProps> = {},
  initialLocale: "zh" | "en" = "zh",
) {
  const props: SingleWindowActivityBarProps = {
    activeView: "issues",
    onSelectPrimaryView: vi.fn(),
    ...overrides,
  };

  return {
    ...render(
      <I18nProvider initialLocale={initialLocale}>
        <SingleWindowActivityBar {...props} />
      </I18nProvider>,
    ),
    props,
  };
}

function renderHeader(
  overrides: Partial<SingleWindowHeaderProps> = {},
  initialLocale: "zh" | "en" = "zh",
) {
  const props: SingleWindowHeaderProps = {
    projects: [
      makeProject({ id: 1, name: "redwhisk", path: "/tmp/redwhisk" }),
      makeProject({ id: 2, name: "acme-api", path: "/tmp/acme" }),
    ],
    projectScope: "all",
    onSelectProjectScope: vi.fn(),
    onRequestAddProject: vi.fn(),
    ...overrides,
  };

  return {
    ...render(
      <I18nProvider initialLocale={initialLocale}>
        <SingleWindowHeader {...props} />
      </I18nProvider>,
    ),
    props,
  };
}

function renderProjectScopePopover(
  overrides: Partial<ProjectScopePopoverProps> = {},
  initialLocale: "zh" | "en" = "zh",
) {
  const projects = overrides.projects ?? [
    makeProject({ id: 1, name: "redwhisk", path: "/tmp/redwhisk" }),
    makeProject({ id: 2, name: "acme-api", path: "/tmp/acme" }),
  ];
  const projectScope = overrides.projectScope ?? "all";
  const currentProject =
    overrides.currentProject !== undefined
      ? overrides.currentProject
      : projectScope === "all"
        ? null
        : (projects.find((p) => p.id === projectScope) ?? null);
  const props: ProjectScopePopoverProps = {
    projects,
    projectScope,
    currentProject,
    onSelectProjectScope: vi.fn(),
    onRequestAddProject: vi.fn(),
    ...overrides,
  };

  return {
    ...render(
      <I18nProvider initialLocale={initialLocale}>
        <ProjectScopePopover {...props} />
      </I18nProvider>,
    ),
    props,
  };
}

describe("SingleWindowSidebar", () => {
  it("SingleWindowSidebar 默认渲染三态图标标签与计数（不含项目下拉与底部导航），SingleWindowActivityBar 渲染 7 个主导航按钮且无待重启圆点", async () => {
    renderSidebar();

    expect(screen.queryByRole("button", { name: /^所有项目$/ })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "主导航" })).toBeNull();

    const tablist = screen.getByRole("tablist", { name: "会话状态筛选" });
    const tabs = within(tablist).getAllByRole("tab");
    expect(tabs.map((tab) => tab.getAttribute("aria-label"))).toEqual([
      "全部 (2)",
      "运行中 (1)",
      "Review (1)",
    ]);
    expect(tabs[1]).toHaveAttribute("aria-selected", "true");
    expect(tabs[0]).toHaveTextContent("2");
    expect(tabs[1]).toHaveTextContent("1");
    expect(tabs[2]).toHaveTextContent("1");
    expect(tabs[2].querySelector(".tab-count--danger")).toHaveTextContent("1");
    expect(tabs[0].querySelector(".tab-count--danger")).toBeNull();
    expect(tabs[1].querySelector(".tab-count--danger")).toBeNull();

    const completedPanelBtn = screen.getByRole("button", { name: /已完成/ });
    expect(completedPanelBtn).toHaveTextContent("已完成1");
    expect(completedPanelBtn).toHaveAttribute("aria-expanded", "false");

    const { container } = renderActivityBar();
    const nav = screen.getByRole("navigation", { name: "主导航" });
    const activitiesGroup = container.querySelector(
      ".activity-bar__activities",
    );
    expect(activitiesGroup).not.toBeNull();
    const navButtons = within(activitiesGroup as HTMLElement).getAllByRole(
      "button",
    );
    expect(navButtons).toHaveLength(7);
    expect(
      navButtons.map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Issues", "执行", "代码", "变更", "终端", "工作室", "设置"]);
    expect(
      nav.querySelectorAll(":scope > button.activity-bar__button"),
    ).toHaveLength(0);
    expect(
      activitiesGroup?.querySelector(".activity-bar__divider"),
    ).not.toBeNull();

    const studioBtn = within(nav).getByRole("button", { name: "工作室" });
    expect(studioBtn).toHaveAttribute("title", "工作室");
    expect(
      studioBtn.querySelector("svg.lucide-layout-grid"),
    ).toBeInTheDocument();
    const activityChildren = Array.from(
      (activitiesGroup as HTMLElement).children,
    );
    const studioIndex = activityChildren.indexOf(studioBtn);
    const dividerEl = activitiesGroup?.querySelector(".activity-bar__divider");
    const settingsEl = within(nav).getByRole("button", { name: "设置" });
    expect(studioIndex).toBe(5);
    expect(activityChildren.indexOf(dividerEl as Element)).toBeGreaterThan(
      studioIndex,
    );
    expect(activityChildren.indexOf(settingsEl)).toBeGreaterThan(
      activityChildren.indexOf(dividerEl as Element),
    );

    const settingsBtn = within(nav).getByRole("button", { name: "设置" });
    expect(settingsBtn).toHaveAttribute("title", "设置");
    expect(settingsBtn.querySelector("svg.lucide-bolt")).toBeInTheDocument();
    expect(
      settingsBtn.querySelector('[data-testid="settings-pending-restart-dot"]'),
    ).toBeNull();
    expect(settingsBtn.querySelector(".activity-bar__pending-dot")).toBeNull();
  });

  it("SingleWindowActivityBar 固定展示设置提示并切换设置按下态与点击回调", async () => {
    const user = userEvent.setup();
    const { props } = renderActivityBar({
      activeView: "settings",
    });

    const settingsBtn = screen.getByRole("button", { name: "设置" });
    expect(settingsBtn).toHaveAttribute("title", "设置");
    expect(settingsBtn).toHaveAttribute("aria-pressed", "true");
    expect(
      settingsBtn.querySelector('[data-testid="settings-pending-restart-dot"]'),
    ).toBeNull();

    await user.click(screen.getByRole("button", { name: "代码" }));
    expect(props.onSelectPrimaryView).toHaveBeenCalledWith("code");
    await user.click(screen.getByRole("button", { name: "工作室" }));
    expect(props.onSelectPrimaryView).toHaveBeenCalledWith("studio");
    await user.click(settingsBtn);
    expect(props.onSelectPrimaryView).toHaveBeenCalledWith("settings");
  });

  it("ProjectScopePopover 在 All 下拉展示项目色点、添加项目与实时搜索，并区分默认 sidebar 与 header variant", async () => {
    const user = userEvent.setup();
    const defaultVariantView = renderProjectScopePopover();
    const sidebarTrigger = screen.getByRole("button", { name: /^所有项目$/ });
    expect(sidebarTrigger).not.toHaveClass("sw-project-trigger--header");
    expect(sidebarTrigger).not.toHaveAttribute("data-tauri-drag-region");
    await user.click(sidebarTrigger);
    expect(document.body.querySelector(".sw-popover")).not.toHaveClass(
      "sw-popover--header",
    );
    defaultVariantView.unmount();

    const { props } = renderHeader();
    const headerTrigger = screen.getByRole("button", { name: /^所有项目$/ });
    expect(headerTrigger).toHaveClass("sw-project-trigger--header");
    expect(headerTrigger).toHaveAttribute("data-tauri-drag-region", "false");
    await user.click(headerTrigger);

    const popover = document.body.querySelector(".sw-popover");
    expect(popover).not.toBeNull();
    expect(popover).toHaveClass("sw-popover--header");
    expect(
      within(popover as HTMLElement).getByRole("button", {
        name: /^所有项目$/,
      }),
    ).toHaveTextContent(/^所有项目$/);
    expect(screen.queryByText("1 运行")).not.toBeInTheDocument();
    expect(
      (popover as HTMLElement).querySelector(".sw-menu-item__meta"),
    ).toBeNull();
    const redwhiskOption = screen.getByRole("button", { name: "redwhisk" });
    const dot = redwhiskOption.querySelector(".sw-project-dot");
    expect(dot).toHaveStyle({
      backgroundColor: getProjectIconColor(props.projects[0]),
    });

    const searchInput = screen.getByPlaceholderText("搜索项目…");
    expect(searchInput).toHaveAttribute("data-slot", "input");
    expect(searchInput).toHaveAttribute("autocapitalize", "none");
    await user.type(searchInput, "acme");
    expect(
      screen.queryByRole("button", { name: "redwhisk" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "acme-api" }),
    ).toBeInTheDocument();

    await user.clear(searchInput);
    await user.type(searchInput, "no-such-project");
    expect(screen.getByText("无匹配项目")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "添加项目…" }));
    expect(props.onRequestAddProject).toHaveBeenCalledTimes(1);
  });

  it("选中单项目后顶栏触发器展示项目色点与名称，且侧边栏点击 + 直接进入该项目 Draft", async () => {
    const user = userEvent.setup();
    const headerView = renderHeader({ projectScope: 2 });

    const trigger = screen.getByRole("button", { name: /acme-api/ });
    expect(trigger.querySelector(".sw-project-dot")).toHaveStyle({
      backgroundColor: getProjectIconColor(headerView.props.projects[1]),
    });

    const { props } = renderSidebar({ projectScope: 2 });
    await user.click(screen.getByRole("button", { name: "新建 Session" }));
    expect(props.onStartDraft).toHaveBeenCalledWith(2);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("All 态点击 + 弹出列表在上搜索在下的 Popover，支持搜索、ArrowDown/ArrowUp、Enter 与 Escape", async () => {
    const user = userEvent.setup();
    const { props } = renderSidebar({ projectScope: "all" });

    const addButton = screen.getByRole("button", { name: "新建 Session" });
    await user.click(addButton);

    const listbox = screen.getByRole("listbox", {
      name: "选择新建会话的项目",
    });
    const searchInput = screen.getByPlaceholderText("搜索项目…");
    expect(searchInput).toHaveAttribute("data-slot", "input");
    expect(searchInput).toHaveAttribute("autocapitalize", "none");
    expect(
      Boolean(
        listbox.compareDocumentPosition(searchInput) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);

    const options = within(listbox).getAllByRole("option");
    expect(options[0]).toHaveAttribute("aria-selected", "true");

    await user.keyboard("{ArrowDown}");
    expect(options[1]).toHaveAttribute("aria-selected", "true");

    await user.keyboard("{ArrowUp}");
    expect(options[0]).toHaveAttribute("aria-selected", "true");

    await user.keyboard("{ArrowDown}{Enter}");
    expect(props.onStartDraft).toHaveBeenCalledWith(2);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

    await user.click(addButton);
    const reopenedSearch = screen.getByPlaceholderText("搜索项目…");
    await user.type(reopenedSearch, "red");
    expect(
      within(screen.getByRole("listbox")).getAllByRole("option"),
    ).toHaveLength(1);

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("All 态 + Popover 搜索框处于 IME 组合态时按 Enter 不触发新建会话", async () => {
    const user = userEvent.setup();
    const { props } = renderSidebar({ projectScope: "all" });

    await user.click(screen.getByRole("button", { name: "新建 Session" }));
    const searchInput = screen.getByPlaceholderText("搜索项目…");

    fireEvent.keyDown(searchInput, { key: "Enter", isComposing: true });
    fireEvent.keyDown(searchInput, {
      key: "Enter",
      keyCode: 229,
      isComposing: false,
    });
    fireEvent.keyDown(searchInput, { key: "Process", isComposing: false });
    fireEvent.keyDown(searchInput, { key: "Unidentified", isComposing: false });

    expect(props.onStartDraft).not.toHaveBeenCalled();
    expect(screen.getByRole("listbox")).toBeInTheDocument();
  });

  it("All 态项目列表为空时 + Popover 展示空提示与添加项目入口", async () => {
    const user = userEvent.setup();
    const { props } = renderSidebar({ projects: [], allSessions: [] });

    await user.click(screen.getByRole("button", { name: "新建 Session" }));
    expect(screen.getByText("暂无可用项目")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "添加项目…" }));
    expect(props.onRequestAddProject).toHaveBeenCalledTimes(1);
  });

  it("状态筛选图标标签数量在 100 时显示 100、超过 100 时封顶显示 100+，且 aria-label 保留精确数量", async () => {
    const user = userEvent.setup();
    const running100 = Array.from({ length: 100 }, (_, index) =>
      makeAgentSession({
        sessionId: 1000 + index,
        projectId: 1,
        projectName: "redwhisk",
        issueId: null,
        issueStatus: null,
        status: "running",
        isTurnRunning: true,
      }),
    );
    const review101 = Array.from({ length: 101 }, (_, index) =>
      makeAgentSession({
        sessionId: 2000 + index,
        projectId: 1,
        projectName: "redwhisk",
        issueId: 10 + index,
        issueStatus: "review",
        status: "running",
      }),
    );

    renderSidebar({ allSessions: [...running100, ...review101] });

    const runningTab = screen.getByRole("tab", { name: "运行中 (100)" });
    expect(runningTab).toHaveAttribute("aria-selected", "true");
    expect(runningTab).toHaveTextContent("100");

    const reviewTab = screen.getByRole("tab", { name: "Review (101)" });
    await user.click(reviewTab);
    expect(reviewTab).toHaveAttribute("aria-selected", "true");
    expect(reviewTab).toHaveTextContent("100+");
    expect(reviewTab.querySelector(".tab-count--danger")).toHaveTextContent(
      "100+",
    );
  });

  it("侧边栏分隔条支持键盘 ArrowRight/ArrowLeft 调宽并夹紧边界", () => {
    renderSidebar();

    expect(SINGLE_WINDOW_SIDEBAR_DEFAULT_WIDTH).toBe(
      DEFAULT_ACTIVITY_SIDEBAR_WIDTH,
    );
    expect(SINGLE_WINDOW_SIDEBAR_DEFAULT_WIDTH).toBe(230);
    expect(SINGLE_WINDOW_SIDEBAR_MAX_WIDTH).toBe(380);
    const workbenchCss = readFileSync(
      resolve(
        process.cwd(),
        "src/app/single-window/single-window-workbench.css",
      ),
      "utf8",
    );
    expect(workbenchCss).toContain("width: var(--sw-sidebar-width, 230px);");
    const separator = screen.getByRole("separator", { name: "调整侧边栏宽度" });
    expect(separator).toHaveAttribute("aria-valuenow", "230");
    fireEvent.keyDown(separator, { key: "ArrowRight" });
    expect(separator).toHaveAttribute("aria-valuenow", "246");
    fireEvent.keyDown(separator, { key: "ArrowLeft" });
    expect(separator).toHaveAttribute("aria-valuenow", "230");
  });

  it("formatStatusTabCount 覆盖 0 / 99 / 100 / 101 / 437 / 负数 / NaN / Infinity 边界", () => {
    expect(formatStatusTabCount(-1)).toBe("0");
    expect(formatStatusTabCount(Number.NaN)).toBe("0");
    expect(formatStatusTabCount(Number.POSITIVE_INFINITY)).toBe("0");
    expect(formatStatusTabCount(0)).toBe("0");
    expect(formatStatusTabCount(99)).toBe("99");
    expect(formatStatusTabCount(100)).toBe("100");
    expect(formatStatusTabCount(101)).toBe("100+");
    expect(formatStatusTabCount(437)).toBe("100+");
  });

  it("移除 .sw-sidebar-chrome/底部导航与侧栏折叠，+ 按钮独占 .sw-sidebar-head__actions 最右侧且分隔条常驻", () => {
    const { container } = renderSidebar();

    expect(container.querySelector(".sw-sidebar-chrome")).toBeNull();
    expect(container.querySelector(".sw-sidebar-footer")).toBeNull();
    const head = container.querySelector(".sw-sidebar-head");
    expect(head).not.toBeNull();
    const statusFilter = head?.querySelector(".sw-status-tabs") ?? null;
    const actions = head?.querySelector(".sw-sidebar-head__actions") ?? null;
    expect(statusFilter).not.toBeNull();
    expect(actions).not.toBeNull();
    expect(
      Boolean(
        statusFilter &&
        actions &&
        statusFilter.compareDocumentPosition(actions) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);

    const actionButtons = within(actions as HTMLElement).getAllByRole("button");
    expect(actionButtons).toHaveLength(1);
    expect(actionButtons[0]).toHaveAccessibleName("新建 Session");
    expect(isTauriDragRegionTarget(actionButtons[0])).toBe(false);
    expect(
      screen.queryByRole("button", { name: "收起侧边栏" }),
    ).not.toBeInTheDocument();
    expect(container.querySelector(".sw-sidebar-collapse-btn")).toBeNull();

    const sidebarContainer = container.querySelector(".sw-sidebar-container");
    expect(sidebarContainer).not.toBeNull();
    expect(sidebarContainer).not.toHaveAttribute("hidden");
    expect(sidebarContainer).not.toHaveClass("sw-sidebar-container--collapsed");
    expect(
      screen.getByRole("separator", { name: "调整侧边栏宽度" }),
    ).toBeInTheDocument();
  });

  it("全部项目筛选按钮在中文显示“所有项目”、英文显示“All projects”（触发器与下拉首项均如此）", async () => {
    const user = userEvent.setup();
    const zhView = renderHeader({}, "zh");
    const zhTrigger = screen.getByRole("button", { name: /^所有项目$/ });
    expect(zhTrigger).toHaveTextContent("所有项目");
    await user.click(zhTrigger);
    const zhPopover = document.body.querySelector(".sw-popover");
    expect(zhPopover).not.toBeNull();
    expect(
      within(zhPopover as HTMLElement).getByRole("button", {
        name: /^所有项目$/,
      }),
    ).toHaveTextContent(/^所有项目$/);
    expect(screen.queryByText("1 运行")).not.toBeInTheDocument();
    zhView.unmount();

    renderHeader({}, "en");
    const enTrigger = screen.getByRole("button", { name: /^All projects$/ });
    expect(enTrigger).toHaveTextContent("All projects");
    await user.click(enTrigger);
    const enPopover = document.body.querySelector(".sw-popover");
    expect(enPopover).not.toBeNull();
    expect(
      within(enPopover as HTMLElement).getByRole("button", {
        name: /^All projects$/,
      }),
    ).toHaveTextContent(/^All projects$/);
    expect(screen.queryByText("1 running")).not.toBeInTheDocument();
  });

  it("超过 10 个项目时，SingleWindowHeader 项目下拉渲染全部项目并可选中第 12 项，NewSessionTrigger 仅键盘导航时滚动高亮项（mouseEnter 不触发滚动）", async () => {
    const user = userEvent.setup();
    const twelveProjects = Array.from({ length: 12 }, (_, index) =>
      makeProject({
        id: index + 1,
        name: `project-${index + 1}`,
        path: `/tmp/project-${index + 1}`,
      }),
    );

    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
    const scrollIntoViewMock = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      writable: true,
      value: scrollIntoViewMock,
    });

    try {
      const headerView = renderHeader({
        projects: twelveProjects,
        projectScope: "all",
      });

      await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
      const scopeList = document.body.querySelector(".sw-popover-list");
      expect(scopeList).not.toBeNull();
      const scopeButtons = within(scopeList as HTMLElement).getAllByRole(
        "button",
      );
      expect(scopeButtons).toHaveLength(12);
      await user.click(screen.getByRole("button", { name: "project-12" }));
      expect(headerView.props.onSelectProjectScope).toHaveBeenCalledWith(12);

      const { props } = renderSidebar({
        projects: twelveProjects,
        projectScope: "all",
      });

      await user.click(screen.getByRole("button", { name: "新建 Session" }));
      const listbox = screen.getByRole("listbox", {
        name: "选择新建会话的项目",
      });
      const options = within(listbox).getAllByRole("option");
      expect(options).toHaveLength(12);

      // 隔离反例：鼠标悬停只切换高亮，不调用 scrollIntoView
      scrollIntoViewMock.mockClear();
      fireEvent.mouseEnter(options[10]);
      expect(options[10]).toHaveAttribute("aria-selected", "true");
      expect(scrollIntoViewMock).not.toHaveBeenCalled();

      // 键盘方向键导航应将高亮项滚入可视区并支持选中第 11 项
      fireEvent.mouseEnter(options[0]);
      scrollIntoViewMock.mockClear();
      for (let step = 0; step < 10; step += 1) {
        await user.keyboard("{ArrowDown}");
      }
      expect(options[10]).toHaveAttribute("aria-selected", "true");
      expect(scrollIntoViewMock).toHaveBeenCalledTimes(10);
      expect(scrollIntoViewMock.mock.instances[9]).toBe(options[10]);
      expect(scrollIntoViewMock).toHaveBeenLastCalledWith({
        block: "nearest",
      });

      await user.keyboard("{ArrowUp}");
      expect(options[9]).toHaveAttribute("aria-selected", "true");
      expect(scrollIntoViewMock.mock.instances[10]).toBe(options[9]);
      expect(scrollIntoViewMock).toHaveBeenLastCalledWith({
        block: "nearest",
      });

      await user.keyboard("{ArrowDown}{Enter}");
      expect(props.onStartDraft).toHaveBeenCalledWith(11);
    } finally {
      Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
        configurable: true,
        writable: true,
        value: originalScrollIntoView,
      });
    }
  });

  it("SingleWindowHeader 渲染 20px app-logo <img>、更新提示徽标及按顺序排列的加宽项目触发器", async () => {
    const user = userEvent.setup();
    updateStatusMocks.status = {
      shouldShowPrompt: true,
      currentVersion: "0.0.23",
      hasUpdate: true,
      latestVersion: "0.0.24",
      releaseUrl: "https://example.com/release",
      ignoredVersion: null,
      snoozeUntil: null,
      checkedAt: "2026-12-09T00:00:00Z",
      errorCode: null,
    };

    const { container } = renderHeader();
    const header = container.querySelector(".workbench__header.sw-header")!;
    expect(header).not.toBeNull();
    expect(header).toHaveAttribute("data-tauri-drag-region", "deep");
    expect(isTauriDragRegionTarget(header)).toBe(true);

    const brand = header.querySelector(".sw-header-brand")!;
    expect(brand).not.toBeNull();
    expect(brand).toHaveAttribute("title", "RedWhisk");
    expect(
      brand.querySelector('button, a, [role="button"], [role="link"]'),
    ).toBeNull();

    const logo = brand.querySelector("img.sw-header-brand__logo")!;
    expect(logo).not.toBeNull();
    expect(logo).toHaveAttribute("alt", "RedWhisk");
    expect(logo).toHaveAttribute("width", "20");
    expect(logo).toHaveAttribute("height", "20");
    expect(logo).toHaveAttribute("draggable", "false");
    expect(logo).toHaveAttribute(
      "src",
      expect.stringContaining("app-logo.png"),
    );

    const trigger = within(header as HTMLElement).getByRole("button", {
      name: /^所有项目$/,
    });
    expect(
      Boolean(
        brand.compareDocumentPosition(trigger) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);

    const updatePrompt = header.querySelector(".update-prompt")!;
    expect(updatePrompt).not.toBeNull();
    expect(
      Boolean(
        trigger.compareDocumentPosition(updatePrompt) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);

    await user.click(
      within(updatePrompt as HTMLElement).getByRole("button", {
        name: "关闭选项",
      }),
    );
    await user.click(await screen.findByText("7 天内不再提醒"));
    expect(updateStatusMocks.dismiss).toHaveBeenCalledWith("snooze7Days");
  });

  it("SingleWindowHeader 无可用更新时不渲染 UpdatePromptBadge", () => {
    const { container } = renderHeader();
    expect(container.querySelector(".update-prompt")).toBeNull();
  });

  it("SingleWindowHeader 品牌名称、logo alt 与 title 通过 i18n globalSettings.productName 解析并在 en 下同步呈现", () => {
    const originalValue = i18n.getResource(
      "zh",
      "translation",
      "globalSettings.productName",
    ) as string;
    expect(originalValue).toBe("RedWhisk");

    try {
      i18n.addResource(
        "zh",
        "translation",
        "globalSettings.productName",
        "RedWhisk Override",
      );
      const zhHeader = renderHeader({}, "zh");
      const brand = zhHeader.container.querySelector(".sw-header-brand");
      const logo = zhHeader.container.querySelector(".sw-header-brand__logo");
      expect(brand).toHaveAttribute("title", "RedWhisk Override");
      expect(logo).toHaveAttribute("alt", "RedWhisk Override");
      zhHeader.unmount();

      const enHeader = renderHeader({}, "en");
      expect(
        enHeader.container.querySelector(".sw-header-brand"),
      ).toHaveAttribute("title", "RedWhisk");
      expect(
        enHeader.container.querySelector(".sw-header-brand__logo"),
      ).toHaveAttribute("alt", "RedWhisk");
    } finally {
      i18n.addResource(
        "zh",
        "translation",
        "globalSettings.productName",
        originalValue,
      );
    }
  });

  it("SingleWindowHeader 当 scope 指向不存在项目时回退展示所有项目", () => {
    renderHeader({ projectScope: 999 });
    expect(
      screen.getByRole("button", { name: /^所有项目$/ }),
    ).toBeInTheDocument();
  });

  it("全局隐藏项目在 all 视角排除统计与列表，切入单项目穿透显示；ProjectScopePopover 按可见置顶/普通/隐藏分组、渲染右对齐图标与英文提示", async () => {
    const user = userEvent.setup();
    const projects: ProjectSummary[] = [
      makeProject({
        id: 1,
        name: "pinned-hidden",
        pinnedAt: 3_000,
        hiddenInAll: true,
      }),
      makeProject({
        id: 2,
        name: "pinned-visible",
        pinnedAt: 2_000,
        hiddenInAll: false,
      }),
      makeProject({
        id: 3,
        name: "normal-hidden-1",
        pinnedAt: null,
        hiddenInAll: true,
      }),
      makeProject({
        id: 4,
        name: "normal-visible-1",
        pinnedAt: null,
        hiddenInAll: false,
      }),
      makeProject({
        id: 5,
        name: "normal-hidden-2",
        pinnedAt: null,
        hiddenInAll: true,
      }),
      makeProject({
        id: 6,
        name: "normal-visible-2",
        pinnedAt: null,
        hiddenInAll: false,
      }),
    ];
    const allSessions = [
      makeAgentSession({
        sessionId: 501,
        projectId: 1,
        projectName: "pinned-hidden",
        issueId: null,
        issueTitle: null,
        issueStatus: null,
        title: "隐藏项目运行任务",
        status: "running",
        isTurnRunning: true,
      }),
      makeAgentSession({
        sessionId: 502,
        projectId: 2,
        projectName: "pinned-visible",
        issueId: null,
        issueTitle: null,
        issueStatus: null,
        title: "可见项目运行任务",
        status: "running",
        isTurnRunning: true,
      }),
      makeAgentSession({
        sessionId: 503,
        projectId: 3,
        projectName: "normal-hidden-1",
        issueId: 30,
        issueTitle: null,
        issueStatus: "review",
        title: "隐藏项目审核任务",
        status: "running",
      }),
      makeAgentSession({
        sessionId: 504,
        projectId: 1,
        projectName: "pinned-hidden",
        issueId: null,
        issueTitle: null,
        issueStatus: null,
        title: "隐藏项目已完成任务",
        status: "closed",
        logPath: "/tmp/session-logs/archive/p/s.jsonl",
      }),
    ];

    const headerScope = renderHeader({
      projects,
      projectScope: "all",
    });

    const { props, rerender, unmount } = renderSidebar({
      projects,
      allSessions,
      projectScope: "all",
      statusTab: "running",
    });

    // All 视角下：排除项目 1 与 3 的会话，仅统计项目 2 的 1 条运行中会话
    expect(screen.getByRole("tab", { name: "全部 (1)" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "运行中 (1)" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("tab", { name: "Review (0)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /已完成0/ })).toBeInTheDocument();
    expect(screen.getByText("可见项目运行任务")).toBeInTheDocument();
    expect(screen.queryByText("隐藏项目运行任务")).not.toBeInTheDocument();

    // 打开下拉验证首项无运行计数、三段分组保序、分隔线与右对齐状态图标
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    expect(screen.queryByText("1 运行")).not.toBeInTheDocument();

    const scopeList = document.body.querySelector(
      ".sw-popover-list",
    ) as HTMLElement;
    expect(scopeList).not.toBeNull();
    expect(scopeList.querySelectorAll(".sw-popover-divider")).toHaveLength(2);

    const items = within(scopeList).getAllByRole("button");
    expect(items.map((item) => item.textContent)).toEqual([
      "pinned-visible",
      "normal-visible-1",
      "normal-visible-2",
      "pinned-hidden",
      "normal-hidden-1",
      "normal-hidden-2",
    ]);

    // 两条分隔线分别紧邻普通首项与隐藏首项之前
    expect(items[1].previousElementSibling).toHaveClass("sw-popover-divider");
    expect(items[3].previousElementSibling).toHaveClass("sw-popover-divider");

    // 1) 置顶且可见：.sw-menu-item__main 无图标、右侧仅置顶图标
    expect(items[0].querySelector(".sw-menu-item__main svg")).toBeNull();
    const pinnedVisibleIcons = items[0].lastElementChild as HTMLElement;
    expect(pinnedVisibleIcons).toHaveClass("sw-menu-item__status-icons");
    expect(pinnedVisibleIcons.children).toHaveLength(1);
    expect(pinnedVisibleIcons.children[0]).toHaveClass(
      "sw-menu-item__pin-icon",
    );
    expect(pinnedVisibleIcons.children[0]).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    expect(pinnedVisibleIcons.children[0]).toHaveAttribute("title", "置顶");
    expect(items[0].querySelector(".sw-menu-item__hidden-icon")).toBeNull();

    // 2) 非置顶且普通：无尾标容器、无隐藏与置顶图标
    expect(items[1].querySelector(".sw-menu-item__status-icons")).toBeNull();
    expect(items[1].querySelector(".sw-menu-item__pin-icon")).toBeNull();
    expect(items[1].querySelector(".sw-menu-item__hidden-icon")).toBeNull();

    // 3) 同时置顶 + 全局隐藏：归入底部隐藏分组首位，无文字角标、.sw-menu-item__main 无图标、右侧依次为隐藏与置顶图标
    expect(items[3].querySelector(".sw-menu-item__hidden-tag")).toBeNull();
    expect(items[3].querySelector(".sw-menu-item__main svg")).toBeNull();
    const pinnedHiddenIcons = items[3].lastElementChild as HTMLElement;
    expect(pinnedHiddenIcons).toHaveClass("sw-menu-item__status-icons");
    expect(pinnedHiddenIcons.children).toHaveLength(2);
    expect(pinnedHiddenIcons.children[0]).toHaveClass(
      "sw-menu-item__hidden-icon",
    );
    expect(pinnedHiddenIcons.children[0]).toHaveAttribute("role", "img");
    expect(pinnedHiddenIcons.children[0]).toHaveAttribute(
      "aria-label",
      "全局隐藏",
    );
    expect(pinnedHiddenIcons.children[0]).toHaveAttribute("title", "全局隐藏");
    expect(pinnedHiddenIcons.children[1]).toHaveClass("sw-menu-item__pin-icon");
    expect(pinnedHiddenIcons.children[1]).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    expect(pinnedHiddenIcons.children[1]).toHaveAttribute("title", "置顶");

    // 4) 非置顶且全局隐藏：无文字角标、右侧仅隐藏图标
    expect(items[4].querySelector(".sw-menu-item__hidden-tag")).toBeNull();
    const normalHiddenIcons = items[4].lastElementChild as HTMLElement;
    expect(normalHiddenIcons).toHaveClass("sw-menu-item__status-icons");
    expect(normalHiddenIcons.children).toHaveLength(1);
    expect(normalHiddenIcons.children[0]).toHaveClass(
      "sw-menu-item__hidden-icon",
    );
    expect(normalHiddenIcons.children[0]).toHaveAttribute("role", "img");
    expect(normalHiddenIcons.children[0]).toHaveAttribute(
      "aria-label",
      "全局隐藏",
    );
    expect(normalHiddenIcons.children[0]).toHaveAttribute("title", "全局隐藏");
    expect(items[4].querySelector(".sw-menu-item__pin-icon")).toBeNull();

    // 搜索同时命中置顶可见与置顶隐藏：1 条分隔线，置顶可见在上、置顶隐藏在下
    const searchInput = screen.getByPlaceholderText("搜索项目…");
    await user.type(searchInput, "pinned-");
    expect(scopeList.querySelectorAll(".sw-popover-divider")).toHaveLength(1);
    const filteredPinned = within(scopeList).getAllByRole("button");
    expect(filteredPinned.map((item) => item.textContent)).toEqual([
      "pinned-visible",
      "pinned-hidden",
    ]);
    expect(filteredPinned[1].previousElementSibling).toHaveClass(
      "sw-popover-divider",
    );

    // 搜索仅命中置顶可见项：0 条分隔线
    await user.clear(searchInput);
    await user.type(searchInput, "pinned-visible");
    expect(scopeList.querySelectorAll(".sw-popover-divider")).toHaveLength(0);
    expect(
      within(scopeList)
        .getAllByRole("button")
        .map((item) => item.textContent),
    ).toEqual(["pinned-visible"]);

    // 搜索仅命中普通项：0 条分隔线
    await user.clear(searchInput);
    await user.type(searchInput, "normal-visible");
    expect(scopeList.querySelectorAll(".sw-popover-divider")).toHaveLength(0);

    // 搜索仅命中普通隐藏项：0 条分隔线
    await user.clear(searchInput);
    await user.type(searchInput, "normal-hidden");
    expect(scopeList.querySelectorAll(".sw-popover-divider")).toHaveLength(0);

    // 搜索同时命中普通与隐藏项：1 条分隔线，普通在前、隐藏在后
    await user.clear(searchInput);
    await user.type(searchInput, "normal-");
    expect(scopeList.querySelectorAll(".sw-popover-divider")).toHaveLength(1);
    const filteredNormalAndHidden = within(scopeList).getAllByRole("button");
    expect(filteredNormalAndHidden.map((item) => item.textContent)).toEqual([
      "normal-visible-1",
      "normal-visible-2",
      "normal-hidden-1",
      "normal-hidden-2",
    ]);
    expect(filteredNormalAndHidden[2].previousElementSibling).toHaveClass(
      "sw-popover-divider",
    );

    // 搜索仅命中置顶隐藏项：0 条分隔线，点击后仍可切入单项目穿透视图
    await user.clear(searchInput);
    await user.type(searchInput, "pinned-hidden");
    expect(scopeList.querySelectorAll(".sw-popover-divider")).toHaveLength(0);
    const filteredPinnedHidden = within(scopeList).getAllByRole("button");
    expect(filteredPinnedHidden.map((item) => item.textContent)).toEqual([
      "pinned-hidden",
    ]);
    await user.click(filteredPinnedHidden[0]);
    expect(headerScope.props.onSelectProjectScope).toHaveBeenCalledWith(1);

    // 单项目穿透：切入被隐藏项目 1 后完整显示其会话与 Tab 计数
    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar {...props} projectScope={1} statusTab="running" />
      </I18nProvider>,
    );
    expect(screen.getByRole("tab", { name: "全部 (1)" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "运行中 (1)" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("tab", { name: "Review (0)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /已完成1/ })).toBeInTheDocument();
    expect(screen.getByText("隐藏项目运行任务")).toBeInTheDocument();

    // 英文 locale 下验证隐藏图标无障碍标签与提示、置顶图标提示
    unmount();
    headerScope.unmount();
    renderHeader(
      {
        projects: [projects[0], projects[2]],
        projectScope: "all",
      },
      "en",
    );
    await user.click(screen.getByRole("button", { name: /^All projects$/ }));
    const enScopeList = document.body.querySelector(
      ".sw-popover-list",
    ) as HTMLElement;
    const enHiddenIcons = within(enScopeList).getAllByRole("img", {
      name: "Hidden in All",
    });
    expect(enHiddenIcons).toHaveLength(2);
    expect(enHiddenIcons[0]).toHaveAttribute("title", "Hidden in All");
    expect(
      enScopeList.querySelector(".sw-menu-item__pin-icon"),
    ).toHaveAttribute("title", "Pinned");
  });

  it("ProjectScopePopover 在置顶、普通、隐藏两两组合及单分组边界下渲染准确数量的分隔线", async () => {
    const user = userEvent.setup();
    const pinnedProject = makeProject({
      id: 1,
      name: "pinned-only",
      pinnedAt: 2_000,
      hiddenInAll: false,
    });
    const normalProject = makeProject({
      id: 2,
      name: "normal-only",
      pinnedAt: null,
      hiddenInAll: false,
    });
    const hiddenProject = makeProject({
      id: 3,
      name: "hidden-only",
      pinnedAt: null,
      hiddenInAll: true,
    });
    const pinnedHiddenProject = makeProject({
      id: 4,
      name: "pinned-hidden-only",
      pinnedAt: 3_000,
      hiddenInAll: true,
    });

    const cases: Array<{
      label: string;
      projects: ProjectSummary[];
      expectedDividers: number;
      expectedOrder: string[];
      expectedBeforeButtonText?: string;
    }> = [
      {
        label: "置顶 + 普通",
        projects: [pinnedProject, normalProject],
        expectedDividers: 1,
        expectedOrder: ["pinned-only", "normal-only"],
        expectedBeforeButtonText: "normal-only",
      },
      {
        label: "置顶 + 隐藏",
        projects: [pinnedProject, hiddenProject],
        expectedDividers: 1,
        expectedOrder: ["pinned-only", "hidden-only"],
        expectedBeforeButtonText: "hidden-only",
      },
      {
        label: "普通 + 隐藏",
        projects: [hiddenProject, normalProject],
        expectedDividers: 1,
        expectedOrder: ["normal-only", "hidden-only"],
        expectedBeforeButtonText: "hidden-only",
      },
      {
        label: "普通 + 置顶隐藏",
        projects: [pinnedHiddenProject, normalProject],
        expectedDividers: 1,
        expectedOrder: ["normal-only", "pinned-hidden-only"],
        expectedBeforeButtonText: "pinned-hidden-only",
      },
      {
        label: "置顶可见 + 置顶隐藏",
        projects: [pinnedHiddenProject, pinnedProject],
        expectedDividers: 1,
        expectedOrder: ["pinned-only", "pinned-hidden-only"],
        expectedBeforeButtonText: "pinned-hidden-only",
      },
      {
        label: "全为全局隐藏（置顶隐藏 + 普通隐藏）",
        projects: [pinnedHiddenProject, hiddenProject],
        expectedDividers: 0,
        expectedOrder: ["pinned-hidden-only", "hidden-only"],
      },
      {
        label: "仅置顶",
        projects: [pinnedProject],
        expectedDividers: 0,
        expectedOrder: ["pinned-only"],
      },
      {
        label: "仅普通",
        projects: [normalProject],
        expectedDividers: 0,
        expectedOrder: ["normal-only"],
      },
      {
        label: "仅隐藏",
        projects: [hiddenProject],
        expectedDividers: 0,
        expectedOrder: ["hidden-only"],
      },
    ];

    const { props, rerender } = renderHeader({
      projects: cases[0].projects,
      projectScope: "all",
    });

    for (const testCase of cases) {
      rerender(
        <I18nProvider initialLocale="zh">
          <SingleWindowHeader
            {...props}
            projects={testCase.projects}
            projectScope="all"
          />
        </I18nProvider>,
      );

      await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
      const scopeList = document.body.querySelector(
        ".sw-popover-list",
      ) as HTMLElement;
      expect(
        scopeList.querySelectorAll(".sw-popover-divider"),
        testCase.label,
      ).toHaveLength(testCase.expectedDividers);

      const orderedButtons = within(scopeList).getAllByRole("button");
      expect(
        orderedButtons.map((btn) => btn.textContent),
        testCase.label,
      ).toEqual(testCase.expectedOrder);

      if (testCase.expectedBeforeButtonText) {
        const targetBtn = orderedButtons.find(
          (btn) => btn.textContent === testCase.expectedBeforeButtonText,
        );
        expect(targetBtn, testCase.label).toBeDefined();
        expect(targetBtn?.previousElementSibling, testCase.label).toHaveClass(
          "sw-popover-divider",
        );
      }

      await user.keyboard("{Escape}");
    }
  });

  it("SingleWindowSidebarStatusFilter 活跃面板已展开时切换 Tab 不误触 onOpenWhenCollapsed 且 confirm=0 时 Review 无危险红字", async () => {
    const user = userEvent.setup();
    const onSelectFilter = vi.fn();
    const onOpenWhenCollapsed = vi.fn();
    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebarStatusFilter
          activeFilter="all"
          activeExpanded={true}
          counts={{ all: 3, running: 1, review: 2, confirm: 0 }}
          onSelectFilter={onSelectFilter}
          onOpenWhenCollapsed={onOpenWhenCollapsed}
        />
      </I18nProvider>,
    );

    const reviewTab = screen.getByRole("tab", { name: "Review (2)" });
    expect(reviewTab.querySelector(".tab-count--danger")).toBeNull();

    await user.click(reviewTab);
    expect(onSelectFilter).toHaveBeenCalledTimes(1);
    expect(onSelectFilter).toHaveBeenCalledWith("review");
    expect(onOpenWhenCollapsed).not.toHaveBeenCalled();

    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebarStatusFilter
          activeFilter="review"
          activeExpanded={true}
          counts={{ all: 3, running: 1, review: 2, confirm: 0 }}
          onSelectFilter={onSelectFilter}
          onOpenWhenCollapsed={onOpenWhenCollapsed}
        />
      </I18nProvider>,
    );
    expect(
      screen
        .getByRole("tab", { name: "Review (2)" })
        .querySelector(".tab-count--danger"),
    ).toBeNull();
  });
});
