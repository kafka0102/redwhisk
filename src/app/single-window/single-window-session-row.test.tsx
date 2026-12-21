import { useEffect } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../shared/i18n/i18n-instance";
import { I18nProvider } from "../../shared/i18n/i18n";
import { makeAgentSession } from "../../test/agent-session-fixture";
import type { ProjectSummary } from "../app";
import {
  SingleWindowSidebar,
  type SingleWindowSidebarProps,
} from "./single-window-sidebar";
import { SingleWindowSidebarSessionRow } from "./single-window-sidebar-session-row";
import { formatRelativeSessionTime } from "./single-window-types";

const contextMenuSpies = vi.hoisted(() => ({
  mountedCount: 0,
}));

vi.mock("@/components/ui/context-menu", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/ui/context-menu")>();
  function TrackedContextMenu(props: Parameters<typeof actual.ContextMenu>[0]) {
    useEffect(() => {
      contextMenuSpies.mountedCount += 1;
      return () => {
        contextMenuSpies.mountedCount -= 1;
      };
    }, []);
    return <actual.ContextMenu {...props} />;
  }
  return {
    ...actual,
    ContextMenu: TrackedContextMenu,
  };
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

describe("SingleWindowSidebarSessionRow", () => {
  beforeEach(() => {
    contextMenuSpies.mountedCount = 0;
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
    expect(sessionRowBtn.querySelector(".exec-kind-ico--agent")).not.toBeNull();
    expect(
      within(sessionRowBtn).queryByTestId("session-project-monogram"),
    ).toBeNull();
    expect(
      within(sessionRowBtn).queryByTestId("session-project-chip"),
    ).toBeNull();
    expect(sessionRowBtn.querySelector(".sw-project-dot")).toBeNull();
    expect(sessionRowBtn.querySelector(".sw-session-agent")).toBeNull();

    await user.click(sessionRowBtn);
    expect(props.onSelectSession).toHaveBeenCalledWith(props.allSessions[0]);

    await user.click(screen.getByRole("tab", { name: /^Review \(/ }));
    expect(props.onSelectStatusTab).toHaveBeenCalledWith("review");
    await user.click(screen.getByRole("tab", { name: /^运行中 \(/ }));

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

    // 复合布尔门控正例：isDraftActive=false 且 selectedSessionId 命中某行时为 true
    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar
          {...props}
          isDraftActive={false}
          selectedSessionId={101}
        />
      </I18nProvider>,
    );
    expect(
      screen.getByRole("button", { name: /修复单窗口布局/ }),
    ).toHaveAttribute("aria-pressed", "true");

    // 复合布尔门控隔离反例：isDraftActive=false 且 selectedSessionId 与行不一致时为 false
    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar
          {...props}
          isDraftActive={false}
          selectedSessionId={999}
        />
      </I18nProvider>,
    );
    expect(
      screen.getByRole("button", { name: /修复单窗口布局/ }),
    ).toHaveAttribute("aria-pressed", "false");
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
        startedAt: now - 4 * 60_000,
        lastActiveAt: now - 30_000,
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
        startedAt: now - 2 * 3_600_000,
        lastActiveAt: now - 60_000,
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
        startedAt: now - 5 * 86_400_000,
        lastActiveAt: now - 10 * 60_000,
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
        logPath: "/tmp/session-logs/archive/p/s.jsonl",
        isTurnRunning: false,
        attention: "none",
        agentType: "opencode",
        agentProfileName: "OpenCode",
        latestOutput: "构建全部通过",
        startedAt: now - 65 * 86_400_000,
        lastActiveAt: now - 2 * 86_400_000,
      }),
    ];

    const { rerender, props } = renderSidebar({
      allSessions: sessions,
      projectScope: 1,
      statusTab: "all",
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
    expect(rowProject1.querySelector(".exec-kind-ico--agent")).not.toBeNull();
    expect(
      within(rowProject1 as HTMLElement).queryByTestId(
        "session-project-monogram",
      ),
    ).toBeNull();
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
    const dot1 = dotSlot1.querySelector(".exec-dot--running");
    expect(dot1).not.toBeNull();
    expect(dot1).toHaveAttribute("aria-label", "会话状态：运行中");
    expect(rowTitle1.querySelector(".sw-session-title")).toHaveTextContent(
      "运行中任务",
    );

    const rowMeta1 = runningBtn.querySelector(".sw-session-meta")!;
    const agentLogo1 = rowMeta1.querySelector(".sw-session-agent-logo");
    expect(agentLogo1).not.toBeNull();
    expect(agentLogo1?.tagName).toBe("IMG");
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
      ".sw-session-dot-slot .exec-dot--confirm",
    );
    expect(dot2).not.toBeNull();
    expect(dot2).toHaveAttribute("aria-label", "会话状态：输出完成");

    const rowMeta2 = attentionBtn.querySelector(".sw-session-meta")!;
    expect(within(attentionBtn).queryByText("Grok")).toBeNull();
    expect(rowMeta2).not.toHaveTextContent("#");
    expect(rowMeta2).toHaveTextContent("develop");

    // 3) review 卡片（issue=55 无分支 + confirm tone）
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
      ".sw-session-row-title .sw-session-dot-slot .exec-dot--confirm",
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
      logPath: "/tmp/session-logs/archive/p/s.jsonl",
      isTurnRunning: false,
      attention: "none",
      originBranch: "",
      workspaceBranch: "",
      latestOutput: "构建全部通过",
      startedAt: now - 65 * 86_400_000,
      lastActiveAt: now - 2 * 86_400_000,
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
      ".sw-session-row-title .sw-session-dot-slot .exec-dot--done",
    );
    expect(dot4).not.toBeNull();
    expect(dot4).toHaveAttribute("aria-label", "会话状态：已完成");
    const doneMeta = doneBtn.querySelector(".sw-session-meta")!;
    expect(doneMeta.querySelectorAll(".sw-session-agent-logo")).toHaveLength(1);
    expect(doneMeta.querySelector(".exec-item__wt")).toBeNull();
    expect(doneMeta.querySelector(".exec-item__issue-id")).toBeNull();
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
      statusTab: "all",
    });

    const card = screen.getByRole("button", {
      name: /Redwhisk Session Status Display Bug/,
    });
    expect(card.querySelector(".sw-session-running-spinner")).toBeNull();
    expect(card.querySelector(".sw-session-row-output")).toBeNull();
    expect(card.querySelector(".sw-session-status-dot--running")).toBeNull();
    expect(card.querySelector(".exec-dot--running")).toBeNull();

    const activeDot = card.querySelector(
      ".sw-session-row-title .sw-session-dot-slot .exec-dot--in-progress",
    );
    expect(activeDot).not.toBeNull();
    expect(activeDot).toHaveAttribute("aria-label", "会话状态：进行中");
  });

  it("关联 running Issue 的会话在 turn 空闲（isTurnRunning=false）时显示进行中蓝点，活跃时显示运行中绿点", () => {
    const idleLinkedSession = makeAgentSession({
      sessionId: 1792,
      number: 136,
      projectId: 1,
      projectName: "redwhisk",
      issueId: 1714,
      issueNumber: 129,
      issueTitle: "[系统风险] 风险领域与风险类型分类配置管理",
      issueStatus: "running",
      title: null,
      status: "running",
      isTurnRunning: false,
      attention: "none",
      displayMode: "json",
      agentType: "antigravity",
      sessionKind: "single_execution",
    });

    const { rerender, props } = renderSidebar({
      allSessions: [idleLinkedSession],
      projectScope: 1,
      statusTab: "all",
    });

    const idleCard = screen.getByRole("button", {
      name: /风险领域与风险类型分类配置管理/,
    });
    expect(idleCard.querySelector(".exec-dot--running")).toBeNull();
    const inProgressDot = idleCard.querySelector(
      ".sw-session-row-title .sw-session-dot-slot .exec-dot--in-progress",
    );
    expect(inProgressDot).not.toBeNull();
    expect(inProgressDot).toHaveAttribute("aria-label", "会话状态：进行中");

    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar
          {...props}
          allSessions={[{ ...idleLinkedSession, isTurnRunning: true }]}
        />
      </I18nProvider>,
    );

    const activeCard = screen.getByRole("button", {
      name: /风险领域与风险类型分类配置管理/,
    });
    expect(activeCard.querySelector(".exec-dot--in-progress")).toBeNull();
    const runningDot = activeCard.querySelector(
      ".sw-session-row-title .sw-session-dot-slot .exec-dot--running",
    );
    expect(runningDot).not.toBeNull();
    expect(runningDot).toHaveAttribute("aria-label", "会话状态：运行中");
  });

  it("SingleWindowSidebarSessionRow 英文环境显示对应执行形态 tooltip 文案", () => {
    const teamSession = makeAgentSession({
      sessionId: 501,
      title: "English team task",
      issueTitle: "English team task",
      status: "running",
    });

    const { rerender } = render(
      <I18nProvider initialLocale="en">
        <div role="list">
          <SingleWindowSidebarSessionRow
            session={teamSession}
            executionMeta={{ kind: "team", stageLabel: "Review" }}
            isActive={false}
            onSelectSession={vi.fn()}
          />
        </div>
      </I18nProvider>,
    );

    expect(
      screen
        .getByRole("button", { name: /English team task/ })
        .querySelector(".exec-kind-ico--team"),
    ).toHaveAttribute("title", "Team execution");

    rerender(
      <I18nProvider initialLocale="en">
        <div role="list">
          <SingleWindowSidebarSessionRow
            session={teamSession}
            isActive={false}
            onSelectSession={vi.fn()}
          />
        </div>
      </I18nProvider>,
    );

    expect(
      screen
        .getByRole("button", { name: /English team task/ })
        .querySelector(".exec-kind-ico--agent"),
    ).toHaveAttribute("title", "Single agent");
  });

  it("SingleWindowSidebarSessionRow 小队模式无工作树时仅展示阶段文案且不渲染分隔点", () => {
    const session = makeAgentSession({
      sessionId: 502,
      title: "无工作树小队卡片",
      issueTitle: "无工作树小队卡片",
      workspaceMode: "current_branch",
      originBranch: "main",
      workspaceBranch: "main",
    });

    render(
      <I18nProvider initialLocale="zh">
        <div role="list">
          <SingleWindowSidebarSessionRow
            session={session}
            executionMeta={{ kind: "team", stageLabel: "开发中" }}
            isActive={false}
            onSelectSession={vi.fn()}
          />
        </div>
      </I18nProvider>,
    );

    const card = screen.getByRole("button", { name: /无工作树小队卡片/ });
    expect(card.querySelector(".exec-item__stage")).toHaveTextContent("开发中");
    expect(card.querySelector(".exec-item__sep")).toBeNull();
    expect(card.querySelector(".exec-item__wt")).toBeNull();
  });

  it("SingleWindowSidebar 隐藏 main 分支芯片并在 All 与单项目态均渲染第 3 行 Issue 与非 main Worktree", () => {
    const sessions = [
      makeAgentSession({
        sessionId: 401,
        projectId: 1,
        projectName: "redwhisk",
        issueId: 42,
        issueNumber: 42,
        issueTitle: "带分支项目任务",
        issueStatus: "running",
        title: "带分支项目任务",
        status: "running",
        isTurnRunning: true,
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
        title: "主分支独立任务",
        status: "running",
        isTurnRunning: true,
        workspaceMode: "current_branch",
        originBranch: "main",
      }),
    ];

    const { props, rerender } = renderSidebar({
      allSessions: sessions,
      projectScope: "all",
      statusTab: "running",
    });

    const card1 = screen.getByRole("button", { name: /带分支项目任务/ });
    expect(within(card1).queryByTestId("session-project-icon")).toBeNull();
    expect(within(card1).queryByTestId("session-project-monogram")).toBeNull();
    const meta1 = card1.querySelector(".sw-session-meta")!;
    expect(meta1).toHaveTextContent("#42");
    expect(meta1).toHaveTextContent("feat/icon-42");

    const card2 = screen.getByRole("button", { name: /主分支独立任务/ });
    expect(card2.querySelector(".exec-item__wt")).toBeNull();
    expect(card2.querySelector(".sw-session-meta")).not.toHaveTextContent(
      "main",
    );

    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar {...props} projectScope={1} statusTab="running" />
      </I18nProvider>,
    );
    const singleScopeCard = screen.getByRole("button", {
      name: /带分支项目任务/,
    });
    expect(
      within(singleScopeCard).getByTestId("session-project-name"),
    ).toHaveTextContent("redwhisk");
    expect(singleScopeCard.querySelector(".exec-item__wt")).toHaveTextContent(
      "feat/icon-42",
    );
  });

  it("SingleWindowSidebarSessionRow 省略 executionMeta 与 hasUnreadAttention 时按默认形态渲染且无扫光", () => {
    const session = makeAgentSession({
      sessionId: 403,
      projectId: 1,
      projectName: "super-poet",
      issueId: null,
      issueNumber: null,
      issueTitle: null,
      issueStatus: null,
      sessionKind: "standalone",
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
    expect(row).not.toHaveClass("exec-item--attention");
    expect(row.querySelector(".exec-kind-ico--chat")).not.toBeNull();
    expect(within(row).queryByTestId("session-project-monogram")).toBeNull();
    expect(within(row).queryByTestId("session-project-icon")).toBeNull();
  });

  it("关联 review Issue 的会话空闲时渲染橘红待确认点，恢复运行 turn 后切回绿色运行点（session 1807）", () => {
    const reviewSession = makeAgentSession({
      sessionId: 1807,
      number: 139,
      projectId: 2,
      projectName: "itsm-risk",
      issueId: 1775,
      issueNumber: 139,
      issueTitle: "[变更管理] 设计变更管理 MySQL 表结构与服务底座",
      issueStatus: "review",
      title: null,
      status: "running",
      isTurnRunning: false,
      attention: "none",
      displayMode: "json",
      agentType: "antigravity",
      sessionKind: "single_execution",
    });

    const { rerender, props } = renderSidebar({
      allSessions: [reviewSession],
      projectScope: "all",
      statusTab: "all",
    });

    const confirmCard = screen.getByRole("button", {
      name: /设计变更管理 MySQL 表结构与服务底座/,
    });
    const confirmDot = confirmCard.querySelector(
      ".sw-session-row-title .sw-session-dot-slot .exec-dot--confirm",
    );
    expect(confirmDot).not.toBeNull();
    expect(confirmDot).toHaveAttribute("aria-label", "会话状态：待验收");
    expect(confirmCard.querySelector(".exec-dot--running")).toBeNull();

    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar
          {...props}
          allSessions={[{ ...reviewSession, isTurnRunning: true }]}
        />
      </I18nProvider>,
    );

    const runningCard = screen.getByRole("button", {
      name: /设计变更管理 MySQL 表结构与服务底座/,
    });
    const runningDot = runningCard.querySelector(
      ".sw-session-row-title .sw-session-dot-slot .exec-dot--running",
    );
    expect(runningDot).not.toBeNull();
    expect(runningDot).toHaveAttribute("aria-label", "会话状态：运行中");
    expect(runningCard.querySelector(".exec-dot--confirm")).toBeNull();
  });

  it("SingleWindowSidebarSessionRow 卡片时间仅使用 startedAt，lastActiveAt 刷新不改变右上角时间", () => {
    const now = Date.now();
    const session = makeAgentSession({
      sessionId: 1901,
      projectId: 1,
      projectName: "redwhisk",
      issueId: null,
      issueNumber: null,
      issueTitle: null,
      issueStatus: null,
      title: "开始时间稳定卡片",
      status: "running",
      isTurnRunning: true,
      startedAt: now - 15 * 60_000,
      lastActiveAt: now - 5_000,
    });

    const { rerender } = render(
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

    const card = screen.getByRole("button", { name: /开始时间稳定卡片/ });
    expect(card.querySelector(".sw-session-time")).toHaveTextContent(
      "15 分钟前",
    );

    rerender(
      <I18nProvider initialLocale="zh">
        <div role="list">
          <SingleWindowSidebarSessionRow
            session={{ ...session, lastActiveAt: now - 1_000 }}
            isActive={false}
            onSelectSession={vi.fn()}
          />
        </div>
      </I18nProvider>,
    );

    expect(
      screen
        .getByRole("button", { name: /开始时间稳定卡片/ })
        .querySelector(".sw-session-time"),
    ).toHaveTextContent("15 分钟前");
  });

  it("SingleWindowSidebarSessionRow 在 startedAt <= 0 或 NaN 时不回退 lastActiveAt 且不渲染时间节点", () => {
    const now = Date.now();
    const baseSession = makeAgentSession({
      sessionId: 1902,
      projectId: 1,
      projectName: "redwhisk",
      issueId: null,
      issueNumber: null,
      issueTitle: null,
      issueStatus: null,
      title: "无效开始时间卡片",
      status: "running",
      startedAt: 0,
      lastActiveAt: now - 5_000,
    });

    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <div role="list">
          <SingleWindowSidebarSessionRow
            session={baseSession}
            isActive={false}
            onSelectSession={vi.fn()}
          />
        </div>
      </I18nProvider>,
    );

    expect(
      screen
        .getByRole("button", { name: /无效开始时间卡片/ })
        .querySelector(".sw-session-time"),
    ).toBeNull();

    for (const invalidStartedAt of [-100, Number.NaN]) {
      rerender(
        <I18nProvider initialLocale="zh">
          <div role="list">
            <SingleWindowSidebarSessionRow
              session={{ ...baseSession, startedAt: invalidStartedAt }}
              isActive={false}
              onSelectSession={vi.fn()}
            />
          </div>
        </I18nProvider>,
      );

      expect(
        screen
          .getByRole("button", { name: /无效开始时间卡片/ })
          .querySelector(".sw-session-time"),
      ).toBeNull();
    }
  });

  it("独立会话行默认不挂载 ContextMenu，右键后打开重命名菜单、Escape 关闭后卸载、点击重命名进入编辑并卸载", async () => {
    const user = userEvent.setup();
    const onRenameSession = vi.fn().mockResolvedValue(undefined);
    const session = makeAgentSession({
      sessionId: 2001,
      projectId: 1,
      projectName: "redwhisk",
      issueId: null,
      issueNumber: null,
      issueTitle: null,
      issueStatus: null,
      title: "按需菜单会话",
      status: "running",
      isTurnRunning: true,
    });

    render(
      <I18nProvider initialLocale="zh">
        <div role="list">
          <SingleWindowSidebarSessionRow
            session={session}
            isActive={false}
            onSelectSession={vi.fn()}
            onRenameSession={onRenameSession}
          />
        </div>
      </I18nProvider>,
    );

    expect(contextMenuSpies.mountedCount).toBe(0);
    expect(
      document.querySelector('[data-slot="context-menu-content"]'),
    ).toBeNull();

    const rowBtn = screen.getByRole("button", { name: /按需菜单会话/ });
    fireEvent.contextMenu(rowBtn, { clientX: 30, clientY: 40 });
    expect(
      await screen.findByRole("menuitem", { name: "修改会话标题" }),
    ).toBeInTheDocument();
    expect(contextMenuSpies.mountedCount).toBe(1);

    await user.keyboard("{Escape}");
    expect(
      screen.queryByRole("menuitem", { name: "修改会话标题" }),
    ).not.toBeInTheDocument();
    expect(contextMenuSpies.mountedCount).toBe(0);

    fireEvent.contextMenu(rowBtn, { clientX: 30, clientY: 40 });
    const renameMenuItem = await screen.findByRole("menuitem", {
      name: "修改会话标题",
    });
    expect(contextMenuSpies.mountedCount).toBe(1);
    await user.click(renameMenuItem);

    expect(
      await screen.findByRole("textbox", { name: "会话标题" }),
    ).toBeInTheDocument();
    expect(contextMenuSpies.mountedCount).toBe(0);
  });

  it("已打开重命名菜单后 canRename 翻转为 false 时立即卸载 ContextMenu", async () => {
    const onSelectSession = vi.fn();
    const onRenameSession = vi.fn().mockResolvedValue(undefined);
    const session = makeAgentSession({
      sessionId: 2002,
      projectId: 1,
      projectName: "redwhisk",
      issueId: null,
      issueNumber: null,
      issueTitle: null,
      issueStatus: null,
      title: "权限翻转会话",
      status: "running",
      isTurnRunning: true,
    });

    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <div role="list">
          <SingleWindowSidebarSessionRow
            session={session}
            isActive={false}
            onSelectSession={onSelectSession}
            onRenameSession={onRenameSession}
          />
        </div>
      </I18nProvider>,
    );

    const rowBtn = screen.getByRole("button", { name: /权限翻转会话/ });
    fireEvent.contextMenu(rowBtn, { clientX: 30, clientY: 40 });
    expect(
      await screen.findByRole("menuitem", { name: "修改会话标题" }),
    ).toBeInTheDocument();
    expect(contextMenuSpies.mountedCount).toBe(1);

    rerender(
      <I18nProvider initialLocale="zh">
        <div role="list">
          <SingleWindowSidebarSessionRow
            session={session}
            isActive={false}
            onSelectSession={onSelectSession}
          />
        </div>
      </I18nProvider>,
    );

    expect(contextMenuSpies.mountedCount).toBe(0);
    expect(
      screen.queryByRole("menuitem", { name: "修改会话标题" }),
    ).not.toBeInTheDocument();
  });
});
