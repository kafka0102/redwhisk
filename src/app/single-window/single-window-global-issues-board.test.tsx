import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AGENT_SESSION_LIST_CHANGED_EVENT } from "../../features/agents/agent-session-events";
import { ISSUE_PAGE_SIZE } from "../../features/issues/issue-activity-types";
import {
  advanceIssueStatus,
  listIssues,
  markIssueReview,
  type ListIssuesInput,
} from "../../features/issues/issue-commands";
import {
  ISSUE_SYNC_CHANGED_EVENT,
  type IssueBoardRecord,
} from "../../features/issues/issue-mirror-commands";
import { DEFAULT_ISSUE_BOARD_STAGE_SETTINGS } from "../../shared/issues/issue-stages";
import {
  getIssueBoardStageSettings,
  ISSUE_BOARD_STAGE_SETTINGS_CHANGED_EVENT,
  type IssueBoardStageSettingsChangedEvent,
  type IssueBoardStageSettingsRecord,
} from "../../shared/issues/issue-board-stage-commands";
import { PROJECT_LIST_CHANGED_EVENT } from "../../shared/commands/project-management-commands";
import { I18nProvider } from "../../shared/i18n/i18n";
import { makeIssueBoardRecord } from "../../test/issue-fixture";
import {
  SingleWindowGlobalIssuesBoard,
  SingleWindowGlobalIssuesCreateButton,
} from "./single-window-global-issues-board";
import { useGlobalIssuesBoardData } from "./use-global-issues-board-data";
import { makeSingleWindowProjectItem } from "./single-window-test-fixtures";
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
vi.mock(
  "../../shared/issues/issue-board-stage-commands",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../shared/issues/issue-board-stage-commands")
      >();
    return {
      ...actual,
      getIssueBoardStageSettings: vi.fn(async () => ({
        enablePlanningStage: true,
        enableBlockedStage: true,
        enableCancelledStage: true,
        planningCount: 0,
        blockedCount: 0,
        cancelledCount: 0,
      })),
    };
  },
);
vi.mock("../../features/issues/issue-commands", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../features/issues/issue-commands")
    >();
  return {
    ...actual,
    advanceIssueStatus: vi.fn(),
    listIssues: vi.fn(),
    markIssueReview: vi.fn(),
  };
});

function emitTauriEvent(eventName: string, payload: unknown) {
  for (const listener of [...tauriEventMocks.listeners]) {
    if (listener.eventName === eventName) {
      listener.callback({ payload });
    }
  }
}

/** 与后端 `compare_board_records` 一致：状态进入时间/创建时间降序，再项目 id 升序，再 id 降序。 */
function backendOrder(left: IssueBoardRecord, right: IssueBoardRecord) {
  return (
    right.statusChangedAt - left.statusChangedAt ||
    right.createdAt - left.createdAt ||
    left.projectId - right.projectId ||
    right.id - left.id
  );
}

/** 模拟后端 `list_issues(projectId: null)`：首屏 perStatusLimit，翻页 status + limit + offset。 */
function installFakeBackend(all: IssueBoardRecord[]) {
  const sorted = [...all].sort(backendOrder);
  vi.mocked(listIssues).mockImplementation(async (input: ListIssuesInput) => {
    const totals = {
      planning: 0,
      backlog: sorted.filter((issue) => issue.status === "backlog").length,
      running: 0,
      review: 0,
      blocked: 0,
      completed: 0,
      cancelled: 0,
    };
    if (input.perStatusLimit !== undefined) {
      return {
        issues: sorted
          .filter((issue) => issue.status === "backlog")
          .slice(0, input.perStatusLimit),
        statusTotals: totals,
      };
    }
    const offset = input.offset ?? 0;
    return {
      issues: sorted
        .filter((issue) => issue.status === input.status)
        .slice(offset, offset + (input.limit ?? sorted.length)),
      statusTotals: totals,
    };
  });
}

