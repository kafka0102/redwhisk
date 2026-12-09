import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import i18n from "../../shared/i18n/i18n-instance";
import { I18nProvider } from "../../shared/i18n/i18n";
import { DEFAULT_ACTIVITY_SIDEBAR_WIDTH } from "../../shared/layout/sidebar-width";
import { getProjectIconColor } from "../../shared/project/project-icon-color";
import { makeAgentSession } from "../../test/agent-session-fixture";
import { isTauriDragRegionTarget } from "../../test/tauri-drag-region";
import type { ProjectSummary } from "../app";
import {
  formatStatusTabCount,
  SINGLE_WINDOW_SIDEBAR_DEFAULT_WIDTH,
  SINGLE_WINDOW_SIDEBAR_MAX_WIDTH,
} from "./single-window-types";
import {
  SingleWindowSidebar,
  type SingleWindowSidebarProps,
} from "./single-window-sidebar";

function makeProject(overrides: Partial<ProjectSummary> = {}): ProjectSummary {
  return {
    id: 1,
    name: "redwhisk",
    path: "/tmp/redwhisk",
    worktreeLocation: "repo_sibling",
    worktreeSetupCommand: "",
    recentOpenedAt: "Opened just now",
    status: "available",
    hasOpenWindow: false,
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
        agentProfileName: "OpenCode",
      }),
    ],
    projectScope: "all",
    anchoredProject: null,
    statusTab: "running",
    activeView: "sessions",
    selectedSessionId: null,
    isDraftActive: false,
    hasPendingRestart: false,
    onSelectProjectScope: vi.fn(),
    onStartDraft: vi.fn(),
    onSelectStatusTab: vi.fn(),
    onSelectSession: vi.fn(),
    onSelectPrimaryView: vi.fn(),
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

