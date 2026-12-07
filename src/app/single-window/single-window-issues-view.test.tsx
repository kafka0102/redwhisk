import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { listAgentSessions } from "../../features/agents/agent-session-commands";
import { AGENT_SESSION_LIST_CHANGED_EVENT } from "../../features/agents/agent-session-events";
import { ISSUE_PAGE_SIZE } from "../../features/issues/issue-activity-types";
import {
  getIssueWorktreeStatus,
  getProjectGitBranches,
  listIssues,
  type IssueRecord,
} from "../../features/issues/issue-commands";
import { ISSUE_SYNC_CHANGED_EVENT } from "../../features/issues/issue-mirror-commands";
import { resetIssuePageStateCacheForTests } from "../../features/issues/issues-activity-cache";
import {
  initializeLocalData,
  listProjects,
} from "../../features/project/project-commands";
import { getProjectIssueSourceSettings } from "../../features/settings/issue-source-commands";
import {
  listAgentProfiles,
  listProjectLabels,
  listSavedAgentSkills,
} from "../../features/settings/settings-commands";
import { ensureProjectTerminals } from "../../features/terminals/project-terminal-commands";
import { I18nProvider } from "../../shared/i18n/i18n";
import { PROJECT_LIST_CHANGED_EVENT } from "../../shared/commands/project-management-commands";
import { WindowModeProvider } from "../../shared/window-mode/window-mode-context";
import {
  DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS,
  makeEmptyAgentProfileListResponse,
  makeEmptyEnsureProjectTerminalsResult,
  makeEmptyProjectLabelListResponse,
  makeEmptySavedAgentSkillListResponse,
  makeSingleWindowAgentProfile,
  makeSingleWindowProjectItem,
  makeStandaloneSession,
} from "./single-window-test-fixtures";
import { SingleWindowWorkbenchApp } from "./single-window-workbench-app";

const tauriEventMocks = vi.hoisted(() => ({
  listeners: [] as Array<{
    eventName: string;
    callback: (event: { payload: unknown }) => void;
  }>,
  unlisten: vi.fn(),
}));