function makeBacklog(count: number, tie: boolean): IssueBoardRecord[] {
  return Array.from({ length: count }, (_, index) => {
    const id = index + 1;
    const stamp = tie ? 1_700_000_000_000 : 1_700_000_000_000 - id * 1000;
    return makeIssueBoardRecord({
      id,
      number: id,
      projectId: (id % 2) + 1,
      title: `Issue-${id}`,
      statusChangedAt: stamp,
      createdAt: stamp,
      updatedAt: stamp,
    });
  });
}

function renderBoard() {
  return render(
    <I18nProvider initialLocale="zh">
      <SingleWindowGlobalIssuesBoard
        projects={[]}
        hideHeader
        onOpenIssue={vi.fn()}
        onCreateIssueInProject={vi.fn()}
        onRequestAddProject={vi.fn()}
      />
    </I18nProvider>,
  );
}

function backlogCards(): HTMLElement {
  const lane = screen.getByRole("region", { name: "待办" });
  return lane.querySelector<HTMLElement>(".issue-lane__cards")!;
}

function cardTitles(): string[] {
  return within(backlogCards())
    .queryAllByRole("button")
    .map((button) => button.getAttribute("aria-label") ?? "")
    .filter((label) => label.startsWith("Issue-"));
}

function scrollLaneToBottom(container: HTMLElement) {
  Object.defineProperty(container, "scrollHeight", {
    configurable: true,
    value: 2000,
  });
  Object.defineProperty(container, "clientHeight", {
    configurable: true,
    value: 600,
  });
  container.scrollTop = 1400;
  fireEvent.scroll(container);
}