describe("SingleWindowSidebar", () => {
  it("默认展示 All 触发器、纯图标三态 Tab 计数以及底部 4 个纯图标入口（含 Bolt 设置与待重启圆点）", () => {
    renderSidebar({ hasPendingRestart: true });

    expect(
      screen.getByRole("button", { name: /^所有项目$/ }),
    ).toBeInTheDocument();

    const runningTab = screen.getByRole("tab", { name: "运行中 (1)" });
    const reviewTab = screen.getByRole("tab", { name: "Review (1)" });
    const completedTab = screen.getByRole("tab", { name: "已完成 (1)" });

    expect(runningTab).toHaveAttribute("title", "运行中 (1)");
    expect(reviewTab).toHaveAttribute("title", "Review (1)");
    expect(completedTab).toHaveAttribute("title", "已完成 (1)");

    expect(runningTab).toHaveTextContent("1");
    expect(reviewTab).toHaveTextContent("1");
    expect(completedTab).toHaveTextContent("1");
    expect(runningTab.textContent?.trim()).toBe("1");
    expect(reviewTab.textContent?.trim()).toBe("1");
    expect(completedTab.textContent?.trim()).toBe("1");

    expect(
      runningTab.querySelector(".sw-status-tab-icon--running"),
    ).toBeInTheDocument();
    expect(
      reviewTab.querySelector(".sw-status-tab-icon--review"),
    ).toBeInTheDocument();
    expect(
      completedTab.querySelector(".sw-status-tab-icon--completed"),
    ).toBeInTheDocument();

    const nav = screen.getByRole("navigation", { name: "主导航" });
    const navButtons = within(nav).getAllByRole("button");
    expect(navButtons).toHaveLength(3);
    expect(
      within(nav).queryByRole("button", { name: "PRs" }),
    ).not.toBeInTheDocument();
    for (const button of navButtons) {
      expect(button.textContent?.trim()).toBe("");
    }

    const settingsBtn = within(nav).getByRole("button", { name: "设置" });
    expect(settingsBtn).toHaveAttribute("title", "窗口模式变更待重启生效");
    expect(settingsBtn.querySelector("svg.lucide-bolt")).toBeInTheDocument();
    expect(
      settingsBtn.querySelector('[data-testid="settings-pending-restart-dot"]'),
    ).toBeInTheDocument();
  });

  it("hasPendingRestart 为 false 时隐藏待重启圆点并恢复默认设置提示", () => {
    renderSidebar({ hasPendingRestart: false });

    const settingsBtn = screen.getByRole("button", { name: "设置" });
    expect(settingsBtn).toHaveAttribute("title", "设置");
    expect(
      settingsBtn.querySelector('[data-testid="settings-pending-restart-dot"]'),
    ).toBeNull();
  });

  it("All 下拉首项仅显示“所有项目”（不含运行计数），包含项目色点、添加项目与底部实时搜索过滤及无匹配空态", async () => {
    const user = userEvent.setup();
    const { props } = renderSidebar();

    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));

    const popover = document.body.querySelector(".sw-popover");
    expect(popover).not.toBeNull();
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

  it("选中单项目后触发器展示项目色点与名称，且点击 + 直接进入该项目 Draft", async () => {
    const user = userEvent.setup();
    const { props } = renderSidebar({ projectScope: 2 });

    const trigger = screen.getByRole("button", { name: /acme-api/ });
    expect(trigger.querySelector(".sw-project-dot")).toHaveStyle({
      backgroundColor: getProjectIconColor(props.projects[1]),
    });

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

  it("状态 Tab 数量在 100 时显示 100、超过 100 时封顶显示 100+，且 title/aria-label 保留精确数量", () => {
    const running100 = Array.from({ length: 100 }, (_, index) =>
      makeAgentSession({
        sessionId: 1000 + index,
        projectId: 1,
        projectName: "redwhisk",
        issueId: null,
        issueStatus: null,
        status: "running",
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
    expect(runningTab).toHaveAttribute("title", "运行中 (100)");
    expect(runningTab.textContent?.trim()).toBe("100");

    const reviewTab = screen.getByRole("tab", { name: "Review (101)" });
    expect(reviewTab).toHaveAttribute("title", "Review (101)");
    expect(reviewTab.textContent?.trim()).toBe("100+");
  });

  it("工作区 tooltip 随 All 态锚定项目动态变化，且侧边栏分隔条支持键盘调宽夹紧", () => {
    const anchored = makeProject({ id: 1, name: "redwhisk" });
    const { props, rerender } = renderSidebar({
      projectScope: "all",
      anchoredProject: anchored,
    });

    expect(screen.getByRole("button", { name: "工作区" })).toHaveAttribute(
      "title",
      "工作区 · redwhisk",
    );

    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar
          {...props}
          projectScope="all"
          anchoredProject={null}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("button", { name: "工作区" })).toHaveAttribute(
      "title",
      "工作区",
    );

    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar
          {...props}
          projectScope={1}
          anchoredProject={anchored}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("button", { name: "工作区" })).toHaveAttribute(
      "title",
      "工作区",
    );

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

  it("顶部融合窗口条 .sw-sidebar-chrome 具 data-tauri-drag-region 且位于 .sw-sidebar-head 之前；onToggleCollapse 与 isCollapsed 默认/显式分支隔离", async () => {
    const user = userEvent.setup();
    const onToggleCollapse = vi.fn();
    const { container, props, rerender } = renderSidebar();

    const chrome = container.querySelector(".sw-sidebar-chrome")!;
    const head = container.querySelector(".sw-sidebar-head");
    expect(chrome).not.toBeNull();
    expect(chrome).toHaveAttribute("data-tauri-drag-region", "deep");
    expect(isTauriDragRegionTarget(chrome)).toBe(true);
    expect(head).not.toBeNull();
    expect(
      Boolean(
        chrome &&
        head &&
        chrome.compareDocumentPosition(head) & Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);

    // 默认省略 onToggleCollapse：不渲染收起按钮
    expect(
      screen.queryByRole("button", { name: "收起侧边栏" }),
    ).not.toBeInTheDocument();

    // 默认省略 isCollapsed（false）：容器不隐藏，分隔条可见
    const sidebarContainer = container.querySelector(".sw-sidebar-container");
    expect(sidebarContainer).not.toHaveAttribute("hidden");
    expect(sidebarContainer).not.toHaveClass("sw-sidebar-container--collapsed");
    expect(
      screen.getByRole("separator", { name: "调整侧边栏宽度" }),
    ).toBeInTheDocument();

    // 传入 onToggleCollapse：渲染收起按钮，点击触发回调
    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar {...props} onToggleCollapse={onToggleCollapse} />
      </I18nProvider>,
    );
    const collapseBtn = screen.getByRole("button", { name: "收起侧边栏" });
    expect(isTauriDragRegionTarget(collapseBtn)).toBe(false);
    await user.click(collapseBtn);
    expect(onToggleCollapse).toHaveBeenCalledTimes(1);

    // 传入 isCollapsed={true}：隐藏侧栏容器与分隔条
    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar
          {...props}
          isCollapsed={true}
          onToggleCollapse={onToggleCollapse}
        />
      </I18nProvider>,
    );
    expect(sidebarContainer).toHaveAttribute("hidden");
    expect(sidebarContainer).toHaveClass("sw-sidebar-container--collapsed");
    expect(
      screen.queryByRole("separator", { name: "调整侧边栏宽度" }),
    ).not.toBeInTheDocument();
  });

  it("全部项目筛选按钮在中文显示“所有项目”、英文显示“All projects”（触发器与下拉首项均如此）", async () => {
    const user = userEvent.setup();
    const zhView = renderSidebar({}, "zh");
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

    renderSidebar({}, "en");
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

  it("超过 10 个项目时，ProjectScopePopover 渲染全部项目并可选中第 12 项，NewSessionTrigger 仅键盘导航时滚动高亮项（mouseEnter 不触发滚动）", async () => {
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
      const { props } = renderSidebar({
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
      expect(props.onSelectProjectScope).toHaveBeenCalledWith(12);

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

  it("省略 isWindowFullscreen 时默认不渲染全屏侧栏品牌标识与 RedWhisk 名称", () => {
    const { container } = renderSidebar();

    const chrome = container.querySelector(".sw-sidebar-chrome");
    expect(chrome).not.toBeNull();
    expect(chrome?.querySelector(".sw-sidebar-brand")).toBeNull();
    expect(within(chrome as HTMLElement).queryByText("RedWhisk")).toBeNull();
  });

  it("显式传入 isWindowFullscreen={false} 时不渲染全屏侧栏品牌标识与 RedWhisk 名称", () => {
    const { container } = renderSidebar({
      isWindowFullscreen: false,
    });

    const chrome = container.querySelector(".sw-sidebar-chrome");
    expect(chrome).not.toBeNull();
    expect(chrome?.querySelector(".sw-sidebar-brand")).toBeNull();
    expect(within(chrome as HTMLElement).queryByText("RedWhisk")).toBeNull();
  });

  it("全屏且传入 isWindowFullscreen={true} 并省略 onToggleCollapse 时渲染方形 logo <img> 与 RedWhisk 且不渲染收起按钮", () => {
    const { container } = renderSidebar({
      isWindowFullscreen: true,
    });

    const chrome = container.querySelector(".sw-sidebar-chrome");
    expect(chrome).not.toBeNull();

    const brand = chrome?.querySelector(".sw-sidebar-brand") ?? null;
    expect(brand).not.toBeNull();

    const logo = brand?.querySelector("img.sw-sidebar-brand__logo") ?? null;
    expect(logo).not.toBeNull();
    expect(logo).toHaveAttribute("alt", "");
    expect(logo).toHaveAttribute("width", "18");
    expect(logo).toHaveAttribute("height", "18");
    expect(logo).toHaveAttribute("draggable", "false");
    expect(logo).toHaveAttribute(
      "src",
      expect.stringContaining("app-logo.png"),
    );

    const name = brand?.querySelector("span.sw-sidebar-brand__name") ?? null;
    expect(name).not.toBeNull();
    expect(name).toHaveTextContent("RedWhisk");

    expect(
      screen.queryByRole("button", { name: "收起侧边栏" }),
    ).not.toBeInTheDocument();
  });

  it("全屏且传入 isWindowFullscreen={true} 与 onToggleCollapse 时品牌区纯展示且位于收起按钮之前，并在 zh/en 下均显示 RedWhisk", async () => {
    const user = userEvent.setup();
    const onToggleCollapse = vi.fn();
    const zhView = renderSidebar(
      {
        isWindowFullscreen: true,
        onToggleCollapse,
      },
      "zh",
    );

    const chrome = zhView.container.querySelector(".sw-sidebar-chrome");
    const brand = chrome?.querySelector(".sw-sidebar-brand") ?? null;
    const collapseBtn =
      chrome?.querySelector(".sw-sidebar-collapse-btn") ?? null;
    expect(brand).not.toBeNull();
    expect(collapseBtn).not.toBeNull();
    expect(
      Boolean(
        brand &&
        collapseBtn &&
        brand.compareDocumentPosition(collapseBtn) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);

    expect(
      brand?.querySelector('button, a, [role="button"], [role="link"]'),
    ).toBeNull();

    const logo = brand?.querySelector("img.sw-sidebar-brand__logo") ?? null;
    const name = brand?.querySelector("span.sw-sidebar-brand__name") ?? null;
    expect(logo).not.toBeNull();
    expect(name).toHaveTextContent("RedWhisk");

    await user.click(brand as HTMLElement);
    await user.click(logo as HTMLElement);
    await user.click(name as HTMLElement);
    expect(onToggleCollapse).not.toHaveBeenCalled();

    zhView.unmount();

    const enView = renderSidebar(
      {
        isWindowFullscreen: true,
        onToggleCollapse,
      },
      "en",
    );
    const enName = enView.container.querySelector(
      ".sw-sidebar-chrome .sw-sidebar-brand .sw-sidebar-brand__name",
    );
    expect(enName).toHaveTextContent("RedWhisk");
  });

  it("全屏品牌名称通过 i18n globalSettings.productName 解析而非硬编码", () => {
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
      const { container } = renderSidebar({
        isWindowFullscreen: true,
      });

      const name = container.querySelector(
        ".sw-sidebar-chrome .sw-sidebar-brand .sw-sidebar-brand__name",
      );
      expect(name).toHaveTextContent("RedWhisk Override");
    } finally {
      i18n.addResource(
        "zh",
        "translation",
        "globalSettings.productName",
        originalValue,
      );
    }
  });

  it("全局隐藏项目在 all 视角排除统计与列表，切入单项目穿透显示；ProjectScopePopover 按置顶/普通/隐藏分组、渲染右对齐图标与英文提示", async () => {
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
      }),
    ];

    const { props, rerender, unmount } = renderSidebar({
      projects,
      allSessions,
      projectScope: "all",
      statusTab: "running",
    });

    // All 视角下：排除项目 1 与 3 的会话，仅统计项目 2 的 1 条运行中会话
    expect(screen.getByRole("tab", { name: "运行中 (1)" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Review (0)" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "已完成 (0)" })).toBeInTheDocument();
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
      "pinned-hidden",
      "pinned-visible",
      "normal-visible-1",
      "normal-visible-2",
      "normal-hidden-1",
      "normal-hidden-2",
    ]);

    // 两条分隔线分别紧邻普通首项与隐藏首项之前
    expect(items[2].previousElementSibling).toHaveClass("sw-popover-divider");
    expect(items[4].previousElementSibling).toHaveClass("sw-popover-divider");

    // 1) 同时置顶 + 全局隐藏：无文字角标、.sw-menu-item__main 无图标、右侧依次为隐藏与置顶图标
    expect(items[0].querySelector(".sw-menu-item__hidden-tag")).toBeNull();
    expect(items[0].querySelector(".sw-menu-item__main svg")).toBeNull();
    const pinnedHiddenIcons = items[0].lastElementChild as HTMLElement;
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

    // 2) 置顶且可见：.sw-menu-item__main 无图标、右侧仅置顶图标
    expect(items[1].querySelector(".sw-menu-item__main svg")).toBeNull();
    const pinnedVisibleIcons = items[1].lastElementChild as HTMLElement;
    expect(pinnedVisibleIcons).toHaveClass("sw-menu-item__status-icons");
    expect(pinnedVisibleIcons.children).toHaveLength(1);
    expect(pinnedVisibleIcons.children[0]).toHaveClass(
      "sw-menu-item__pin-icon",
    );
    expect(items[1].querySelector(".sw-menu-item__hidden-icon")).toBeNull();

    // 3) 非置顶且普通：无尾标容器、无隐藏与置顶图标
    expect(items[2].querySelector(".sw-menu-item__status-icons")).toBeNull();
    expect(items[2].querySelector(".sw-menu-item__pin-icon")).toBeNull();
    expect(items[2].querySelector(".sw-menu-item__hidden-icon")).toBeNull();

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

    // 搜索仅命中置顶项：0 条分隔线
    const searchInput = screen.getByPlaceholderText("搜索项目…");
    await user.type(searchInput, "pinned-");
    expect(scopeList.querySelectorAll(".sw-popover-divider")).toHaveLength(0);

    // 搜索仅命中普通项：0 条分隔线
    await user.clear(searchInput);
    await user.type(searchInput, "normal-visible");
    expect(scopeList.querySelectorAll(".sw-popover-divider")).toHaveLength(0);

    // 搜索仅命中隐藏项：0 条分隔线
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

    // 清空搜索后，仍可点击全局隐藏项目切入单项目视图
    await user.clear(searchInput);
    await user.click(screen.getByRole("button", { name: /pinned-hidden/ }));
    expect(props.onSelectProjectScope).toHaveBeenCalledWith(1);

    // 单项目穿透：切入被隐藏项目 1 后完整显示其会话与 Tab 计数
    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar {...props} projectScope={1} statusTab="running" />
      </I18nProvider>,
    );
    expect(screen.getByRole("tab", { name: "运行中 (1)" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Review (0)" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "已完成 (1)" })).toBeInTheDocument();
    expect(screen.getByText("隐藏项目运行任务")).toBeInTheDocument();

    // 英文 locale 下验证隐藏图标无障碍标签与提示、置顶图标提示
    unmount();
    renderSidebar(
      {
        projects: [projects[0], projects[2]],
        allSessions,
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

    const cases: Array<{
      label: string;
      projects: ProjectSummary[];
      expectedDividers: number;
      expectedBeforeButtonText?: string;
    }> = [
      {
        label: "置顶 + 普通",
        projects: [pinnedProject, normalProject],
        expectedDividers: 1,
        expectedBeforeButtonText: "normal-only",
      },
      {
        label: "置顶 + 隐藏",
        projects: [pinnedProject, hiddenProject],
        expectedDividers: 1,
        expectedBeforeButtonText: "hidden-only",
      },
      {
        label: "普通 + 隐藏",
        projects: [hiddenProject, normalProject],
        expectedDividers: 1,
        expectedBeforeButtonText: "hidden-only",
      },
      {
        label: "仅置顶",
        projects: [pinnedProject],
        expectedDividers: 0,
      },
      {
        label: "仅普通",
        projects: [normalProject],
        expectedDividers: 0,
      },
      {
        label: "仅隐藏",
        projects: [hiddenProject],
        expectedDividers: 0,
      },
    ];

    const { props, rerender } = renderSidebar({
      projects: cases[0].projects,
      allSessions: [],
      projectScope: "all",
    });

    for (const testCase of cases) {
      rerender(
        <I18nProvider initialLocale="zh">
          <SingleWindowSidebar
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

      if (testCase.expectedBeforeButtonText) {
        const targetBtn = within(scopeList)
          .getAllByRole("button")
          .find((btn) => btn.textContent === testCase.expectedBeforeButtonText);
        expect(targetBtn, testCase.label).toBeDefined();
        expect(targetBtn?.previousElementSibling, testCase.label).toHaveClass(
          "sw-popover-divider",
        );
      }

      await user.keyboard("{Escape}");
    }
  });
});
