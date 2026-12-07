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
import type { ProjectSummary } from "../app";
import {
  formatRelativeSessionTime,
  formatStatusTabCount,
  SINGLE_WINDOW_SIDEBAR_DEFAULT_WIDTH,
  SINGLE_WINDOW_SIDEBAR_MAX_WIDTH,
} from "./single-window-types";
import { SingleWindowProjectIcon } from "./single-window-project-icon";
import {
  SingleWindowSidebar,
  type SingleWindowSidebarProps,
} from "./single-window-sidebar";
import { SingleWindowSidebarSessionRow } from "./single-window-sidebar-session-row";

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
    expect(navButtons).toHaveLength(4);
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

  it("All 态与单项目态行内均显示项目名且无项目圆点或 Agent 文本，Draft 态不激活任何行", async () => {
    const user = userEvent.setup();
    const { props, rerender } = renderSidebar({
      projectScope: "all",
      selectedSessionId: 101,
      isDraftActive: false,
    });

    const sessionRowBtn = screen.getByRole("button", {
      name: /修复单窗口布局/,
    });
    expect(sessionRowBtn).toHaveAttribute("aria-pressed", "true");
    expect(
      within(sessionRowBtn).getByTestId("session-project-name"),
    ).toHaveTextContent("redwhisk");
    expect(
      within(sessionRowBtn).getByTestId("session-project-monogram"),
    ).toHaveTextContent("RK");
    expect(
      within(sessionRowBtn).queryByTestId("session-project-chip"),
    ).toBeNull();
    expect(sessionRowBtn.querySelector(".sw-project-dot")).toBeNull();
    expect(sessionRowBtn.querySelector(".sw-session-agent")).toBeNull();

    await user.click(screen.getByRole("tab", { name: /Review/ }));
    expect(props.onSelectStatusTab).toHaveBeenCalledWith("review");

    await user.click(sessionRowBtn);
    expect(props.onSelectSession).toHaveBeenCalledWith(props.allSessions[0]);

    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar
          {...props}
          projectScope={1}
          selectedSessionId={101}
          isDraftActive={true}
        />
      </I18nProvider>,
    );

    const singleProjectRow = screen.getByRole("button", {
      name: /修复单窗口布局/,
    });
    expect(singleProjectRow).toHaveAttribute("aria-pressed", "false");
    expect(
      within(singleProjectRow).getByTestId("session-project-name"),
    ).toHaveTextContent("redwhisk");
    expect(
      within(singleProjectRow).queryByTestId("session-project-chip"),
    ).toBeNull();

    // 复合布尔门控隔离反例：activeView="settings" 且 isDraftActive=false、selectedSessionId 命中某行时仍为 false
    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar
          {...props}
          activeView="settings"
          isDraftActive={false}
          selectedSessionId={101}
        />
      </I18nProvider>,
    );
    expect(
      screen.getByRole("button", { name: /修复单窗口布局/ }),
    ).toHaveAttribute("aria-pressed", "false");

    // 复合布尔门控隔离反例：activeView="sessions" 且 isDraftActive=false、selectedSessionId 与行不一致时为 false
    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar
          {...props}
          activeView="sessions"
          isDraftActive={false}
          selectedSessionId={999}
        />
      </I18nProvider>,
    );
    expect(
      screen.getByRole("button", { name: /修复单窗口布局/ }),
    ).toHaveAttribute("aria-pressed", "false");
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

  it("formatRelativeSessionTime 在中英双语下覆盖 <=0 / NaN / 刚刚 / 分钟 / 小时 / 天 / 月 / 年", () => {
    const tZh = i18n.getFixedT("zh");
    const tEn = i18n.getFixedT("en");
    const now = 1_750_000_000_000;

    expect(formatRelativeSessionTime(0, tZh, now)).toBe("");
    expect(formatRelativeSessionTime(-100, tZh, now)).toBe("");
    expect(formatRelativeSessionTime(Number.NaN, tZh, now)).toBe("");

    expect(formatRelativeSessionTime(now - 30_000, tZh, now)).toBe("刚刚");
    expect(formatRelativeSessionTime(now - 30_000, tEn, now)).toBe("just now");

    expect(formatRelativeSessionTime(now - 4 * 60_000, tZh, now)).toBe(
      "4 分钟前",
    );
    expect(formatRelativeSessionTime(now - 4 * 60_000, tEn, now)).toBe(
      "4m ago",
    );

    expect(formatRelativeSessionTime(now - 2 * 3_600_000, tZh, now)).toBe(
      "2 小时前",
    );
    expect(formatRelativeSessionTime(now - 2 * 3_600_000, tEn, now)).toBe(
      "2h ago",
    );

    expect(formatRelativeSessionTime(now - 5 * 86_400_000, tZh, now)).toBe(
      "5 天前",
    );
    expect(formatRelativeSessionTime(now - 5 * 86_400_000, tEn, now)).toBe(
      "5d ago",
    );

    expect(formatRelativeSessionTime(now - 65 * 86_400_000, tZh, now)).toBe(
      "2 个月前",
    );
    expect(formatRelativeSessionTime(now - 65 * 86_400_000, tEn, now)).toBe(
      "2mo ago",
    );

    expect(formatRelativeSessionTime(now - 400 * 86_400_000, tZh, now)).toBe(
      "1 年前",
    );
    expect(formatRelativeSessionTime(now - 400 * 86_400_000, tEn, now)).toBe(
      "1y ago",
    );
  });

  it("Session 卡片三行布局：第 1 行项目图标与最右中文相对时间、第 2 行槽位内四态状态点与加粗标题、第 3 行 Agent 图标与分支/Issue", () => {
    const now = Date.now();
    const sessions = [
      makeAgentSession({
        sessionId: 301,
        projectId: 1,
        projectName: "redwhisk",
        issueId: 42,
        issueNumber: 42,
        issueTitle: "运行中任务",
        issueStatus: "running",
        title: "运行中任务",
        status: "running",
        isTurnRunning: true,
        attention: "none",
        agentType: "codex",
        agentProfileName: "Codex",
        workspaceMode: "worktree",
        originBranch: "main",
        workspaceBranch: "feat/issue-42",
        latestOutput: "working...\nthinking\n> prompt\n已完成核心重构",
        lastActiveAt: now - 4 * 60_000,
      }),
      makeAgentSession({
        sessionId: 302,
        projectId: 1,
        projectName: "redwhisk",
        issueId: null,
        issueNumber: null,
        issueTitle: null,
        issueStatus: null,
        title: "等待确认任务",
        status: "running",
        isTurnRunning: false,
        attention: "requested",
        agentType: "grok",
        agentProfileName: "Grok",
        workspaceMode: "current_branch",
        originBranch: "develop",
        workspaceBranch: "feat/ignored",
        latestOutput: "input: foo\nprompt: bar\n等待用户审批",
        lastActiveAt: now - 2 * 3_600_000,
      }),
      makeAgentSession({
        sessionId: 303,
        projectId: 1,
        projectName: "redwhisk",
        issueId: 55,
        issueNumber: 55,
        issueTitle: "Review 任务",
        issueStatus: "review",
        title: "Review 任务",
        status: "running",
        isTurnRunning: false,
        attention: "none",
        agentType: "claude",
        agentProfileName: "Claude",
        workspaceMode: "current_branch",
        originBranch: "",
        workspaceBranch: "",
        latestOutput: "等待代码评审",
        lastActiveAt: now - 5 * 86_400_000,
      }),
      makeAgentSession({
        sessionId: 304,
        projectId: 1,
        projectName: "redwhisk",
        issueId: null,
        issueNumber: null,
        issueTitle: null,
        issueStatus: null,
        title: "已完成任务",
        status: "closed",
        isTurnRunning: false,
        attention: "none",
        agentType: "opencode",
        agentProfileName: "OpenCode",
        latestOutput: "构建全部通过",
        lastActiveAt: now - 65 * 86_400_000,
      }),
    ];

    const { rerender, props } = renderSidebar({
      allSessions: sessions,
      projectScope: 1,
      statusTab: "running",
    });

    // 1) 运行中卡片（issueNumber=42 + worktree branch，无转圈也无 latestOutput）
    const runningBtn = screen.getByRole("button", { name: /运行中任务/ });
    expect(runningBtn.querySelector(".sw-session-row-top")).toBeNull();
    expect(runningBtn.querySelector(".sw-session-running-spinner")).toBeNull();
    expect(runningBtn.querySelector(".sw-session-row-output")).toBeNull();
    expect(runningBtn.querySelector(".sw-session-latest-output")).toBeNull();
    expect(runningBtn).not.toHaveTextContent("已完成核心重构");

    const rowProject1 = runningBtn.querySelector(".sw-session-row-project")!;
    expect(rowProject1).not.toBeNull();
    expect(
      within(rowProject1 as HTMLElement).getByTestId(
        "session-project-monogram",
      ),
    ).toHaveTextContent("RK");
    expect(
      rowProject1.querySelector(".sw-session-project-name"),
    ).toHaveTextContent("redwhisk");
    expect(rowProject1.querySelector(".sw-session-time")).toHaveTextContent(
      "4 分钟前",
    );

    const rowTitle1 = runningBtn.querySelector(".sw-session-row-title")!;
    expect(rowTitle1).not.toBeNull();
    const dotSlot1 = rowTitle1.querySelector(".sw-session-dot-slot")!;
    expect(dotSlot1).not.toBeNull();
    const dot1 = dotSlot1.querySelector(".sw-session-status-dot--running");
    expect(dot1).not.toBeNull();
    expect(dot1).toHaveAttribute("aria-label", "会话状态：运行中");
    expect(rowTitle1.querySelector(".sw-session-title")).toHaveTextContent(
      "运行中任务",
    );

    const rowMeta1 = runningBtn.querySelector(".sw-session-meta")!;
    expect(
      rowMeta1.firstElementChild?.classList.contains("sw-session-agent-logo"),
    ).toBe(true);
    expect(rowMeta1.firstElementChild?.tagName).toBe("IMG");
    expect(rowMeta1.querySelector(".sw-session-time")).toBeNull();
    expect(rowMeta1.querySelector(".sw-project-dot")).toBeNull();
    expect(within(runningBtn).queryByText("Codex")).toBeNull();
    expect(within(runningBtn).queryByTestId("session-project-chip")).toBeNull();
    expect(rowMeta1).toHaveTextContent("#42");
    expect(rowMeta1).toHaveTextContent("feat/issue-42");

    // 2) attention 卡片（无 issueNumber 仅有 originBranch，非运行中无转圈）
    const attentionBtn = screen.getByRole("button", { name: /等待确认任务/ });
    expect(
      attentionBtn.querySelector(".sw-session-running-spinner"),
    ).toBeNull();
    expect(attentionBtn).not.toHaveTextContent("等待用户审批");
    const rowProject2 = attentionBtn.querySelector(".sw-session-row-project")!;
    expect(rowProject2.querySelector(".sw-session-time")).toHaveTextContent(
      "2 小时前",
    );

    const rowTitle2 = attentionBtn.querySelector(".sw-session-row-title")!;
    const dot2 = rowTitle2.querySelector(
      ".sw-session-dot-slot .sw-session-status-dot--attention",
    );
    expect(dot2).not.toBeNull();
    expect(dot2).toHaveAttribute("aria-label", "会话状态：输出完成");

    const rowMeta2 = attentionBtn.querySelector(".sw-session-meta")!;
    expect(within(attentionBtn).queryByText("Grok")).toBeNull();
    expect(rowMeta2).not.toHaveTextContent("#");
    expect(rowMeta2).toHaveTextContent("develop");

    // 3) review 卡片（issue=55 无分支 + review tone）
    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar {...props} statusTab="review" />
      </I18nProvider>,
    );
    const reviewBtn = screen.getByRole("button", { name: /Review 任务/ });
    expect(
      reviewBtn.querySelector(".sw-session-row-project .sw-session-time"),
    ).toHaveTextContent("5 天前");
    const dot3 = reviewBtn.querySelector(
      ".sw-session-row-title .sw-session-dot-slot .sw-session-status-dot--review",
    );
    expect(dot3).not.toBeNull();
    expect(dot3).toHaveAttribute("aria-label", "会话状态：待验收");

    // 4) completed 卡片（无 issueNumber 且无分支，仅保留 Agent 图标 + done tone）
    const noIssueNoBranchSession = makeAgentSession({
      sessionId: 305,
      projectId: 1,
      projectName: "redwhisk",
      issueId: null,
      issueNumber: null,
      issueTitle: null,
      issueStatus: null,
      title: "纯独立已完成",
      status: "closed",
      isTurnRunning: false,
      attention: "none",
      originBranch: "",
      workspaceBranch: "",
      latestOutput: "构建全部通过",
      lastActiveAt: now - 65 * 86_400_000,
    });
    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar
          {...props}
          allSessions={[...sessions, noIssueNoBranchSession]}
          statusTab="completed"
        />
      </I18nProvider>,
    );
    const doneBtn = screen.getByRole("button", { name: /纯独立已完成/ });
    expect(
      doneBtn.querySelector(".sw-session-row-project .sw-session-time"),
    ).toHaveTextContent("2 个月前");
    const dot4 = doneBtn.querySelector(
      ".sw-session-row-title .sw-session-dot-slot .sw-session-status-dot--done",
    );
    expect(dot4).not.toBeNull();
    expect(dot4).toHaveAttribute("aria-label", "会话状态：已完成");
    const doneMeta = doneBtn.querySelector(".sw-session-meta")!;
    expect(doneMeta.children).toHaveLength(1);
    expect(
      doneMeta.firstElementChild?.classList.contains("sw-session-agent-logo"),
    ).toBe(true);
  });

  it("省略 onRenameSession 时双击与右键不进入行内编辑；传入后仅独立 Session 支持双击与右键内联改名，关联 Issue Session 不触发", async () => {
    const user = userEvent.setup();
    const onRenameSession = vi.fn().mockResolvedValue(undefined);
    const { props, rerender } = renderSidebar({ statusTab: "running" });

    // 默认省略 onRenameSession：双击和右键独立 Session 不进入编辑
    const defaultStandaloneBtn = screen.getByRole("button", {
      name: /修复单窗口布局/,
    });
    await user.dblClick(defaultStandaloneBtn);
    expect(
      screen.queryByRole("textbox", { name: "会话标题" }),
    ).not.toBeInTheDocument();
    fireEvent.contextMenu(defaultStandaloneBtn, { clientX: 20, clientY: 20 });
    expect(
      screen.queryByRole("menuitem", { name: "修改会话标题" }),
    ).not.toBeInTheDocument();

    // 传入 onRenameSession 后：独立 Session 双击进入行内 Input，Escape 取消，Enter 保存
    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar {...props} onRenameSession={onRenameSession} />
      </I18nProvider>,
    );

    await user.dblClick(screen.getByRole("button", { name: /修复单窗口布局/ }));
    const inlineInput = screen.getByRole("textbox", { name: "会话标题" });
    expect(inlineInput).toHaveAttribute("data-slot", "input");
    await user.clear(inlineInput);
    await user.type(inlineInput, "取消标题{Escape}");
    expect(onRenameSession).not.toHaveBeenCalled();

    // 右键打开上下文菜单「修改会话标题」进入行内 Input 并 Enter 提交
    const standaloneBtnAgain = screen.getByRole("button", {
      name: /修复单窗口布局/,
    });
    fireEvent.contextMenu(standaloneBtnAgain, { clientX: 30, clientY: 40 });
    const renameMenuItem = await screen.findByRole("menuitem", {
      name: "修改会话标题",
    });
    await user.click(renameMenuItem);

    const inputFromMenu = await screen.findByRole("textbox", {
      name: "会话标题",
    });
    await user.clear(inputFromMenu);
    await user.type(inputFromMenu, "右键重命名成功{Enter}");
    expect(onRenameSession).toHaveBeenCalledWith(101, "右键重命名成功");

    // 关联 Issue Session（statusTab="review" 中 id=102, issueId=20）不触发双击编辑也不显示右键改名菜单
    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar
          {...props}
          statusTab="review"
          onRenameSession={onRenameSession}
        />
      </I18nProvider>,
    );
    const linkedIssueBtn = screen.getByRole("button", { name: /评审登录流程/ });
    await user.dblClick(linkedIssueBtn);
    expect(
      screen.queryByRole("textbox", { name: "会话标题" }),
    ).not.toBeInTheDocument();
    fireEvent.contextMenu(linkedIssueBtn, { clientX: 40, clientY: 50 });
    expect(
      screen.queryByRole("menuitem", { name: "修改会话标题" }),
    ).not.toBeInTheDocument();
  });

  it("顶部融合窗口条 .sw-sidebar-chrome 具 data-tauri-drag-region 且位于 .sw-sidebar-head 之前；onToggleCollapse 与 isCollapsed 默认/显式分支隔离", async () => {
    const user = userEvent.setup();
    const onToggleCollapse = vi.fn();
    const { container, props, rerender } = renderSidebar();

    const chrome = container.querySelector(".sw-sidebar-chrome");
    const head = container.querySelector(".sw-sidebar-head");
    expect(chrome).not.toBeNull();
    expect(chrome).toHaveAttribute("data-tauri-drag-region");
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

  it("独立 Session 完成 turn 后（isTurnRunning=false）卡片显示进行中蓝点而非运行中绿点", () => {
    const standaloneIdleSession = makeAgentSession({
      sessionId: 1563,
      number: 503,
      projectId: 1,
      projectName: "redwhisk",
      issueId: null,
      issueNumber: null,
      issueTitle: null,
      issueStatus: null,
      title: "Redwhisk Session Status Display Bug",
      status: "running",
      isTurnRunning: false,
      attention: "none",
      displayMode: "json",
      agentType: "antigravity",
    });

    renderSidebar({
      allSessions: [standaloneIdleSession],
      projectScope: 1,
      statusTab: "running",
    });

    const card = screen.getByRole("button", {
      name: /Redwhisk Session Status Display Bug/,
    });
    expect(card.querySelector(".sw-session-running-spinner")).toBeNull();
    expect(card.querySelector(".sw-session-row-output")).toBeNull();
    expect(card.querySelector(".sw-session-status-dot--running")).toBeNull();

    const inProgressDot = card.querySelector(
      ".sw-session-row-title .sw-session-dot-slot .sw-session-status-dot--in-progress",
    );
    expect(inProgressDot).not.toBeNull();
    expect(inProgressDot).toHaveAttribute("aria-label", "会话状态：进行中");
  });

  it("SingleWindowProjectIcon 省略 iconDataUri 默认渲染 Monogram，传入后渲染 img，图片加载失败回退并在新 URI 恢复", () => {
    const { rerender } = render(
      <SingleWindowProjectIcon projectName="super-poet" />,
    );

    const monogram = screen.getByTestId("session-project-monogram");
    expect(monogram).toHaveTextContent("SP");
    expect(monogram).toHaveAttribute("aria-hidden", "true");
    expect(monogram).not.toHaveClass(
      "sw-session-project-monogram--single-glyph",
    );
    expect(screen.queryByTestId("session-project-icon")).toBeNull();

    rerender(<SingleWindowProjectIcon projectName="电子书工坊" />);
    const cjkMonogram = screen.getByTestId("session-project-monogram");
    expect(cjkMonogram).toHaveTextContent("电");
    expect(cjkMonogram).toHaveClass(
      "sw-session-project-monogram--single-glyph",
    );

    const firstUri = "data:image/png;base64,FIRST";
    rerender(
      <SingleWindowProjectIcon
        projectName="super-poet"
        iconDataUri={firstUri}
      />,
    );

    const iconWrapper = screen.getByTestId("session-project-icon");
    const img = iconWrapper.querySelector("img.sw-session-project-icon__img");
    expect(img).not.toBeNull();
    expect(img).toHaveAttribute("alt", "");
    expect(img).toHaveAttribute("aria-hidden", "true");
    expect(img).toHaveAttribute("src", firstUri);
    expect(screen.queryByTestId("session-project-monogram")).toBeNull();

    // 触发 onError 后立即回退 Monogram
    fireEvent.error(img as HTMLImageElement);
    expect(screen.queryByTestId("session-project-icon")).toBeNull();
    expect(screen.getByTestId("session-project-monogram")).toHaveTextContent(
      "SP",
    );

    // 更换为新的有效 URI 后恢复渲染 <img>
    const secondUri = "data:image/svg+xml;base64,SECOND";
    rerender(
      <SingleWindowProjectIcon
        projectName="super-poet"
        iconDataUri={secondUri}
      />,
    );
    const recoveredIcon = screen.getByTestId("session-project-icon");
    const recoveredImg = recoveredIcon.querySelector(
      "img.sw-session-project-icon__img",
    );
    expect(recoveredImg).toHaveAttribute("src", secondUri);
    expect(screen.queryByTestId("session-project-monogram")).toBeNull();
  });

  it("SingleWindowProjectIcon 图片加载失败后切回 null、空字符串或省略 iconDataUri 时仍回退 Monogram", () => {
    const firstUri = "data:image/png;base64,FIRST";
    const { rerender } = render(
      <SingleWindowProjectIcon
        projectName="super-poet"
        iconDataUri={firstUri}
      />,
    );

    const img = screen
      .getByTestId("session-project-icon")
      .querySelector("img.sw-session-project-icon__img");
    expect(img).not.toBeNull();

    // 先触发 error 使 failedUri === firstUri
    fireEvent.error(img as HTMLImageElement);
    expect(screen.queryByTestId("session-project-icon")).toBeNull();
    expect(screen.getByTestId("session-project-monogram")).toHaveTextContent(
      "SP",
    );

    // 切回 null：Boolean(iconDataUri) 为假而 failedUri !== iconDataUri 为真
    rerender(
      <SingleWindowProjectIcon projectName="super-poet" iconDataUri={null} />,
    );
    expect(screen.getByTestId("session-project-monogram")).toHaveTextContent(
      "SP",
    );
    expect(screen.queryByTestId("session-project-icon")).toBeNull();

    // 切为空字符串 ""：同样应由 Boolean(iconDataUri) 门控回退 Monogram
    rerender(
      <SingleWindowProjectIcon projectName="super-poet" iconDataUri="" />,
    );
    expect(screen.getByTestId("session-project-monogram")).toHaveTextContent(
      "SP",
    );
    expect(screen.queryByTestId("session-project-icon")).toBeNull();

    // 省略 iconDataUri（默认 null）：仍保持 Monogram
    rerender(<SingleWindowProjectIcon projectName="super-poet" />);
    expect(screen.getByTestId("session-project-monogram")).toHaveTextContent(
      "SP",
    );
    expect(screen.queryByTestId("session-project-icon")).toBeNull();
  });

  it("SingleWindowSidebar 省略 projectIconsById 默认渲染 Monogram；传入后命中显示仓库图，且 All 与单项目均渲染第 3 行 Issue 与分支", () => {
    const sessions = [
      makeAgentSession({
        sessionId: 401,
        projectId: 1,
        projectName: "redwhisk",
        issueId: 42,
        issueNumber: 42,
        issueTitle: "带图标项目任务",
        issueStatus: "running",
        title: "带图标项目任务",
        status: "running",
        workspaceMode: "worktree",
        workspaceBranch: "feat/icon-42",
      }),
      makeAgentSession({
        sessionId: 402,
        projectId: 2,
        projectName: "acme-api",
        issueId: null,
        issueNumber: null,
        issueTitle: null,
        issueStatus: null,
        title: "回退 Monogram 任务",
        status: "running",
        workspaceMode: "current_branch",
        originBranch: "main",
      }),
    ];

    // 省略 projectIconsById：默认全部回退渲染 Monogram
    const { props, rerender } = renderSidebar({
      allSessions: sessions,
      projectScope: "all",
      statusTab: "running",
    });

    const card1Default = screen.getByRole("button", { name: /带图标项目任务/ });
    expect(
      within(card1Default).getByTestId("session-project-monogram"),
    ).toHaveTextContent("RK");
    expect(
      within(card1Default).queryByTestId("session-project-icon"),
    ).toBeNull();
    // All 态第 3 行同样保留 #issueNumber 与分支名
    const meta1 = card1Default.querySelector(".sw-session-meta")!;
    expect(meta1).toHaveTextContent("#42");
    expect(meta1).toHaveTextContent("feat/icon-42");

    // 传入 projectIconsById：projectId=1 显示仓库图标，projectId=2（值为 null）显示 Monogram
    const iconUri = "data:image/png;base64,REDWHISK";
    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar
          {...props}
          projectScope="all"
          statusTab="running"
          projectIconsById={{ 1: iconUri, 2: null }}
        />
      </I18nProvider>,
    );

    const card1WithIcon = screen.getByRole("button", {
      name: /带图标项目任务/,
    });
    const icon1 = within(card1WithIcon).getByTestId("session-project-icon");
    expect(icon1.querySelector("img")).toHaveAttribute("src", iconUri);
    expect(
      within(card1WithIcon).queryByTestId("session-project-monogram"),
    ).toBeNull();

    const card2Fallback = screen.getByRole("button", {
      name: /回退 Monogram 任务/,
    });
    expect(
      within(card2Fallback).getByTestId("session-project-monogram"),
    ).toHaveTextContent("AA");
    expect(
      within(card2Fallback).queryByTestId("session-project-icon"),
    ).toBeNull();
    expect(card2Fallback.querySelector(".sw-session-meta")).toHaveTextContent(
      "main",
    );

    // 切换单项目作用域：第 1 行仍显示仓库图与项目名
    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar
          {...props}
          projectScope={1}
          statusTab="running"
          projectIconsById={{ 1: iconUri, 2: null }}
        />
      </I18nProvider>,
    );
    const singleScopeCard = screen.getByRole("button", {
      name: /带图标项目任务/,
    });
    expect(
      within(singleScopeCard).getByTestId("session-project-name"),
    ).toHaveTextContent("redwhisk");
    expect(
      within(singleScopeCard)
        .getByTestId("session-project-icon")
        .querySelector("img"),
    ).toHaveAttribute("src", iconUri);
  });

  it("SingleWindowSidebarSessionRow 省略 projectIconDataUri 时默认渲染 Monogram", () => {
    const session = makeAgentSession({
      sessionId: 403,
      projectId: 1,
      projectName: "super-poet",
      issueId: null,
      issueNumber: null,
      issueTitle: null,
      issueStatus: null,
      title: "直接渲染卡片行",
      status: "running",
    });

    render(
      <I18nProvider initialLocale="zh">
        <div role="list">
          <SingleWindowSidebarSessionRow
            session={session}
            isActive={false}
            onSelectSession={vi.fn()}
          />
        </div>
      </I18nProvider>,
    );

    const row = screen.getByRole("button", { name: /直接渲染卡片行/ });
    expect(
      within(row).getByTestId("session-project-monogram"),
    ).toHaveTextContent("SP");
    expect(within(row).queryByTestId("session-project-icon")).toBeNull();
  });
});