describe("SingleWindowGlobalIssuesBoard 翻页稳定性", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tauriEventMocks.listeners.length = 0;
    vi.mocked(getIssueBoardStageSettings).mockResolvedValue(
      DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
    );
  });

  it("翻到第二页后收到刷新事件，已加载的卡片不应被截回第一页", async () => {
    installFakeBackend(makeBacklog(45, false));
    renderBoard();
    await waitFor(() => {
      expect(cardTitles()).toHaveLength(ISSUE_PAGE_SIZE);
    });

    scrollLaneToBottom(backlogCards());
    await waitFor(() => {
      expect(cardTitles()).toHaveLength(ISSUE_PAGE_SIZE * 2);
    });

    await act(async () => {
      emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
        projectId: 1,
        sessionId: 10,
        reason: "turn_started",
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
    });

    expect(cardTitles()).toHaveLength(ISSUE_PAGE_SIZE * 2);
  });

  it("状态进入时间相同时，翻页合并后的卡片顺序须与后端分页顺序一致（不得向上插入已滚过的位置）", async () => {
    const all = makeBacklog(45, true);
    installFakeBackend(all);
    renderBoard();
    await waitFor(() => {
      expect(cardTitles()).toHaveLength(ISSUE_PAGE_SIZE);
    });
    const firstPage = cardTitles();

    scrollLaneToBottom(backlogCards());
    await waitFor(() => {
      expect(cardTitles()).toHaveLength(ISSUE_PAGE_SIZE * 2);
    });

    const expected = [...all]
      .sort(backendOrder)
      .slice(0, ISSUE_PAGE_SIZE * 2)
      .map((issue) => issue.title);
    expect(cardTitles().slice(0, ISSUE_PAGE_SIZE)).toEqual(firstPage);
    expect(cardTitles()).toEqual(expected);
  });

  it("整板重载进行中完成了翻页追加时，过期的重载结果须丢弃并补一次重载而不是截回第一页", async () => {
    const all = makeBacklog(45, false);
    installFakeBackend(all);
    renderBoard();
    await waitFor(() => {
      expect(cardTitles()).toHaveLength(ISSUE_PAGE_SIZE);
    });

    const realImpl = vi.mocked(listIssues).getMockImplementation()!;
    let releaseReload: () => void = () => {};
    vi.mocked(listIssues).mockImplementationOnce(async (input) => {
      await new Promise<void>((resolve) => {
        releaseReload = resolve;
      });
      return realImpl(input);
    });

    await act(async () => {
      emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
        projectId: 1,
        sessionId: 10,
        reason: "turn_started",
      });
      await new Promise((resolve) => setTimeout(resolve, 200));
    });

    scrollLaneToBottom(backlogCards());
    await waitFor(() => {
      expect(cardTitles()).toHaveLength(ISSUE_PAGE_SIZE * 2);
    });

    await act(async () => {
      releaseReload();
      await new Promise((resolve) => setTimeout(resolve, 400));
    });

    expect(cardTitles()).toHaveLength(ISSUE_PAGE_SIZE * 2);
  });

  it("翻页请求在途时整板重载先落地，过期的翻页结果须作废且之后仍可继续翻页", async () => {
    installFakeBackend(makeBacklog(45, false));
    renderBoard();
    await waitFor(() => {
      expect(cardTitles()).toHaveLength(ISSUE_PAGE_SIZE);
    });

    const realImpl = vi.mocked(listIssues).getMockImplementation()!;
    let releaseMore: () => void = () => {};
    vi.mocked(listIssues).mockImplementationOnce(async (input) => {
      await new Promise<void>((resolve) => {
        releaseMore = resolve;
      });
      return realImpl(input);
    });

    scrollLaneToBottom(backlogCards());
    await act(async () => {
      emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
        projectId: 1,
        sessionId: 10,
        reason: "turn_started",
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    await act(async () => {
      releaseMore();
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(cardTitles()).toHaveLength(ISSUE_PAGE_SIZE);

    scrollLaneToBottom(backlogCards());
    await waitFor(() => {
      expect(cardTitles()).toHaveLength(ISSUE_PAGE_SIZE * 2);
    });
    expect(new Set(cardTitles()).size).toBe(ISSUE_PAGE_SIZE * 2);
  });

  it("首屏加载在途期间收到同步或项目变更事件不并发发请求，首屏落地后补刷一次并展示最新列表", async () => {
    let resolveInitial: (value: {
      issues: IssueBoardRecord[];
      statusTotals: {
        planning: 0;
        backlog: number;
        running: number;
        review: number;
        blocked: 0;
        completed: number;
        cancelled: 0;
      };
    }) => void = () => undefined;
    const staleInitial = makeIssueBoardRecord({
      id: 1,
      number: 1,
      projectId: 1,
      title: "Issue-InitialStale",
      statusChangedAt: 1_700_000_000_000,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
    });
    const freshRemote = makeIssueBoardRecord({
      id: 2,
      number: 2,
      projectId: 1,
      title: "Issue-FreshRemote",
      source: "remote",
      provider: "github",
      externalNumber: 101,
      statusChangedAt: 1_700_000_100_000,
      createdAt: 1_700_000_100_000,
      updatedAt: 1_700_000_100_000,
    });

    vi.mocked(listIssues)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveInitial = resolve;
          }),
      )
      .mockResolvedValueOnce({
        issues: [freshRemote, staleInitial],
        statusTotals: {
          planning: 0,
          backlog: 2,
          running: 0,
          review: 0,
          blocked: 0,
          completed: 0,
          cancelled: 0,
        },
      });

    renderBoard();
    await waitFor(() => {
      expect(listIssues).toHaveBeenCalledTimes(1);
    });

    // 首屏未落地期间先后触发 ISSUE_SYNC_CHANGED_EVENT 与 PROJECT_LIST_CHANGED_EVENT，并跨过 120ms 防抖窗口
    await act(async () => {
      emitTauriEvent(ISSUE_SYNC_CHANGED_EVENT, {
        projectId: 1,
        outcome: "synced",
      });
      emitTauriEvent(PROJECT_LIST_CHANGED_EVENT, {
        projectId: 1,
        reason: "issue_source_settings",
      });
      await new Promise((resolve) => setTimeout(resolve, 200));
    });

    // 串行保护生效：首屏未落地前不得并发发出第二次 listIssues
    expect(listIssues).toHaveBeenCalledTimes(1);

    // 首屏落地后自动调度补刷并展示最新列表
    await act(async () => {
      resolveInitial({
        issues: [staleInitial],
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
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByText("Issue-InitialStale")).toBeInTheDocument();
    });

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });

    await waitFor(() => {
      expect(screen.getByText("Issue-FreshRemote")).toBeInTheDocument();
    });
    expect(listIssues).toHaveBeenCalledTimes(2);
  });
});