const sessionOpenIssueMock = vi.hoisted(() => ({
  trigger: null as
    | null
    | ((req: {
        issueId: number;
        projectId: number;
        sessionId: number;
      }) => void),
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
vi.mock("../../features/agents/agent-session-commands", () => ({
  listAgentSessions: vi.fn(),
  updateAgentSessionTitle: vi.fn(),
}));
vi.mock("../../features/issues/issue-commands", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../features/issues/issue-commands")
    >();
  return {
    ...actual,
    getIssueWorktreeStatus: vi.fn(),
    getProjectGitBranches: vi.fn(),
    listIssues: vi.fn(),
  };
});
vi.mock("../../features/settings/issue-source-commands", () => ({
  getProjectIssueSourceSettings: vi.fn(),
}));
vi.mock("../../features/settings/settings-commands", () => ({
  listAgentProfiles: vi.fn(),
  listProjectLabels: vi.fn(),
  listSavedAgentSkills: vi.fn(),
}));
vi.mock("../../features/terminals/project-terminal-commands", () => ({
  ensureProjectTerminals: vi.fn(),
}));
vi.mock("../../features/project/project-commands", () => ({
  createProject: vi.fn(),
  getProjectIcon: vi.fn(async ({ projectId }: { projectId: number }) => ({
    projectId,
    dataUri: null,
  })),
  initializeLocalData: vi.fn(),
  listProjects: vi.fn(),
  validateProjectRepoPath: vi.fn(),
}));
vi.mock("../../features/agents/single-window/single-window-draft-view", () => ({
  SingleWindowDraftView: () => <div data-testid="mock-draft-view" />,
}));
vi.mock(
  "../../features/agents/single-window/single-window-sessions-pane",
  () => ({
    SingleWindowSessionsPane: ({
      onOpenIssue,
    }: {
      onOpenIssue?: (req: {
        issueId: number;
        projectId: number;
        sessionId: number;
      }) => void;
    }) => {
      sessionOpenIssueMock.trigger = onOpenIssue ?? null;
      return (
        <div data-testid="mock-sessions-pane">
          <button
            type="button"
            onClick={() =>
              onOpenIssue?.({ issueId: 201, projectId: 2, sessionId: 500 })
            }
          >
            从会话打开 Beta Issue
          </button>
        </div>
      );
    },
  }),
);
vi.mock("../../features/settings/unified-settings-activity", () => ({
  UnifiedSettingsActivity: () => <div data-testid="mock-unified-settings" />,
}));

function makeIssue(overrides: Partial<IssueRecord> = {}): IssueRecord {
  return {
    id: 101,
    number: 42,
    projectId: 1,
    title: "全局看板测试 Issue",
    description: "",
    attachments: [],
    labels: [],
    status: "backlog",
    linkedSessionId: null,
    linkedSessionStatus: null,
    linkedSessionAttention: null,
    linkedSessionLogPath: null,
    linkedSessionLatestOutput: null,
    linkedSessionAgentProfileId: null,
    linkedSessionDisplayMode: null,
    linkedSessionProviderSessionId: null,
    linkedSessionAgentType: null,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    statusChangedAt: 1_700_000_000_000,
    ...overrides,
  };
}

function renderWorkbench() {
  return render(
    <I18nProvider initialLocale="zh">
      <WindowModeProvider
        initialState={{
          runningWindowMode: "single",
          savedWindowMode: "single",
        }}
      >
        <SingleWindowWorkbenchApp />
      </WindowModeProvider>
    </I18nProvider>,
  );
}

function emitTauriEvent(eventName: string, payload: unknown) {
  for (const listener of [...tauriEventMocks.listeners]) {
    if (listener.eventName === eventName) {
      listener.callback({ payload });
    }
  }
}

describe("SingleWindowIssuesView (All 态全局聚合与下钻)", () => {
  beforeAll(async () => {
    // IssueEditablePage / IssueReadOnlyPage 为 React.lazy 动态 chunk；全量并行下首次冷加载易突破 waitFor 默认 1s 超时，预热模块缓存消除抖动。
    await import("../../features/issues/issue-detail/issue-editable-page");
    await import("../../features/issues/issue-detail/issue-read-only-page");
  });

  beforeEach(() => {
    vi.clearAllMocks();
    tauriEventMocks.listeners.length = 0;
    sessionOpenIssueMock.trigger = null;
    resetIssuePageStateCacheForTests();
    vi.mocked(initializeLocalData).mockResolvedValue({
      databaseExists: true,
      currentVersion: "1",
      appliedVersions: ["1"],
    });
    vi.mocked(listProjects).mockResolvedValue({
      projects: [
        makeSingleWindowProjectItem(1, "Alpha"),
        makeSingleWindowProjectItem(2, "Beta"),
      ],
    });
    vi.mocked(listAgentSessions).mockResolvedValue({
      sessions: [
        makeStandaloneSession({
          sessionId: 500,
          projectId: 2,
          projectName: "Beta",
          title: "Beta 会话",
        }),
      ],
    });
    vi.mocked(getProjectIssueSourceSettings).mockResolvedValue(
      DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS,
    );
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
    vi.mocked(listAgentProfiles).mockImplementation(async (input) =>
      input.scope === "global"
        ? makeEmptyAgentProfileListResponse([makeSingleWindowAgentProfile()])
        : makeEmptyAgentProfileListResponse(),
    );
    vi.mocked(listProjectLabels).mockResolvedValue(
      makeEmptyProjectLabelListResponse(),
    );
    vi.mocked(listSavedAgentSkills).mockResolvedValue(
      makeEmptySavedAgentSkillListResponse(),
    );
    vi.mocked(ensureProjectTerminals).mockResolvedValue(
      makeEmptyEnsureProjectTerminalsResult(),
    );
    vi.mocked(listIssues).mockImplementation(async (input) => {
      if (input.projectId === null) {
        return {
          issues: [
            makeIssue({
              id: 101,
              projectId: 1,
              number: 11,
              title: "Alpha 待办任务",
            }),
            makeIssue({
              id: 201,
              projectId: 2,
              number: 22,
              title: "Beta 运行中任务",
              status: "running",
              linkedSessionId: 500,
            }),
          ],
          statusTotals: { backlog: 1, running: 1, review: 0, completed: 0 },
        };
      }
      if (input.projectId === 1) {
        return {
          issues: [
            makeIssue({
              id: 101,
              projectId: 1,
              number: 11,
              title: "Alpha 待办任务",
            }),
          ],
          statusTotals: { backlog: 1, running: 0, review: 0, completed: 0 },
        };
      }
      return {
        issues: [
          makeIssue({
            id: 201,
            projectId: 2,
            number: 22,
            title: "Beta 运行中任务",
            status: "running",
            linkedSessionId: 500,
          }),
        ],
        statusTotals: { backlog: 0, running: 1, review: 0, completed: 0 },
      };
    });
  });

  it("All 态冷启动切换 Issues 视图时应渲染全局聚合看板并显示项目 badge", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("Beta 会话")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Issues" }));

    await waitFor(() => {
      expect(listIssues).toHaveBeenCalledWith({
        projectId: null,
        perStatusLimit: ISSUE_PAGE_SIZE,
      });
    });

    const board = await screen.findByRole("region", {
      name: "全局 Issues 看板",
    });
    expect(within(board).getByText("Alpha 待办任务")).toBeInTheDocument();
    expect(within(board).getByText("Alpha")).toBeInTheDocument();
    expect(within(board).getByText("Beta 运行中任务")).toBeInTheDocument();
    expect(within(board).getByText("Beta")).toBeInTheDocument();
  });

  it("AC-7: 全局看板卡片在真实集成中将项目徽标留在第一行且来源图标与 #11/#22 在标题左侧", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("Beta 会话")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Issues" }));

    const board = await screen.findByRole("region", {
      name: "全局 Issues 看板",
    });

    const alphaCard = within(board)
      .getByRole("button", { name: "Alpha 待办任务" })
      .closest(".issue-card__shell");
    const betaCard = within(board)
      .getByRole("button", { name: "Beta 运行中任务" })
      .closest(".issue-card__shell");
    expect(alphaCard).not.toBeNull();
    expect(betaCard).not.toBeNull();

    for (const [card, projectName, issueIdText, titleText] of [
      [alphaCard, "Alpha", "#11", "Alpha 待办任务"],
      [betaCard, "Beta", "#22", "Beta 运行中任务"],
    ] as const) {
      const metaRow = card?.querySelector(".issue-card__meta-row");
      expect(metaRow).not.toBeNull();
      const idLine = metaRow?.querySelector(":scope > .issue-card__id-line");
      expect(idLine).not.toBeNull();
      const projectBadge = idLine?.querySelector(".sw-issue-project-badge");
      expect(projectBadge).toHaveTextContent(projectName);
      expect(idLine?.children).toHaveLength(1);
      expect(idLine?.children[0]).toBe(projectBadge);
      expect(idLine?.querySelector(".issue-source-mark")).toBeNull();
      expect(idLine?.querySelector(".issue-card__id")).toBeNull();
      expect(metaRow?.querySelector(".issue-source-mark")).toBeNull();
      expect(metaRow?.querySelector(".issue-card__id")).toBeNull();

      const titleRow = card?.querySelector(
        ".issue-card__body > .issue-card__title-row",
      );
      const identity = titleRow?.querySelector(
        ":scope > .issue-card__title-identity",
      );
      const title = titleRow?.querySelector(":scope > .issue-card__title");
      expect(identity?.querySelector(".issue-source-mark")).not.toBeNull();
      expect(identity?.querySelector(".issue-card__id")).toHaveTextContent(
        issueIdText,
      );
      expect(title).toHaveTextContent(titleText);
      expect(titleRow?.children[0]).toBe(identity);
      expect(titleRow?.children[1]).toBe(title);
    }
  });

  it("无项目时进入 Issues 视图应显示项目引导", async () => {
    const user = userEvent.setup();
    vi.mocked(listProjects).mockResolvedValue({ projects: [] });
    renderWorkbench();

    await waitFor(() => {
      expect(listProjects).toHaveBeenCalled();
    });

    await user.click(screen.getByRole("button", { name: "Issues" }));
    expect(
      await screen.findByRole("region", { name: "选择一个项目以继续" }),
    ).toBeInTheDocument();
  });

  it("单项目范围切到 Issues 直接渲染完整 IssuesActivity 且卡片无项目 badge", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("Beta 会话")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "Alpha" }));
    await user.click(screen.getByRole("button", { name: "Issues" }));

    await waitFor(() => {
      expect(listIssues).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: 1 }),
      );
    });
    expect(
      screen.queryByRole("region", { name: "全局 Issues 看板" }),
    ).not.toBeInTheDocument();
    const kanban = await screen.findByRole("region", { name: "Issues 看板" });
    expect(within(kanban).getByText("Alpha 待办任务")).toBeInTheDocument();
    expect(within(kanban).queryByText("Alpha")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "← 全部 Issues" }),
    ).not.toBeInTheDocument();
  });

  it("列内滚动到底部加载更多按 projectId: null 请求并追加卡片", async () => {
    const firstPage = Array.from({ length: ISSUE_PAGE_SIZE }, (_, index) =>
      makeIssue({
        id: 1000 + index,
        projectId: 1,
        number: index + 1,
        title: `分页任务 ${index + 1}`,
        status: "backlog",
        statusChangedAt: 1_700_000_100_000 - index,
      }),
    );
    const secondPage = [
      makeIssue({
        id: 2001,
        projectId: 2,
        number: 99,
        title: "第二页追加任务",
        status: "backlog",
        statusChangedAt: 1_699_000_000_000,
      }),
    ];

    vi.mocked(listIssues).mockImplementation(async (input) => {
      if (input.projectId === null && input.offset === ISSUE_PAGE_SIZE) {
        return { issues: secondPage };
      }
      return {
        issues: firstPage,
        statusTotals: {
          backlog: ISSUE_PAGE_SIZE + 1,
          running: 0,
          review: 0,
          completed: 0,
        },
      };
    });

    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("Beta 会话")).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: "Issues" }));

    await waitFor(() => {
      expect(screen.getByText("分页任务 1")).toBeInTheDocument();
    });

    const backlogLane = screen.getByRole("region", { name: "待办" });
    const cardsList = within(backlogLane).getByRole("list");
    Object.defineProperty(cardsList, "scrollHeight", {
      value: 1000,
      configurable: true,
    });
    Object.defineProperty(cardsList, "clientHeight", {
      value: 400,
      configurable: true,
    });
    Object.defineProperty(cardsList, "scrollTop", {
      value: 560,
      configurable: true,
    });
    fireEvent.scroll(cardsList);

    await waitFor(() => {
      expect(listIssues).toHaveBeenCalledWith({
        projectId: null,
        status: "backlog",
        limit: ISSUE_PAGE_SIZE,
        offset: ISSUE_PAGE_SIZE,
      });
    });
    expect(await screen.findByText("第二页追加任务")).toBeInTheDocument();
  });

  it("点击卡片下钻到对应项目详情、点返回条回到聚合看板；点击侧栏 Issues 图标或切换 scope 清空下钻", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("Beta 会话")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Issues" }));
    await user.click(
      await screen.findByRole("button", { name: "Alpha 待办任务" }),
    );

    const backButton = await screen.findByRole("button", {
      name: "← 全部 Issues",
    });
    expect(backButton).toBeInTheDocument();
    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: /Alpha 待办任务/ }),
      ).toBeInTheDocument();
    });

    // 点返回条回到聚合看板
    await user.click(backButton);
    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();

    // 再次下钻后，点击侧栏 Issues 图标清空下钻
    await user.click(
      await screen.findByRole("button", { name: "Alpha 待办任务" }),
    );
    expect(
      await screen.findByRole("button", { name: "← 全部 Issues" }),
    ).toBeInTheDocument();

    const nav = screen.getByRole("navigation", { name: "主导航" });
    await user.click(within(nav).getByRole("button", { name: "Issues" }));
    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();

    // 再次下钻后，切换 projectScope 也清空下钻
    await user.click(
      await screen.findByRole("button", { name: "Alpha 待办任务" }),
    );
    expect(
      await screen.findByRole("button", { name: "← 全部 Issues" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "Beta" }));
    expect(
      screen.queryByRole("button", { name: "← 全部 Issues" }),
    ).not.toBeInTheDocument();
    expect(await screen.findByText("Beta 运行中任务")).toBeInTheDocument();
  });

  it("点击全局看板卡片启动按钮下钻并直接弹出启动对话框；不可启动卡片无启动按钮", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("Beta 会话")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Issues" }));
    await waitFor(() => {
      expect(screen.getByText("Alpha 待办任务")).toBeInTheDocument();
    });

    expect(
      screen.queryByRole("button", { name: /运行 Beta 运行中任务/ }),
    ).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "运行 Alpha 待办任务" }),
    );

    expect(
      await screen.findByRole("button", { name: "← 全部 Issues" }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });
  });

  it("All 态点击新建弹出项目选择 Popover（支持搜索与键盘选择），选定后下钻并进入新建页", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("Beta 会话")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Issues" }));
    await waitFor(() => {
      expect(screen.getByText("Alpha 待办任务")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "新建" }));
    const listbox = await screen.findByRole("listbox", {
      name: "选择新建 Issue 的项目",
    });
    expect(
      within(listbox).getByRole("option", { name: "Alpha" }),
    ).toBeInTheDocument();
    expect(
      within(listbox).getByRole("option", { name: "Beta" }),
    ).toBeInTheDocument();

    const searchInput = screen.getByRole("textbox", { name: "搜索项目…" });
    await user.type(searchInput, "Be");
    expect(
      within(listbox).queryByRole("option", { name: "Alpha" }),
    ).not.toBeInTheDocument();
    expect(
      within(listbox).getByRole("option", { name: "Beta" }),
    ).toBeInTheDocument();

    await user.keyboard("{Enter}");

    expect(
      await screen.findByRole("button", { name: "← 全部 Issues" }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(document.querySelector('input[name="title"]')).toBeInTheDocument();
    });
    expect(listIssues).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 2 }),
    );
  });

  it("projectScope 为其它项目时从 Session 打开目标项目 Issue 会先切回 All 再下钻", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("Beta 会话")).toBeInTheDocument();
    });

    // 先过滤到 Alpha (projectId=1)
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "Alpha" }));

    // 在 SessionsPane 触发打开 Beta (projectId=2) 的 Issue 201
    await user.click(
      screen.getByRole("button", { name: "从会话打开 Beta Issue" }),
    );

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /^所有项目$/ }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "← 全部 Issues" }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("heading", { name: /Beta 运行中任务/ }),
      ).toBeInTheDocument();
    });
  });

  it("收到 agent-session-list-changed 与 issue-sync-changed 事件时防抖重载全局看板，卸载后清理订阅", async () => {
    const user = userEvent.setup();
    const { unmount } = renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("Beta 会话")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Issues" }));
    await waitFor(() => {
      expect(listIssues).toHaveBeenCalledTimes(1);
    });

    await act(async () => {
      emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
        projectId: 1,
        sessionId: 10,
        reason: "turn_started",
      });
    });

    await waitFor(() => {
      expect(listIssues).toHaveBeenCalledTimes(2);
    });

    await act(async () => {
      emitTauriEvent(ISSUE_SYNC_CHANGED_EVENT, { projectId: 2 });
    });

    await waitFor(() => {
      expect(listIssues).toHaveBeenCalledTimes(3);
    });

    await act(async () => {
      emitTauriEvent(PROJECT_LIST_CHANGED_EVENT, {
        projectId: 2,
        reason: "global_visibility_changed",
      });
    });

    await waitFor(() => {
      expect(listIssues).toHaveBeenCalledTimes(4);
    });

    unmount();
    expect(tauriEventMocks.unlisten).toHaveBeenCalled();
  });

  it("全局 Issues 看板顶栏与单项目下钻条 .sw-issues-drill-bar 均具备 data-tauri-drag-region", async () => {
    const user = userEvent.setup();
    vi.mocked(listIssues).mockResolvedValue({
      issues: [
        makeIssue({
          id: 301,
          projectId: 2,
          title: "Beta 拖拽验证任务",
          status: "running",
        }),
      ],
      statusTotals: { backlog: 0, running: 1, review: 0, completed: 0 },
    });

    const { container } = renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("Beta 会话")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Issues" }));

    await waitFor(() => {
      expect(screen.getByText("Beta 拖拽验证任务")).toBeInTheDocument();
    });
    const globalHeader = container.querySelector(
      ".sw-global-issues-shell > .issue-surface-header",
    );
    expect(globalHeader).not.toBeNull();
    expect(globalHeader).toHaveAttribute("data-tauri-drag-region");

    await user.click(screen.getByRole("button", { name: /Beta 拖拽验证任务/ }));
    await waitFor(() => {
      expect(container.querySelector(".sw-issues-drill-bar")).not.toBeNull();
    });
    expect(container.querySelector(".sw-issues-drill-bar")).toHaveAttribute(
      "data-tauri-drag-region",
    );
  });

  it("全局 Issues 看板存在 12 个项目时，点击新建可通过键盘导航滚动至第 11 项并进入该项目新建页", async () => {
    const user = userEvent.setup();
    const twelveProjects = Array.from({ length: 12 }, (_, index) =>
      makeSingleWindowProjectItem(index + 1, `IssueProject-${index + 1}`),
    );
    vi.mocked(listProjects).mockResolvedValue({
      projects: twelveProjects,
    });

    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
    const scrollIntoViewMock = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      writable: true,
      value: scrollIntoViewMock,
    });

    try {
      renderWorkbench();

      await waitFor(() => {
        expect(screen.getByText("Beta 会话")).toBeInTheDocument();
      });

      await user.click(screen.getByRole("button", { name: "Issues" }));
      await waitFor(() => {
        expect(screen.getByText("Alpha 待办任务")).toBeInTheDocument();
      });

      await user.click(screen.getByRole("button", { name: "新建" }));
      const listbox = await screen.findByRole("listbox", {
        name: "选择新建 Issue 的项目",
      });
      expect(listbox).toHaveClass("sw-popover-list");
      const options = within(listbox).getAllByRole("option");
      expect(options).toHaveLength(12);

      for (let step = 0; step < 10; step += 1) {
        await user.keyboard("{ArrowDown}");
      }
      expect(options[10]).toHaveAttribute("aria-selected", "true");
      expect(
        scrollIntoViewMock.mock.instances[
          scrollIntoViewMock.mock.instances.length - 1
        ],
      ).toBe(options[10]);
      expect(scrollIntoViewMock).toHaveBeenLastCalledWith({
        block: "nearest",
      });

      await user.keyboard("{Enter}");

      expect(
        await screen.findByRole("button", { name: "← 全部 Issues" }),
      ).toBeInTheDocument();
      expect(screen.getByText("IssueProject-11")).toBeInTheDocument();
      await waitFor(() => {
        expect(
          document.querySelector('input[name="title"]'),
        ).toBeInTheDocument();
      });
      expect(listIssues).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: 11 }),
      );
    } finally {
      Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
        configurable: true,
        writable: true,
        value: originalScrollIntoView,
      });
    }
  });
});
