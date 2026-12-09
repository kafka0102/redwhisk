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
import {
  listProjectChangeRequests,
  syncProjectChangeRequests,
} from "../../features/issues/change-request-commands";
import { ISSUE_PAGE_SIZE } from "../../features/issues/issue-activity-types";
import {
  getIssueWorktreeStatus,
  getProjectGitBranches,
  listIssues,
} from "../../features/issues/issue-commands";
import {
  ISSUE_SYNC_CHANGED_EVENT,
  type IssueBoardRecord,
} from "../../features/issues/issue-mirror-commands";
import {
  issuePageStateCache,
  resetIssuePageStateCacheForTests,
} from "../../features/issues/issues-activity-cache";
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
import { makeIssueBoardRecord } from "../../test/issue-fixture";
import { setRichTextEditorValue } from "../../test/rich-text-editor-helpers";
import { isTauriDragRegionTarget } from "../../test/tauri-drag-region";
import {
  DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS,
  makeEmptyAgentProfileListResponse,
  makeEmptyChangeRequestListResponse,
  makeEmptyEnsureProjectTerminalsResult,
  makeEmptyProjectLabelListResponse,
  makeEmptySavedAgentSkillListResponse,
  makeSingleWindowAgentProfile,
  makeSingleWindowProjectItem,
  makeStandaloneSession,
} from "./single-window-test-fixtures";
import { SingleWindowGlobalIssuesBoard } from "./single-window-global-issues-board";
import { SingleWindowIssuesView } from "./single-window-issues-view";
import { SingleWindowTransitionalViews } from "./single-window-transitional-views";
import { toSingleWindowProjectSummary } from "./single-window-types";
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
vi.mock("../../features/issues/change-request-commands", () => ({
  CHANGE_REQUEST_SYNC_CHANGED_EVENT: "change-request-sync-changed",
  listProjectChangeRequests: vi.fn(),
  syncProjectChangeRequests: vi.fn(),
}));
vi.mock("../../features/issues/change-request-panel", () => ({
  ChangeRequestPanel: () => <div data-testid="mock-pr-panel" />,
}));
vi.mock("../../features/code/code-activity", () => ({
  CodeActivity: ({ projectId }: { projectId: number }) => (
    <div data-testid="mock-code-activity">Code:{projectId}</div>
  ),
}));
vi.mock("../../features/changes/changes-activity", () => ({
  ChangesActivity: ({ projectId }: { projectId: number }) => (
    <div data-testid="mock-changes-activity">Changes:{projectId}</div>
  ),
}));
vi.mock("../../features/terminals/project-terminals-activity", () => ({
  ProjectTerminalsActivity: ({ projectId }: { projectId: number }) => (
    <div data-testid="mock-terminals-activity">Terminals:{projectId}</div>
  ),
}));
vi.mock("../../features/settings/unified-settings-activity", () => ({
  UnifiedSettingsActivity: ({ activeSection }: { activeSection?: string }) => (
    <div data-testid="mock-unified-settings" data-section={activeSection} />
  ),
}));