describe("SingleWindowGlobalIssuesCreateButton hiddenInAll 过滤", () => {
  it("仅展示未隐藏项目；全部隐藏时呈现空态且保留添加项目入口", async () => {
    const user = userEvent.setup();
    const onCreateIssueInProject = vi.fn();
    const onRequestAddProject = vi.fn();
    const mixedProjects = [
      toSingleWindowProjectSummary({
        ...makeSingleWindowProjectItem(1, "HiddenAlpha"),
        hiddenInAll: true,
      }),
      toSingleWindowProjectSummary({
        ...makeSingleWindowProjectItem(2, "VisibleBeta"),
        hiddenInAll: false,
      }),
    ];

    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <SingleWindowGlobalIssuesCreateButton
          projects={mixedProjects}
          onCreateIssueInProject={onCreateIssueInProject}
          onRequestAddProject={onRequestAddProject}
        />
      </I18nProvider>,
    );

    const createBtn = screen.getByRole("button", { name: "新建 Issue" });
    expect(createBtn).toHaveClass("issue-board-mode__create");
    expect(createBtn).toHaveTextContent("新建 Issue");
    await user.click(createBtn);
    const listbox = await screen.findByRole("listbox", {
      name: "选择新建 Issue 的项目",
    });
    expect(
      within(listbox).queryByRole("option", { name: "HiddenAlpha" }),
    ).not.toBeInTheDocument();
    expect(
      within(listbox).getByRole("option", { name: "VisibleBeta" }),
    ).toBeInTheDocument();

    await user.keyboard("{Escape}");

    const allHiddenProjects = [
      toSingleWindowProjectSummary({
        ...makeSingleWindowProjectItem(1, "HiddenAlpha"),
        hiddenInAll: true,
      }),
    ];
    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowGlobalIssuesCreateButton
          projects={allHiddenProjects}
          onCreateIssueInProject={onCreateIssueInProject}
          onRequestAddProject={onRequestAddProject}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "新建 Issue" }));
    const emptyListbox = await screen.findByRole("listbox", {
      name: "选择新建 Issue 的项目",
    });
    expect(within(emptyListbox).queryByRole("option")).not.toBeInTheDocument();
    expect(within(emptyListbox).getByText("暂无可用项目")).toBeInTheDocument();
    await user.click(
      within(emptyListbox).getByRole("button", { name: "添加项目…" }),
    );
    expect(onRequestAddProject).toHaveBeenCalledTimes(1);
  });
});

describe("SingleWindowGlobalIssuesBoard 7 阶段动态列与迁移刷新", () => {
  beforeEach(() => {
    vi.mocked(listIssues).mockReset();
    vi.mocked(getIssueBoardStageSettings).mockReset();
    vi.mocked(getIssueBoardStageSettings).mockResolvedValue(
      DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
    );
    tauriEventMocks.listeners.length = 0;
  });

  it("按 stageSettings 动态渲染 7/6/4 列且关闭 cancelled 后总计数排除已取消条数", async () => {
    const totals = {
      planning: 1,
      backlog: 2,
      running: 1,
      review: 1,
      blocked: 2,
      completed: 3,
      cancelled: 5,
    };
    vi.mocked(listIssues).mockResolvedValue({
      issues: [
        makeIssueBoardRecord({ id: 1, status: "planning", title: "Plan" }),
        makeIssueBoardRecord({ id: 2, status: "blocked", title: "Block" }),
        makeIssueBoardRecord({ id: 3, status: "cancelled", title: "Cancel" }),
      ],
      statusTotals: totals,
    });

    const sevenStages: IssueBoardStageSettingsRecord = {
      enablePlanningStage: true,
      enableBlockedStage: true,
      enableCancelledStage: true,
      planningCount: 1,
      blockedCount: 2,
      cancelledCount: 5,
    };

    vi.mocked(getIssueBoardStageSettings).mockResolvedValueOnce(sevenStages);
    const onCount7 = vi.fn();
    const view7 = render(
      <I18nProvider initialLocale="zh">
        <SingleWindowGlobalIssuesBoard
          projects={[]}
          hideHeader
          onIssueCountChange={onCount7}
          onOpenIssue={vi.fn()}
          onCreateIssueInProject={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("button", { name: "Cancel" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "已取消" })).toBeInTheDocument();
    expect(onCount7).toHaveBeenLastCalledWith(15);
    view7.unmount();

    vi.mocked(getIssueBoardStageSettings).mockResolvedValueOnce({
      ...sevenStages,
      enableCancelledStage: false,
    });
    const onCount6 = vi.fn();
    const view6 = render(
      <I18nProvider initialLocale="zh">
        <SingleWindowGlobalIssuesBoard
          projects={[]}
          hideHeader
          onIssueCountChange={onCount6}
          onOpenIssue={vi.fn()}
          onCreateIssueInProject={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("button", { name: "Block" }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByRole("region", { name: "已取消" })).toBeNull();
    });
    expect(onCount6).toHaveBeenLastCalledWith(10);
    view6.unmount();

    vi.mocked(getIssueBoardStageSettings).mockResolvedValueOnce({
      ...sevenStages,
      enablePlanningStage: false,
      enableBlockedStage: false,
      enableCancelledStage: false,
    });
    const onCount4 = vi.fn();
    render(
      <I18nProvider initialLocale="zh">
        <SingleWindowGlobalIssuesBoard
          projects={[]}
          hideHeader
          onIssueCountChange={onCount4}
          onOpenIssue={vi.fn()}
          onCreateIssueInProject={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );
    const kanban4 = await screen.findByRole("region", { name: "Issues 看板" });
    await waitFor(() => {
      expect(kanban4).toHaveAttribute("data-lane-count", "4");
    });
    await waitFor(() => {
      expect(onCount4).toHaveBeenLastCalledWith(7);
    });
  });

  it("仅在收到 migratedIssueCount > 0 的 stage settings 事件时静默重载", async () => {
    const baseSettings: IssueBoardStageSettingsRecord = {
      enablePlanningStage: true,
      enableBlockedStage: true,
      enableCancelledStage: true,
      planningCount: 1,
      blockedCount: 0,
      cancelledCount: 0,
    };
    vi.mocked(getIssueBoardStageSettings).mockResolvedValue(baseSettings);
    vi.mocked(listIssues)
      .mockResolvedValueOnce({
        issues: [
          makeIssueBoardRecord({
            id: 10,
            status: "planning",
            title: "AllPlanOld",
          }),
        ],
        statusTotals: {
          planning: 1,
          backlog: 0,
          running: 0,
          review: 0,
          blocked: 0,
          completed: 0,
          cancelled: 0,
        },
      })
      .mockResolvedValueOnce({
        issues: [
          makeIssueBoardRecord({
            id: 10,
            status: "backlog",
            title: "AllMigratedNew",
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

    renderBoard();
    expect(
      await screen.findByRole("button", { name: "AllPlanOld" }),
    ).toBeInTheDocument();
    expect(listIssues).toHaveBeenCalledTimes(1);

    await act(async () => {
      emitTauriEvent(ISSUE_BOARD_STAGE_SETTINGS_CHANGED_EVENT, {
        settings: { ...baseSettings, enableCancelledStage: false },
        migratedIssueCount: 0,
        affectedProjectIds: [],
      } satisfies IssueBoardStageSettingsChangedEvent);
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    expect(listIssues).toHaveBeenCalledTimes(1);

    await act(async () => {
      emitTauriEvent(ISSUE_BOARD_STAGE_SETTINGS_CHANGED_EVENT, {
        settings: {
          ...baseSettings,
          enablePlanningStage: false,
          planningCount: 0,
        },
        migratedIssueCount: 1,
        affectedProjectIds: [1],
      } satisfies IssueBoardStageSettingsChangedEvent);
      await new Promise((resolve) => setTimeout(resolve, 200));
    });

    expect(
      await screen.findByRole("button", { name: "AllMigratedNew" }),
    ).toBeInTheDocument();
    expect(listIssues).toHaveBeenCalledTimes(2);
  });
});

describe("SingleWindowGlobalIssuesBoard 双模式检索与列表分桶", () => {
  beforeEach(() => {
    vi.mocked(advanceIssueStatus).mockReset();
    vi.mocked(markIssueReview).mockReset();
    vi.mocked(listIssues).mockReset();
    vi.mocked(getIssueBoardStageSettings).mockReset();
    vi.mocked(getIssueBoardStageSettings).mockResolvedValue(
      DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
    );
  });

  it("省略可选模式参数时默认看板态，支持标题/#编号检索、切换列表分桶与 backlog 快捷启动", async () => {
    const user = userEvent.setup();
    const onOpenIssue = vi.fn();
    const projects = [
      toSingleWindowProjectSummary(makeSingleWindowProjectItem(1, "Alpha")),
    ];
    const backlogIssue = makeIssueBoardRecord({
      id: 1,
      number: 12,
      projectId: 1,
      status: "backlog",
      title: "Global Backlog Task",
    });
    const runningRemote = makeIssueBoardRecord({
      id: 2,
      number: 2,
      projectId: 1,
      status: "running",
      source: "remote",
      provider: "github",
      externalNumber: 777,
      remoteState: "open",
      linkedSessionId: 50,
      linkedSessionStatus: "running",
      linkedSessionAttention: "requested",
      title: "Global Remote Task",
    });
    const cancelledIssue = makeIssueBoardRecord({
      id: 3,
      number: 3,
      projectId: 1,
      status: "cancelled",
      title: "Global Cancelled Task",
    });

    vi.mocked(listIssues).mockResolvedValue({
      issues: [backlogIssue, runningRemote, cancelledIssue],
      statusTotals: {
        planning: 0,
        backlog: 1,
        running: 1,
        review: 0,
        blocked: 0,
        completed: 0,
        cancelled: 1,
      },
    });
    vi.mocked(getIssueBoardStageSettings).mockResolvedValue({
      ...DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
      enableCancelledStage: false,
    });

    const { container } = render(
      <I18nProvider initialLocale="zh">
        <SingleWindowGlobalIssuesBoard
          projects={projects}
          onOpenIssue={onOpenIssue}
          onCreateIssueInProject={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      await screen.findByRole("button", { name: "Global Backlog Task" }),
    ).toBeInTheDocument();
    expect(container.querySelector(".issue-card__attention")).toBeNull();
    expect(screen.queryByText(/需要确认|需介入/)).toBeNull();

    const searchInput = screen.getByPlaceholderText("搜索标题或编号…");
    await user.type(searchInput, "#777");
    expect(
      screen.queryByRole("button", { name: "Global Backlog Task" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Global Remote Task" }),
    ).toBeInTheDocument();

    await user.clear(searchInput);
    await user.click(screen.getByRole("button", { name: "列表模式" }));
    expect(screen.getByText("点击任意一行进入 Issue 详情")).toBeInTheDocument();

    const filters = within(screen.getByRole("group", { name: "Issue 开关" }));
    expect(filters.getByRole("button", { name: /开放中/ })).toHaveTextContent(
      "2",
    );
    expect(filters.getByRole("button", { name: /已关闭/ })).toHaveTextContent(
      "0",
    );

    const backlogRow = screen
      .getByRole("button", { name: "Global Backlog Task" })
      .closest(".issue-list-row")!;
    expect(backlogRow).toHaveTextContent("Alpha");
    const launchBtn = backlogRow.querySelector(".issue-list-row__run")!;
    expect(launchBtn).not.toBeNull();
    await user.click(launchBtn);
    expect(onOpenIssue).toHaveBeenCalledWith(1, {
      issueId: 1,
      intent: "run",
    });
  });

  it("supports cross-lane drag status transitions, confirmation cancel, completion delegation, and error alert", async () => {
    const user = userEvent.setup();
    const onOpenIssue = vi.fn();
    const backlogIssue = makeIssueBoardRecord({
      id: 1,
      number: 1,
      projectId: 1,
      status: "backlog",
      title: "All Drag Backlog",
    });
    const runningSessionIssue = makeIssueBoardRecord({
      id: 2,
      number: 2,
      projectId: 1,
      status: "running",
      linkedSessionId: 88,
      linkedSessionStatus: "running",
      title: "All Drag Running",
    });
    const completedIssue = makeIssueBoardRecord({
      id: 3,
      number: 3,
      projectId: 1,
      status: "completed",
      linkedSessionId: 99,
      linkedSessionDisplayMode: "json",
      linkedSessionProviderSessionId: "prov-99",
      title: "All Drag Completed",
    });
    const reviewIssue = makeIssueBoardRecord({
      id: 4,
      number: 4,
      projectId: 1,
      status: "review",
      title: "All Drag Review",
    });

    vi.mocked(listIssues).mockResolvedValue({
      issues: [backlogIssue, runningSessionIssue, completedIssue, reviewIssue],
      statusTotals: {
        planning: 0,
        backlog: 1,
        running: 1,
        review: 1,
        blocked: 0,
        completed: 1,
        cancelled: 0,
      },
    });
    vi.mocked(advanceIssueStatus).mockResolvedValueOnce({
      ...backlogIssue,
      status: "review",
      statusChangedAt: 2_000_000_000_000,
    });
    vi.mocked(markIssueReview).mockResolvedValueOnce({
      ...runningSessionIssue,
      status: "review",
      statusChangedAt: 2_000_000_000_001,
    });

    render(
      <I18nProvider initialLocale="zh">
        <SingleWindowGlobalIssuesBoard
          projects={[
            toSingleWindowProjectSummary(
              makeSingleWindowProjectItem(1, "Alpha"),
            ),
          ]}
          onOpenIssue={onOpenIssue}
          onCreateIssueInProject={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );

    await screen.findByRole("button", { name: "All Drag Backlog" });
    const reviewLane = screen.getByRole("region", { name: "待验收" });
    const runningLane = screen.getByRole("region", { name: "进行中" });
    const completedLane = screen.getByRole("region", { name: "已完成" });

    // 1. 禁止流转（completed -> review）直接忽略
    fireEvent.drop(reviewLane, {
      dataTransfer: { getData: () => "3" },
    });
    expect(advanceIssueStatus).not.toHaveBeenCalled();

    // 2. completed -> running 或带会话切 completed 委托给 onOpenIssue
    fireEvent.drop(runningLane, {
      dataTransfer: { getData: () => "3" },
    });
    expect(onOpenIssue).toHaveBeenCalledWith(1, { issueId: 3 });

    fireEvent.drop(completedLane, {
      dataTransfer: { getData: () => "2" },
    });
    expect(onOpenIssue).toHaveBeenCalledWith(1, { issueId: 2 });

    // 3. running (linkedSessionStatus=running) -> review 调用 markIssueReview
    fireEvent.drop(reviewLane, {
      dataTransfer: { getData: () => "2" },
    });
    await waitFor(() => {
      expect(markIssueReview).toHaveBeenCalledWith({
        projectId: 1,
        issueId: 2,
      });
    });

    // 4. backlog -> review 调用 advanceIssueStatus
    fireEvent.drop(reviewLane, {
      dataTransfer: { getData: () => "1" },
    });
    await waitFor(() => {
      expect(advanceIssueStatus).toHaveBeenCalledWith({
        projectId: 1,
        issueId: 1,
        targetStatus: "review",
      });
    });

    // 5. 向后流转（review -> running）弹确认框，取消不调用 advanceIssueStatus
    fireEvent.drop(runningLane, {
      dataTransfer: { getData: () => "4" },
    });
    const confirmDialog = await screen.findByRole("dialog");
    await user.click(
      within(confirmDialog).getByRole("button", { name: "取消" }),
    );
    expect(advanceIssueStatus).toHaveBeenCalledTimes(1);

    // 6. advanceIssueStatus 异常展示错误弹窗
    vi.mocked(advanceIssueStatus).mockRejectedValueOnce(
      new Error("all move failed"),
    );
    fireEvent.drop(completedLane, {
      dataTransfer: { getData: () => "4" },
    });
    expect(await screen.findByText("all move failed")).toBeInTheDocument();
  });

  it("useGlobalIssuesBoardData 覆盖重复翻页拦截、无更多/失败保护、同状态早退与卸载防并发", async () => {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <I18nProvider initialLocale="zh">{children}</I18nProvider>
    );
    const onOpenIssue = vi.fn();

    // 1. 首屏未落地前卸载：resolve 与 reject 均不得更新已卸载组件状态
    let rejectInitial: (err: Error) => void = () => undefined;
    vi.mocked(listIssues).mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectInitial = reject;
        }),
    );
    const unmountedReject = renderHook(
      () => useGlobalIssuesBoardData(onOpenIssue),
      { wrapper },
    );
    unmountedReject.unmount();
    await act(async () => {
      rejectInitial(new Error("late failure"));
      await Promise.resolve();
    });

    let resolveInitial: (value: {
      issues: IssueBoardRecord[];
      statusTotals: {
        planning: 0;
        backlog: number;
        running: 0;
        review: 0;
        blocked: 0;
        completed: 0;
        cancelled: 0;
      };
    }) => void = () => undefined;
    vi.mocked(listIssues).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveInitial = resolve;
        }),
    );
    const unmountedSuccess = renderHook(
      () => useGlobalIssuesBoardData(onOpenIssue),
      { wrapper },
    );
    unmountedSuccess.unmount();
    await act(async () => {
      resolveInitial({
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
      await Promise.resolve();
    });

    // 首屏挂载中失败写入 errorMessage
    vi.mocked(listIssues).mockRejectedValueOnce(
      new Error("initial load failed"),
    );
    const mountedError = renderHook(
      () => useGlobalIssuesBoardData(onOpenIssue),
      {
        wrapper,
      },
    );
    await waitFor(() => {
      expect(mountedError.result.current.isLoading).toBe(false);
    });
    expect(mountedError.result.current.errorMessage).toBe(
      "initial load failed",
    );
    mountedError.unmount();

    // 2. 正常加载满页后覆盖 handleLoadMore（并发重入、失败与无更多）及卸载中 handleMoveIssueStatus
    const fullBacklog = makeBacklog(ISSUE_PAGE_SIZE, false);
    vi.mocked(listIssues).mockResolvedValueOnce({
      issues: fullBacklog,
      statusTotals: {
        planning: 0,
        backlog: ISSUE_PAGE_SIZE + 5,
        running: 0,
        review: 0,
        blocked: 0,
        completed: 0,
        cancelled: 0,
      },
    });
    const hook = renderHook(() => useGlobalIssuesBoardData(onOpenIssue), {
      wrapper,
    });
    await waitFor(() => {
      expect(hook.result.current.isLoading).toBe(false);
    });

    // 同状态流转早退
    await act(async () => {
      await hook.result.current.handleMoveIssueStatus(
        fullBacklog[0]!,
        "backlog",
      );
    });
    expect(advanceIssueStatus).not.toHaveBeenCalled();

    // 并发重入 handleLoadMore + 失败分支
    let rejectLoadMore: (err: Error) => void = () => undefined;
    vi.mocked(listIssues).mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectLoadMore = reject;
        }),
    );
    await act(async () => {
      const first = hook.result.current.handleLoadMore("backlog");
      const duplicate = hook.result.current.handleLoadMore("backlog");
      rejectLoadMore(new Error("load more error"));
      await Promise.all([first, duplicate]);
    });
    expect(hook.result.current.errorMessage).toBe("load more error");

    // hasMore === false 的列调用 handleLoadMore 早退
    await act(async () => {
      await hook.result.current.handleLoadMore("review");
    });

    // move 在途期间卸载
    let resolveMove: (val: IssueBoardRecord) => void = () => undefined;
    vi.mocked(advanceIssueStatus).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveMove = resolve;
        }),
    );
    const movePromise = hook.result.current.handleMoveIssueStatus(
      fullBacklog[0]!,
      "review",
    );
    await waitFor(() => {
      expect(advanceIssueStatus).toHaveBeenCalledTimes(1);
    });
    hook.unmount();
    await act(async () => {
      resolveMove({ ...fullBacklog[0]!, status: "review" });
      await movePromise;
    });
  });
});