function makeIssue(
  overrides: Partial<IssueBoardRecord> = {},
): IssueBoardRecord {
  return makeIssueBoardRecord({
    title: "全局看板测试 Issue",
    ...overrides,
  });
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
    vi.mocked(listProjectChangeRequests).mockResolvedValue(
      makeEmptyChangeRequestListResponse(),
    );
    vi.mocked(syncProjectChangeRequests).mockResolvedValue({
      outcome: "synced",
      errorCode: null,
    });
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

  it("点击卡片下钻到对应项目详情、点返回直接回到全局看板；点击侧栏 Issues 图标或切换 scope 清空下钻", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("Beta 会话")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Issues" }));
    await user.click(
      await screen.findByRole("button", { name: "Alpha 待办任务" }),
    );

    expect(document.querySelector(".sw-issues-drill-bar")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "← 全部 Issues" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /^Issues/ })).toBeInTheDocument();
    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: /Alpha 待办任务/ }),
      ).toBeInTheDocument();
    });

    // 点详情返回按钮直接回到全局聚合看板
    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();

    // 再次下钻后，点击侧栏 Issues 图标清空下钻
    await user.click(
      await screen.findByRole("button", { name: "Alpha 待办任务" }),
    );
    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: /Alpha 待办任务/ }),
      ).toBeInTheDocument();
    });

    const nav = screen.getByRole("navigation", { name: "主导航" });
    await user.click(within(nav).getByRole("button", { name: "Issues" }));
    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();

    // 再次下钻后，切换 projectScope 也清空下钻
    await user.click(
      await screen.findByRole("button", { name: "Alpha 待办任务" }),
    );
    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: /Alpha 待办任务/ }),
      ).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "Beta" }));
    expect(document.querySelector(".sw-issues-drill-bar")).toBeNull();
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

    expect(document.querySelector(".sw-issues-drill-bar")).toBeNull();
    expect(screen.getByRole("tab", { name: /^Issues/ })).toBeInTheDocument();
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

    expect(document.querySelector(".sw-issues-drill-bar")).toBeNull();
    expect(screen.getByRole("tab", { name: /^Issues/ })).toBeInTheDocument();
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
      expect(screen.getByRole("tab", { name: /^Issues/ })).toBeInTheDocument();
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

  it("All 态常驻顶部 IssueBoardHeader 具备 data-tauri-drag-region='deep'，下钻内页不重复标拖拽区且单项目启用双 Tab", async () => {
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

    const { container, unmount } = renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("Beta 会话")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Issues" }));

    await waitFor(() => {
      expect(screen.getByText("Beta 拖拽验证任务")).toBeInTheDocument();
    });
    const globalHeader = container.querySelector(
      ".sw-global-issues-shell > .issue-surface-header",
    )!;
    expect(globalHeader).not.toBeNull();
    expect(globalHeader).toHaveAttribute("data-tauri-drag-region", "deep");
    expect(isTauriDragRegionTarget(globalHeader)).toBe(true);
    expect(
      isTauriDragRegionTarget(
        globalHeader.querySelector(".issue-surface-header__actions")!,
      ),
    ).toBe(false);
    expect(
      isTauriDragRegionTarget(globalHeader.querySelector('[role="tab"]')!),
    ).toBe(false);

    await user.click(screen.getByRole("button", { name: /Beta 拖拽验证任务/ }));
    await waitFor(() => {
      expect(
        screen.getByRole("region", { name: "Issue 详情" }),
      ).toBeInTheDocument();
    });
    expect(container.querySelector(".sw-issues-drill-bar")).toBeNull();
    expect(
      container.querySelector(
        ".sw-global-issues-shell > .issue-surface-header",
      ),
    ).toHaveAttribute("data-tauri-drag-region", "deep");
    const drillInnerHeader = container.querySelector(
      ".activity-surface--issues .issue-surface-header--fullscreen",
    )!;
    expect(drillInnerHeader).not.toBeNull();
    expect(drillInnerHeader).not.toHaveAttribute("data-tauri-drag-region");
    unmount();

    // 单项目视图直接贴顶，IssuesActivity 顶栏具 data-tauri-drag-region="deep" 且展示双 Tab
    resetIssuePageStateCacheForTests();
    const singleRender = render(
      <I18nProvider initialLocale="zh">
        <SingleWindowIssuesView
          projects={[
            {
              id: 1,
              name: "Alpha",
              path: "/tmp/alpha",
              worktreeLocation: "repo_sibling",
              worktreeSetupCommand: "",
              recentOpenedAt: "now",
              status: "available",
              hasOpenWindow: false,
            },
          ]}
          projectScope={1}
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
        />
      </I18nProvider>,
    );
    const singleHeader = singleRender.container.querySelector(
      "header.issue-surface-header",
    ) as HTMLElement;
    expect(singleHeader).toHaveAttribute("data-tauri-drag-region", "deep");
    expect(isTauriDragRegionTarget(singleHeader)).toBe(true);
    expect(
      within(singleHeader).getByRole("tab", { name: /Pull requests/ }),
    ).toBeInTheDocument();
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

      expect(document.querySelector(".sw-issues-drill-bar")).toBeNull();
      expect(screen.getByRole("tab", { name: /^Issues/ })).toBeInTheDocument();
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

  it("All 态新建 Issue 填写内容切离再切回 Issues 仍保留下钻与新建草稿", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("Beta 会话")).toBeInTheDocument();
    });

    const nav = screen.getByRole("navigation", { name: "主导航" });
    await user.click(within(nav).getByRole("button", { name: "Issues" }));
    await waitFor(() => {
      expect(screen.getByText("Alpha 待办任务")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "新建" }));
    const listbox = await screen.findByRole("listbox", {
      name: "选择新建 Issue 的项目",
    });
    await user.click(within(listbox).getByRole("option", { name: "Alpha" }));

    expect(screen.getByRole("tab", { name: /^Issues/ })).toBeInTheDocument();
    const titleInput = (await screen.findByLabelText(
      "标题",
    )) as HTMLInputElement;
    await user.type(titleInput, "未提交草稿标题");
    await setRichTextEditorValue("未提交草稿描述");
    expect(titleInput).toHaveValue("未提交草稿标题");
    expect(screen.getByLabelText("描述")).toHaveTextContent("未提交草稿描述");

    // 切离到 Session，再点回侧栏 Issues
    await user.click(screen.getByText("Beta 会话"));
    expect(screen.getByTestId("mock-sessions-pane")).toBeInTheDocument();
    await user.click(within(nav).getByRole("button", { name: "Issues" }));

    expect(screen.getByRole("tab", { name: /^Issues/ })).toBeInTheDocument();
    expect(await screen.findByLabelText("标题")).toHaveValue("未提交草稿标题");
    expect(screen.getByLabelText("描述")).toHaveTextContent("未提交草稿描述");

    // 切离到 工作区，再点回侧栏 Issues
    await user.click(within(nav).getByRole("button", { name: "工作区" }));
    expect(await screen.findByTestId("mock-code-activity")).toBeInTheDocument();
    await user.click(within(nav).getByRole("button", { name: "Issues" }));

    expect(screen.getByRole("tab", { name: /^Issues/ })).toBeInTheDocument();
    expect(await screen.findByLabelText("标题")).toHaveValue("未提交草稿标题");
    expect(screen.getByLabelText("描述")).toHaveTextContent("未提交草稿描述");

    // 切离到 设置，再点回侧栏 Issues
    await user.click(within(nav).getByRole("button", { name: "设置" }));
    expect(await screen.findByTestId("mock-unified-settings")).toHaveAttribute(
      "data-section",
      "general",
    );
    await user.click(within(nav).getByRole("button", { name: "Issues" }));

    expect(screen.getByRole("tab", { name: /^Issues/ })).toBeInTheDocument();
    expect(await screen.findByLabelText("标题")).toHaveValue("未提交草稿标题");
    expect(screen.getByLabelText("描述")).toHaveTextContent("未提交草稿描述");

    // 新建页内点击「添加标签」进入标签设置，再点回侧栏 Issues
    await user.click(screen.getByRole("button", { name: "添加标签" }));
    const labelListbox = await screen.findByRole("listbox");
    await user.click(
      within(labelListbox).getByRole("button", { name: "添加标签" }),
    );
    expect(await screen.findByTestId("mock-unified-settings")).toHaveAttribute(
      "data-section",
      "labels",
    );
    await user.click(within(nav).getByRole("button", { name: "Issues" }));

    expect(screen.getByRole("tab", { name: /^Issues/ })).toBeInTheDocument();
    expect(await screen.findByLabelText("标题")).toHaveValue("未提交草稿标题");
    expect(screen.getByLabelText("描述")).toHaveTextContent("未提交草稿描述");
  });

  it("All 态待办 Issue 编辑修改后切到 Session 与设置再回 Issues 仍保留编辑页与修改内容", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("Beta 会话")).toBeInTheDocument();
    });

    const nav = screen.getByRole("navigation", { name: "主导航" });
    await user.click(within(nav).getByRole("button", { name: "Issues" }));
    await user.click(
      await screen.findByRole("button", { name: "Alpha 待办任务" }),
    );

    expect(screen.getByRole("tab", { name: /^Issues/ })).toBeInTheDocument();
    const titleInput = (await screen.findByLabelText(
      "标题",
    )) as HTMLInputElement;
    expect(titleInput).toHaveValue("Alpha 待办任务");
    await user.clear(titleInput);
    await user.type(titleInput, "Alpha 已编辑标题");
    await setRichTextEditorValue("Alpha 已编辑描述");

    // 切到 Session 再回 Issues
    await user.click(screen.getByText("Beta 会话"));
    expect(screen.getByTestId("mock-sessions-pane")).toBeInTheDocument();
    await user.click(within(nav).getByRole("button", { name: "Issues" }));

    expect(screen.getByRole("tab", { name: /^Issues/ })).toBeInTheDocument();
    expect(await screen.findByLabelText("标题")).toHaveValue(
      "Alpha 已编辑标题",
    );
    expect(screen.getByLabelText("描述")).toHaveTextContent("Alpha 已编辑描述");

    // 切到设置再回 Issues
    await user.click(within(nav).getByRole("button", { name: "设置" }));
    expect(
      await screen.findByTestId("mock-unified-settings"),
    ).toBeInTheDocument();
    await user.click(within(nav).getByRole("button", { name: "Issues" }));

    expect(screen.getByRole("tab", { name: /^Issues/ })).toBeInTheDocument();
    expect(await screen.findByLabelText("标题")).toHaveValue(
      "Alpha 已编辑标题",
    );
    expect(screen.getByLabelText("描述")).toHaveTextContent("Alpha 已编辑描述");
  });

  it("All 态运行中只读 Issue 详情、转编辑与返回只读及直返全局看板切离返回均保留对应现场", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("Beta 会话")).toBeInTheDocument();
    });

    const nav = screen.getByRole("navigation", { name: "主导航" });
    await user.click(within(nav).getByRole("button", { name: "Issues" }));
    await user.click(
      await screen.findByRole("button", { name: "Beta 运行中任务" }),
    );

    expect(screen.getByRole("tab", { name: /^Issues/ })).toBeInTheDocument();
    expect(
      await screen.findByRole("region", { name: "Issue 详情" }),
    ).toBeInTheDocument();

    // 1. 停留只读详情切到 Session 再回 Issues -> 保留只读详情
    await user.click(screen.getByText("Beta 会话"));
    expect(screen.getByTestId("mock-sessions-pane")).toBeInTheDocument();
    await user.click(within(nav).getByRole("button", { name: "Issues" }));

    expect(screen.getByRole("tab", { name: /^Issues/ })).toBeInTheDocument();
    expect(
      await screen.findByRole("region", { name: "Issue 详情" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: /Beta 运行中任务/ }),
    ).toBeInTheDocument();

    // 2. 在只读详情点「编辑」修改内容后切到 Session 再回 Issues -> 保留编辑页与修改内容
    await user.click(screen.getByRole("button", { name: "更多 issue 操作" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "编辑 Issue" }),
    );
    const titleInput = (await screen.findByLabelText(
      "标题",
    )) as HTMLInputElement;
    await user.clear(titleInput);
    await user.type(titleInput, "Beta 只读转编辑标题");
    await setRichTextEditorValue("Beta 只读转编辑描述");

    await user.click(screen.getByText("Beta 会话"));
    expect(screen.getByTestId("mock-sessions-pane")).toBeInTheDocument();
    await user.click(within(nav).getByRole("button", { name: "Issues" }));

    expect(screen.getByRole("tab", { name: /^Issues/ })).toBeInTheDocument();
    expect(await screen.findByLabelText("标题")).toHaveValue(
      "Beta 只读转编辑标题",
    );
    expect(screen.getByLabelText("描述")).toHaveTextContent(
      "Beta 只读转编辑描述",
    );

    // 3. 从转编辑页点「返回」先回到只读详情（而非直接退回全局看板），再点只读详情「返回」直返全局看板
    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(
      await screen.findByRole("region", { name: "Issue 详情" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "返回" }));

    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();
  });

  it("All 态已在 Issues 时再点侧栏 Issues：新建与编辑有未保存改动时保持当前页", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("Beta 会话")).toBeInTheDocument();
    });

    const nav = screen.getByRole("navigation", { name: "主导航" });
    await user.click(within(nav).getByRole("button", { name: "Issues" }));
    await waitFor(() => {
      expect(screen.getByText("Alpha 待办任务")).toBeInTheDocument();
    });

    // 新建页 dirty -> 再点侧栏 Issues 保持新建页
    await user.click(screen.getByRole("button", { name: "新建" }));
    const listbox = await screen.findByRole("listbox", {
      name: "选择新建 Issue 的项目",
    });
    await user.click(within(listbox).getByRole("option", { name: "Alpha" }));
    const createTitle = (await screen.findByLabelText(
      "标题",
    )) as HTMLInputElement;
    await user.type(createTitle, "脏新建标题");

    await user.click(within(nav).getByRole("button", { name: "Issues" }));
    expect(screen.getByLabelText("标题")).toHaveValue("脏新建标题");
    expect(
      screen.queryByRole("region", { name: "全局 Issues 看板" }),
    ).not.toBeInTheDocument();

    // 显式退出后验证编辑页 dirty -> 再点侧栏 Issues 保持编辑页
    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(
      await screen.findByRole("button", { name: "Alpha 待办任务" }),
    );
    const editTitle = (await screen.findByLabelText(
      "标题",
    )) as HTMLInputElement;
    await user.clear(editTitle);
    await user.type(editTitle, "脏编辑标题");

    await user.click(within(nav).getByRole("button", { name: "Issues" }));
    expect(screen.getByLabelText("标题")).toHaveValue("脏编辑标题");
    expect(
      screen.queryByRole("region", { name: "全局 Issues 看板" }),
    ).not.toBeInTheDocument();
  });

  it("All 态已在 Issues 时再点侧栏 Issues：无改动新建、无改动编辑与只读详情均退出下钻并清理缓存", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("Beta 会话")).toBeInTheDocument();
    });

    const nav = screen.getByRole("navigation", { name: "主导航" });
    await user.click(within(nav).getByRole("button", { name: "Issues" }));
    await waitFor(() => {
      expect(screen.getByText("Alpha 待办任务")).toBeInTheDocument();
    });

    // 1. 无改动新建页 -> 退出下钻并清理缓存
    await user.click(screen.getByRole("button", { name: "新建" }));
    const listbox = await screen.findByRole("listbox", {
      name: "选择新建 Issue 的项目",
    });
    await user.click(within(listbox).getByRole("option", { name: "Alpha" }));
    expect(await screen.findByLabelText("标题")).toHaveValue("");
    expect(issuePageStateCache.has(1)).toBe(true);

    await user.click(within(nav).getByRole("button", { name: "Issues" }));
    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();
    expect(issuePageStateCache.has(1)).toBe(false);

    // 2. 无改动编辑页 -> 退出下钻并清理缓存
    await user.click(
      await screen.findByRole("button", { name: "Alpha 待办任务" }),
    );
    expect(await screen.findByLabelText("标题")).toHaveValue("Alpha 待办任务");
    expect(issuePageStateCache.has(1)).toBe(true);

    await user.click(within(nav).getByRole("button", { name: "Issues" }));
    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();
    expect(issuePageStateCache.has(1)).toBe(false);

    // 3. 只读详情页 -> 退出下钻并清理缓存
    await user.click(
      await screen.findByRole("button", { name: "Beta 运行中任务" }),
    );
    expect(
      await screen.findByRole("region", { name: "Issue 详情" }),
    ).toBeInTheDocument();
    expect(issuePageStateCache.has(2)).toBe(true);

    await user.click(within(nav).getByRole("button", { name: "Issues" }));
    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();
    expect(issuePageStateCache.has(2)).toBe(false);
  });

  it("All 态新建与编辑有未保存改动时点击返回退出下钻并清理项目缓存", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("Beta 会话")).toBeInTheDocument();
    });

    const nav = screen.getByRole("navigation", { name: "主导航" });
    await user.click(within(nav).getByRole("button", { name: "Issues" }));
    await waitFor(() => {
      expect(screen.getByText("Alpha 待办任务")).toBeInTheDocument();
    });

    // 1. 新建页填写未保存内容后点击「返回」
    await user.click(screen.getByRole("button", { name: "新建" }));
    const listbox = await screen.findByRole("listbox", {
      name: "选择新建 Issue 的项目",
    });
    await user.click(within(listbox).getByRole("option", { name: "Alpha" }));
    const createTitle = (await screen.findByLabelText(
      "标题",
    )) as HTMLInputElement;
    await user.type(createTitle, "显式退出应清空的新建标题");
    await setRichTextEditorValue("显式退出应清空的新建描述");

    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();
    expect(issuePageStateCache.has(1)).toBe(false);

    // 切 projectScope 到 Alpha 显示干净看板而非复活草稿
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "Alpha" }));
    expect(
      await screen.findByRole("region", { name: "Issues 看板" }),
    ).toBeInTheDocument();
    expect(document.querySelector('input[name="title"]')).toBeNull();

    // 切回 All 再从全局看板「新建」选 Alpha 得到空表单
    await user.click(
      screen.getByRole("button", { name: /^Alpha \(切换项目范围\)$/ }),
    );
    await user.click(screen.getByRole("button", { name: "所有项目" }));
    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "新建" }));
    const nextListbox = await screen.findByRole("listbox", {
      name: "选择新建 Issue 的项目",
    });
    await user.click(
      within(nextListbox).getByRole("option", { name: "Alpha" }),
    );
    expect(await screen.findByLabelText("标题")).toHaveValue("");
    expect(screen.getByLabelText("描述")).toHaveTextContent("");

    // 2. 编辑页有未保存改动后点击「返回」同样清理缓存
    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(
      await screen.findByRole("button", { name: "Alpha 待办任务" }),
    );
    const editTitle = (await screen.findByLabelText(
      "标题",
    )) as HTMLInputElement;
    await user.clear(editTitle);
    await user.type(editTitle, "显式退出应清空的编辑标题");

    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();
    expect(issuePageStateCache.has(1)).toBe(false);

    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "Alpha" }));
    expect(
      await screen.findByRole("region", { name: "Issues 看板" }),
    ).toBeInTheDocument();
    expect(document.querySelector('input[name="title"]')).toBeNull();
  });

  it("单项目范围新建与编辑切离再回保留草稿；已在 Issues 再点侧栏 Issues 按 dirty 保持、clean/只读退回项目看板", async () => {
    vi.mocked(listAgentSessions).mockResolvedValue({
      sessions: [
        makeStandaloneSession({
          sessionId: 501,
          projectId: 1,
          projectName: "Alpha",
          title: "Alpha 会话",
        }),
        makeStandaloneSession({
          sessionId: 500,
          projectId: 2,
          projectName: "Beta",
          title: "Beta 会话",
        }),
      ],
    });
    vi.mocked(getProjectIssueSourceSettings).mockResolvedValue({
      ...DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS,
      issueSourceMode: "local",
    });
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("Beta 会话")).toBeInTheDocument();
    });

    // 切换单项目 Alpha (projectId=1)
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "Alpha" }));
    const nav = screen.getByRole("navigation", { name: "主导航" });
    await user.click(within(nav).getByRole("button", { name: "Issues" }));
    expect(
      await screen.findByRole("region", { name: "Issues 看板" }),
    ).toBeInTheDocument();

    // 1. 单项目新建填写内容 -> 切到 Session / 工作区 / 设置再回 Issues 保留草稿
    await user.click(await screen.findByRole("button", { name: "新建 Issue" }));
    const createTitle = (await screen.findByLabelText(
      "标题",
    )) as HTMLInputElement;
    await user.type(createTitle, "单项目新建标题");
    await setRichTextEditorValue("单项目新建描述");

    await user.click(screen.getByText("Alpha 会话"));
    expect(screen.getByTestId("mock-sessions-pane")).toBeInTheDocument();
    await user.click(within(nav).getByRole("button", { name: "Issues" }));
    expect(await screen.findByLabelText("标题")).toHaveValue("单项目新建标题");
    expect(screen.getByLabelText("描述")).toHaveTextContent("单项目新建描述");

    await user.click(within(nav).getByRole("button", { name: "工作区" }));
    expect(await screen.findByTestId("mock-code-activity")).toBeInTheDocument();
    await user.click(within(nav).getByRole("button", { name: "Issues" }));
    expect(await screen.findByLabelText("标题")).toHaveValue("单项目新建标题");
    expect(screen.getByLabelText("描述")).toHaveTextContent("单项目新建描述");

    await user.click(within(nav).getByRole("button", { name: "设置" }));
    expect(
      await screen.findByTestId("mock-unified-settings"),
    ).toBeInTheDocument();
    await user.click(within(nav).getByRole("button", { name: "Issues" }));
    expect(await screen.findByLabelText("标题")).toHaveValue("单项目新建标题");
    expect(screen.getByLabelText("描述")).toHaveTextContent("单项目新建描述");

    // 单项目已在 Issues 时再点侧栏 Issues（dirty 新建）-> 保持当前页
    await user.click(within(nav).getByRole("button", { name: "Issues" }));
    expect(screen.getByLabelText("标题")).toHaveValue("单项目新建标题");
    expect(
      screen.queryByRole("region", { name: "Issues 看板" }),
    ).not.toBeInTheDocument();

    // 退回 Alpha 看板，进入编辑并修改 -> 切走再回保留，dirty 再点侧栏 Issues 保持
    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(
      await screen.findByRole("button", { name: "Alpha 待办任务" }),
    );
    const editTitle = (await screen.findByLabelText(
      "标题",
    )) as HTMLInputElement;
    await user.clear(editTitle);
    await user.type(editTitle, "单项目编辑草稿");

    await user.click(within(nav).getByRole("button", { name: "设置" }));
    await user.click(within(nav).getByRole("button", { name: "Issues" }));
    expect(await screen.findByLabelText("标题")).toHaveValue("单项目编辑草稿");

    await user.click(within(nav).getByRole("button", { name: "Issues" }));
    expect(screen.getByLabelText("标题")).toHaveValue("单项目编辑草稿");

    // 退回 Alpha 看板，打开无改动编辑 -> 再点侧栏 Issues 退回 Alpha 看板
    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(
      await screen.findByRole("button", { name: "Alpha 待办任务" }),
    );
    expect(await screen.findByLabelText("标题")).toHaveValue("Alpha 待办任务");
    await user.click(within(nav).getByRole("button", { name: "Issues" }));
    expect(
      await screen.findByRole("region", { name: "Issues 看板" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "← 全部 Issues" }),
    ).not.toBeInTheDocument();

    // 切换到单项目 Beta (projectId=2) 打开只读详情 -> 再点侧栏 Issues 退回 Beta 看板
    await user.click(
      screen.getByRole("button", { name: /^Alpha \(切换项目范围\)$/ }),
    );
    await user.click(screen.getByRole("button", { name: "Beta" }));
    await user.click(
      await screen.findByRole("button", { name: "Beta 运行中任务" }),
    );
    expect(
      await screen.findByRole("region", { name: "Issue 详情" }),
    ).toBeInTheDocument();

    await user.click(within(nav).getByRole("button", { name: "Issues" }));
    expect(
      await screen.findByRole("region", { name: "Issues 看板" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "← 全部 Issues" }),
    ).not.toBeInTheDocument();
  });

  it("独立渲染 SingleWindowTransitionalViews 与 SingleWindowIssuesView 省略 issuesReturnSignal 默认为 0 且不误触发返回", async () => {
    const projects = [
      toSingleWindowProjectSummary(makeSingleWindowProjectItem(1, "Alpha")),
      toSingleWindowProjectSummary(makeSingleWindowProjectItem(2, "Beta")),
    ];

    // 1. 独立渲染 SingleWindowTransitionalViews 省略 issuesReturnSignal
    const onExitTransitional = vi.fn();
    const transitionalProps = {
      activeView: "issues" as const,
      projects,
      projectScope: "all" as const,
      anchoredProject: projects[0],
      issuesDrill: { projectId: 1 },
      requestedIssue: { issueId: 101, source: "issues" as const },
      issueCreateRequest: null,
      prsOpenDetail: null,
      workspaceTab: "code" as const,
      onAnchorProject: vi.fn(),
      onRequestAddProject: vi.fn(),
      onOpenAgentSession: vi.fn(),
      onOpenChangeRequest: vi.fn(),
      onPrOpenDetailConsumed: vi.fn(),
      onOpenIssueInProject: vi.fn(),
      onCreateIssueInProject: vi.fn(),
      onExitIssuesDrill: onExitTransitional,
      onOpenProjectSettingsLabels: vi.fn(),
      onOpenProjectSettings: vi.fn(),
      onWorkspaceTabChange: vi.fn(),
    };

    const transitionalRender = render(
      <I18nProvider initialLocale="zh">
        <SingleWindowTransitionalViews {...transitionalProps} />
      </I18nProvider>,
    );
    expect(await screen.findByLabelText("标题")).toHaveValue("Alpha 待办任务");
    expect(onExitTransitional).not.toHaveBeenCalled();

    // 从省略态推进到 1，证明默认值为 0（若默认值被改为 1 则 1 -> 1 不会触发退出）
    transitionalRender.rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowTransitionalViews
          {...transitionalProps}
          issuesReturnSignal={1}
        />
      </I18nProvider>,
    );
    await waitFor(() => {
      expect(onExitTransitional).toHaveBeenCalledTimes(1);
    });
    transitionalRender.unmount();

    // 2. 独立渲染 SingleWindowIssuesView 单项目分支省略 issuesReturnSignal（不传 onReturnSignalExit）
    resetIssuePageStateCacheForTests();
    const onExitSingleProject = vi.fn();
    const singleProjectViewProps = {
      projects,
      projectScope: 1 as const,
      issuesDrill: null,
      requestedIssue: { issueId: 101, source: "issues" as const },
      issueCreateRequest: null,
      onAnchorProject: vi.fn(),
      onRequestAddProject: vi.fn(),
      onOpenAgentSession: vi.fn(),
      onOpenIssueInProject: vi.fn(),
      onCreateIssueInProject: vi.fn(),
      onExitIssuesDrill: onExitSingleProject,
      onOpenProjectSettingsLabels: vi.fn(),
      onOpenProjectSettings: vi.fn(),
    };
    const singleProjectRender = render(
      <I18nProvider initialLocale="zh">
        <SingleWindowIssuesView {...singleProjectViewProps} />
      </I18nProvider>,
    );
    expect(await screen.findByLabelText("标题")).toHaveValue("Alpha 待办任务");
    expect(onExitSingleProject).not.toHaveBeenCalled();

    singleProjectRender.rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowIssuesView
          {...singleProjectViewProps}
          issuesReturnSignal={1}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("region", { name: "Issues 看板" }),
    ).toBeInTheDocument();
    expect(onExitSingleProject).not.toHaveBeenCalled();
    singleProjectRender.unmount();

    // 3. 独立渲染 SingleWindowIssuesView All 下钻分支省略 issuesReturnSignal
    resetIssuePageStateCacheForTests();
    const onExitAllDrill = vi.fn();
    const drillViewProps = {
      ...singleProjectViewProps,
      projectScope: "all" as const,
      issuesDrill: { projectId: 1 },
      onExitIssuesDrill: onExitAllDrill,
    };
    const drillRender = render(
      <I18nProvider initialLocale="zh">
        <SingleWindowIssuesView {...drillViewProps} />
      </I18nProvider>,
    );
    expect(await screen.findByLabelText("标题")).toHaveValue("Alpha 待办任务");
    expect(onExitAllDrill).not.toHaveBeenCalled();

    drillRender.rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowIssuesView {...drillViewProps} issuesReturnSignal={1} />
      </I18nProvider>,
    );
    await waitFor(() => {
      expect(onExitAllDrill).toHaveBeenCalledTimes(1);
    });
  });

  it("All 态顶部常驻 Issues | Pull requests 双 Tab，取消双层返回栏并支持直接回全局看板与编辑回只读", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("Beta 会话")).toBeInTheDocument();
    });

    const nav = screen.getByRole("navigation", { name: "主导航" });
    await user.click(within(nav).getByRole("button", { name: "Issues" }));

    const board = await screen.findByRole("region", {
      name: "全局 Issues 看板",
    });
    expect(within(board).getByText("Alpha 待办任务")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /^Issues/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("tab", { name: /Pull requests/ })).toHaveAttribute(
      "aria-selected",
      "false",
    );

    await user.click(
      await screen.findByRole("button", { name: "Alpha 待办任务" }),
    );
    expect(document.querySelector(".sw-issues-drill-bar")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "← 全部 Issues" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /^Issues/ })).toBeInTheDocument();
    expect(
      screen.getByRole("tab", { name: /Pull requests/ }),
    ).toBeInTheDocument();
    expect(await screen.findByLabelText("标题")).toHaveValue("Alpha 待办任务");

    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();

    await user.click(
      await screen.findByRole("button", { name: "Beta 运行中任务" }),
    );
    expect(
      await screen.findByRole("region", { name: "Issue 详情" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "更多 issue 操作" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "编辑 Issue" }),
    );
    expect(await screen.findByLabelText("标题")).toHaveValue("Beta 运行中任务");

    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(
      await screen.findByRole("region", { name: "Issue 详情" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /^Issues/ })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();
  });

  it("All 态未保存编辑点击 Pull requests Tab 或再点 Issues Tab 弹确认框，取消留表单、确认切换或退回全局看板", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("Beta 会话")).toBeInTheDocument();
    });

    const nav = screen.getByRole("navigation", { name: "主导航" });
    await user.click(within(nav).getByRole("button", { name: "Issues" }));
    await user.click(
      await screen.findByRole("button", { name: "Alpha 待办任务" }),
    );

    const titleInput = (await screen.findByLabelText(
      "标题",
    )) as HTMLInputElement;
    await user.clear(titleInput);
    await user.type(titleInput, "未保存跨 Tab 标题");

    await user.click(screen.getByRole("tab", { name: /Pull requests/ }));
    const confirmCancelDialog = await screen.findByRole("dialog");
    await user.click(
      within(confirmCancelDialog).getByRole("button", { name: "取消" }),
    );
    expect(screen.getByLabelText("标题")).toHaveValue("未保存跨 Tab 标题");

    await user.click(screen.getByRole("tab", { name: /Pull requests/ }));
    const confirmSwitchDialog = await screen.findByRole("dialog");
    await user.click(
      within(confirmSwitchDialog).getByRole("button", { name: "放弃更改" }),
    );
    expect(await screen.findByTestId("mock-pr-panel")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /^Issues/ }));
    await user.click(
      await screen.findByRole("button", { name: "Alpha 待办任务" }),
    );
    const nextTitleInput = (await screen.findByLabelText(
      "标题",
    )) as HTMLInputElement;
    await user.clear(nextTitleInput);
    await user.type(nextTitleInput, "未保存点当前 Tab 标题");

    await user.click(screen.getByRole("tab", { name: /^Issues/ }));
    const confirmReturnDialog = await screen.findByRole("dialog");
    await user.click(
      within(confirmReturnDialog).getByRole("button", { name: "放弃更改" }),
    );
    expect(
      await screen.findByRole("region", { name: "全局 Issues 看板" }),
    ).toBeInTheDocument();
  });

  it("单项目态直接挂载 IssuesActivity 并启用内部 Issues | Pull requests 双 Tab", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await waitFor(() => {
      expect(screen.getByText("Beta 会话")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "Alpha" }));
    const nav = screen.getByRole("navigation", { name: "主导航" });
    await user.click(within(nav).getByRole("button", { name: "Issues" }));

    expect(
      await screen.findByRole("region", { name: "Issues 看板" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /^Issues/ })).toBeInTheDocument();
    const prTab = screen.getByRole("tab", { name: /Pull requests/ });
    await user.click(prTab);
    expect(await screen.findByTestId("mock-pr-panel")).toBeInTheDocument();
  });

  it("SingleWindowGlobalIssuesBoard 省略 hideHeader 保留自身 header，传 hideHeader={true} 隐藏 header", async () => {
    const projects = [
      toSingleWindowProjectSummary(makeSingleWindowProjectItem(1, "Alpha")),
    ];
    const commonProps = {
      projects,
      onOpenIssue: vi.fn(),
      onCreateIssueInProject: vi.fn(),
      onRequestAddProject: vi.fn(),
    };
    const { container, rerender } = render(
      <I18nProvider initialLocale="zh">
        <SingleWindowGlobalIssuesBoard {...commonProps} />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(listIssues).toHaveBeenCalled();
    });
    expect(
      container.querySelector(
        ".sw-global-issues-shell > .issue-surface-header",
      ),
    ).not.toBeNull();

    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowGlobalIssuesBoard {...commonProps} hideHeader />
      </I18nProvider>,
    );
    expect(
      container.querySelector(
        ".sw-global-issues-shell > .issue-surface-header",
      ),
    ).toBeNull();
  });
});
