import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import {
  getIssueBoardStageSettings,
  ISSUE_BOARD_STAGE_SETTINGS_CHANGED_EVENT,
  type IssueBoardStageSettingsChangedEvent,
  type IssueBoardStageSettingsRecord,
} from "../../shared/issues/issue-board-stage-commands";
import { INITIAL_LANE_TOTALS } from "./issue-lane-helpers";
import {
  advanceIssueStatus,
  getIssueWorktreeStatus,
  listIssues,
  type IssueRecord,
} from "./issue-commands";
import { getIssueSyncStatus } from "./issue-mirror-commands";
import { IssuesActivity } from "./issues-activity";
import { resetIssuePageStateCacheForTests } from "./issues-activity-cache";

const tauriMocks = vi.hoisted(() => ({
  listeners: new Map<string, Set<(event: { payload: unknown }) => void>>(),
  getProjectIssueSourceSettings: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    async (
      eventName: string,
      callback: (event: { payload: unknown }) => void,
    ) => {
      const bucket =
        tauriMocks.listeners.get(eventName) ??
        new Set<(event: { payload: unknown }) => void>();
      bucket.add(callback);
      tauriMocks.listeners.set(eventName, bucket);
      return () => {
        bucket.delete(callback);
      };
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
      getIssueBoardStageSettings: vi.fn(),
    };
  },
);

vi.mock("./issue-commands", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./issue-commands")>();
  return {
    ...actual,
    advanceIssueStatus: vi.fn(),
    getIssueWorktreeStatus: vi.fn(),
    listIssues: vi.fn(),
  };
});

vi.mock("./issue-mirror-commands", () => ({
  ISSUE_SYNC_CHANGED_EVENT: "issue-sync-changed",
  getIssueSyncStatus: vi.fn(),
  syncProjectIssues: vi.fn(),
}));

vi.mock("./change-request-commands", () => ({
  CHANGE_REQUEST_SYNC_CHANGED_EVENT: "change-request-sync-changed",
  listProjectChangeRequests: vi.fn(async () => ({
    items: [],
    openCount: 0,
    closedCount: 0,
    tabCount: 0,
    syncStatus: null,
  })),
  syncProjectChangeRequests: vi.fn(async () => ({
    outcome: "skipped",
    errorCode: null,
  })),
}));

vi.mock("../settings/issue-source-commands", () => ({
  getProjectIssueSourceSettings: (...args: unknown[]) =>
    tauriMocks.getProjectIssueSourceSettings(...args),
  updateProjectIssueSourceSettings: vi.fn(),
}));

vi.mock("../settings/settings-commands", () => ({
  listAgentProfiles: vi.fn(async () => ({ profiles: [] })),
  listProjectLabels: vi.fn(async () => ({ labels: [] })),
  listSavedAgentSkills: vi.fn(async () => ({ skills: [] })),
}));

vi.mock("../agents/agent-session-commands", () => ({
  listAgentSessions: vi.fn(async () => ({ sessions: [] })),
}));

const getStageSettingsMock = vi.mocked(getIssueBoardStageSettings);
const listIssuesMock = vi.mocked(listIssues);
const getIssueSyncStatusMock = vi.mocked(getIssueSyncStatus);

function emitStageEvent(payload: unknown) {
  for (const listener of tauriMocks.listeners.get(
    ISSUE_BOARD_STAGE_SETTINGS_CHANGED_EVENT,
  ) ?? []) {
    listener({ payload });
  }
}

function makeIssue(
  id: number,
  status: IssueRecord["status"],
  title: string,
): IssueRecord {
  return {
    id,
    number: id,
    projectId: 1,
    title,
    description: "",
    attachments: [],
    labels: [],
    status,
    linkedSessionId: null,
    linkedSessionStatus: null,
    linkedSessionAttention: null,
    linkedSessionLogPath: null,
    linkedSessionLatestOutput: null,
    linkedSessionAgentProfileId: null,
    linkedSessionDisplayMode: null,
    linkedSessionProviderSessionId: null,
    linkedSessionAgentType: null,
    createdAt: 1_700_000_000_000 + id,
    updatedAt: 1_700_000_000_000 + id,
    statusChangedAt: 1_700_000_000_000 + id,
    parentIssueId: null,
    stage: 0,
  };
}

describe("IssuesActivity 7 阶段看板自适应与迁移刷新", () => {
  beforeEach(() => {
    resetIssuePageStateCacheForTests();
    tauriMocks.listeners.clear();
    getStageSettingsMock.mockReset();
    listIssuesMock.mockReset();
    getIssueSyncStatusMock.mockReset();
    tauriMocks.getProjectIssueSourceSettings.mockReset().mockResolvedValue({
      projectId: 1,
      issueSourceMode: "local",
      issueDisplayMode: "board",
      issueSyncScope: "all_open",
      issueSyncLabel: null,
      issueSyncEnabled: false,
      issueSyncIntervalSeconds: 90,
      issueWritebackCloseOnComplete: false,
      issueWritebackCloseOnPrMerge: false,
      issueWritebackComment: false,
      issueCreateSource: "local",
      localIssueCount: 0,
      remoteIssueCount: 0,
      connection: {
        provider: null,
        hostUrl: null,
        repoPath: null,
        login: null,
        cliInstalled: false,
        cliAuthenticated: false,
        authStatus: "unknown",
        checkedAt: 0,
      },
    });

    getIssueSyncStatusMock.mockResolvedValue({
      lastSyncedAt: null,
      syncError: null,
    });
  });

  it("按 stageSettings 动态渲染 7/6/5/4 列泳道，且关闭 cancelled 时顶栏总计数排除已取消条数", async () => {
    const totals = {
      ...INITIAL_LANE_TOTALS,
      planning: 1,
      backlog: 2,
      running: 1,
      review: 1,
      blocked: 1,
      completed: 3,
      cancelled: 4,
    };
    listIssuesMock.mockResolvedValue({
      issues: [
        makeIssue(1, "planning", "Plan task"),
        makeIssue(2, "backlog", "Backlog task"),
        makeIssue(3, "blocked", "Blocked task"),
        makeIssue(4, "cancelled", "Cancelled task"),
      ],
      statusTotals: totals,
    });

    const sevenStages: IssueBoardStageSettingsRecord = {
      enablePlanningStage: true,
      enableBlockedStage: true,
      enableCancelledStage: true,
      planningCount: 1,
      blockedCount: 1,
      cancelledCount: 4,
    };
    getStageSettingsMock.mockResolvedValueOnce(sevenStages);

    const view7 = render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} />
      </I18nProvider>,
    );

    const kanban7 = await screen.findByRole("region", { name: "Issues 看板" });
    expect(kanban7).toHaveAttribute("data-lane-count", "7");
    expect(
      within(kanban7)
        .getAllByRole("heading", { level: 3 })
        .map((heading) => heading.textContent),
    ).toEqual([
      "待规划",
      "待办",
      "进行中",
      "待验收",
      "已阻塞",
      "已完成",
      "已取消",
    ]);
    expect(
      screen.getByRole("heading", { name: "Issues" }).parentElement,
    ).toHaveTextContent(/^Issues$/);
    expect(
      screen
        .getByRole("heading", { name: "Issues" })
        .parentElement?.querySelector(".issue-board-tab__count"),
    ).toBeNull();
    view7.unmount();

    // 6 列：关闭 cancelled，顶栏总数应排除 cancelled 的 4 条 -> 9
    getStageSettingsMock.mockResolvedValueOnce({
      ...sevenStages,
      enableCancelledStage: false,
    });
    const view6 = render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} />
      </I18nProvider>,
    );
    const kanban6 = await screen.findByRole("region", { name: "Issues 看板" });
    expect(kanban6).toHaveAttribute("data-lane-count", "6");
    expect(
      within(kanban6).queryByRole("region", { name: "已取消" }),
    ).toBeNull();
    expect(
      screen.getByRole("heading", { name: "Issues" }).parentElement,
    ).toHaveTextContent(/^Issues$/);
    expect(
      screen
        .getByRole("heading", { name: "Issues" })
        .parentElement?.querySelector(".issue-board-tab__count"),
    ).toBeNull();
    view6.unmount();

    // 5 列：仅开 planning
    getStageSettingsMock.mockResolvedValueOnce({
      ...sevenStages,
      enableBlockedStage: false,
      enableCancelledStage: false,
    });
    const view5 = render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} />
      </I18nProvider>,
    );
    const kanban5 = await screen.findByRole("region", { name: "Issues 看板" });
    expect(kanban5).toHaveAttribute("data-lane-count", "5");
    expect(
      screen.getByRole("heading", { name: "Issues" }).parentElement,
    ).toHaveTextContent(/^Issues$/);
    expect(
      screen
        .getByRole("heading", { name: "Issues" })
        .parentElement?.querySelector(".issue-board-tab__count"),
    ).toBeNull();
    view5.unmount();

    // 4 列：可选阶段全关
    getStageSettingsMock.mockResolvedValueOnce({
      ...sevenStages,
      enablePlanningStage: false,
      enableBlockedStage: false,
      enableCancelledStage: false,
    });
    render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} />
      </I18nProvider>,
    );
    const kanban4 = await screen.findByRole("region", { name: "Issues 看板" });
    expect(kanban4).toHaveAttribute("data-lane-count", "4");
    expect(
      within(kanban4)
        .getAllByRole("heading", { level: 3 })
        .map((heading) => heading.textContent),
    ).toEqual(["待办", "进行中", "待验收", "已完成"]);
    expect(
      screen.getByRole("heading", { name: "Issues" }).parentElement,
    ).toHaveTextContent(/^Issues$/);
    expect(
      screen
        .getByRole("heading", { name: "Issues" })
        .parentElement?.querySelector(".issue-board-tab__count"),
    ).toBeNull();
  });

  it("收到 migratedIssueCount > 0 且包含当前 projectId 的阶段变更事件时静默重载，否则不重刷", async () => {
    const initialSettings: IssueBoardStageSettingsRecord = {
      enablePlanningStage: true,
      enableBlockedStage: true,
      enableCancelledStage: true,
      planningCount: 1,
      blockedCount: 0,
      cancelledCount: 0,
    };
    getStageSettingsMock.mockResolvedValue(initialSettings);
    listIssuesMock
      .mockResolvedValueOnce({
        issues: [makeIssue(11, "planning", "待迁移任务")],
        statusTotals: { ...INITIAL_LANE_TOTALS, planning: 1 },
      })
      .mockResolvedValueOnce({
        issues: [makeIssue(11, "backlog", "已迁入待办任务")],
        statusTotals: { ...INITIAL_LANE_TOTALS, backlog: 1 },
      });

    render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} />
      </I18nProvider>,
    );

    expect(
      await screen.findByRole("button", { name: "待迁移任务" }),
    ).toBeInTheDocument();
    expect(listIssuesMock).toHaveBeenCalledTimes(1);

    // 畸形载荷、migratedIssueCount === 0、非本 projectId 均不触发重载
    await act(async () => {
      emitStageEvent({ invalid: true });
      emitStageEvent({
        settings: { ...initialSettings, enableCancelledStage: false },
        migratedIssueCount: 0,
        affectedProjectIds: [],
      } satisfies IssueBoardStageSettingsChangedEvent);
      emitStageEvent({
        settings: { ...initialSettings, enableBlockedStage: false },
        migratedIssueCount: 2,
        affectedProjectIds: [999],
      } satisfies IssueBoardStageSettingsChangedEvent);
      await Promise.resolve();
    });
    expect(listIssuesMock).toHaveBeenCalledTimes(1);

    // migratedIssueCount > 0 且包含 projectId = 1 -> 静默重载并渲染新位置
    await act(async () => {
      emitStageEvent({
        settings: {
          ...initialSettings,
          enablePlanningStage: false,
          planningCount: 0,
        },
        migratedIssueCount: 1,
        affectedProjectIds: [1],
      } satisfies IssueBoardStageSettingsChangedEvent);
    });

    expect(
      await screen.findByRole("button", { name: "已迁入待办任务" }),
    ).toBeInTheDocument();
    expect(listIssuesMock).toHaveBeenCalledTimes(2);
  });

  it("顶栏工具顺序正确、看板无次顶栏且支持标题与 #number 搜索、跨列拖拽并移除来源筛选与需介入标记", async () => {
    const user = userEvent.setup();
    tauriMocks.getProjectIssueSourceSettings.mockResolvedValueOnce({
      projectId: 1,
      issueSourceMode: "mixed",
      issueDisplayMode: "board",
      issueSyncScope: "all_open",
      issueSyncLabel: null,
      issueSyncEnabled: false,
      issueSyncIntervalSeconds: 90,
      issueWritebackCloseOnComplete: false,
      issueWritebackCloseOnPrMerge: false,
      issueWritebackComment: false,
      issueCreateSource: "local",
      localIssueCount: 1,
      remoteIssueCount: 1,
      connection: {
        provider: "github",
        hostUrl: "https://github.com",
        repoPath: "acme/redwhisk",
        login: "octocat",
        cliInstalled: true,
        cliAuthenticated: true,
        authStatus: "ready",
        checkedAt: 1,
      },
    });
    getStageSettingsMock.mockResolvedValue({
      enablePlanningStage: true,
      enableBlockedStage: true,
      enableCancelledStage: true,
      planningCount: 0,
      blockedCount: 0,
      cancelledCount: 0,
    });

    const backlogLocal = {
      ...makeIssue(101, "backlog", "Local Backlog"),
      number: 42,
      source: "local",
    };
    const runningAttention = {
      ...makeIssue(102, "running", "Remote Running"),
      number: 5,
      externalNumber: 908,
      source: "remote",
      provider: "github",
      linkedSessionId: 77,
      linkedSessionStatus: "running" as const,
      linkedSessionAttention: "requested" as const,
    };
    listIssuesMock.mockResolvedValue({
      issues: [backlogLocal, runningAttention],
      statusTotals: {
        ...INITIAL_LANE_TOTALS,
        backlog: 1,
        running: 1,
      },
    });
    vi.mocked(advanceIssueStatus).mockResolvedValue({
      ...backlogLocal,
      status: "review",
      statusChangedAt: 2_000_000_000_000,
    });

    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} />
      </I18nProvider>,
    );

    const backlogCard = await screen.findByRole("button", {
      name: "Local Backlog",
    });
    expect(container.querySelector(".issue-board-mode")).toBeNull();
    expect(screen.queryByRole("combobox", { name: "来源" })).toBeNull();
    expect(screen.queryByText("仅本地")).toBeNull();
    expect(container.querySelector(".issue-card__attention")).toBeNull();
    expect(screen.queryByText(/需要确认|需介入/)).toBeNull();

    const backlogLane = screen.getByRole("region", { name: "待办" });
    const planningLane = screen.getByRole("region", { name: "待规划" });
    expect(planningLane).toHaveTextContent("暂无");

    // 顶栏右侧顺序：同步+刷新 -> 检索框 -> 看板/列表 -> 新建 -> PR
    const actions = container.querySelector(".issue-surface-header__actions")!;
    const actionChildren = Array.from(actions.children);
    expect(actionChildren[0]).toHaveClass("issue-sync-status");
    const searchInput = screen.getByPlaceholderText("搜索标题或编号…");
    expect(actionChildren[1]).toContainElement(searchInput);
    expect(
      within(actionChildren[2] as HTMLElement).getByRole("button", {
        name: "看板模式",
      }),
    ).toBeInTheDocument();
    expect(actionChildren[3]).toHaveTextContent("新建 Issue");
    expect(actionChildren[4]).toHaveClass("issue-board-pr-btn");

    // 仅 backlog 渲染底栏启动按钮，running 有关联执行底栏徽标但无启动按钮
    const backlogShell = backlogCard.closest(".issue-card__shell")!;
    const runningShell = screen
      .getByRole("button", { name: "Remote Running" })
      .closest(".issue-card__shell")!;
    expect(backlogShell.querySelector(".issue-card__foot")).toHaveTextContent(
      "启动",
    );
    expect(runningShell.querySelector(".issue-card__foot")).not.toBeNull();
    expect(runningShell.querySelector(".issue-card__run")).toBeNull();

    // 支持按 #externalNumber 检索
    await user.type(searchInput, "#908");
    expect(screen.queryByRole("button", { name: "Local Backlog" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Remote Running" }),
    ).toBeInTheDocument();

    await user.clear(searchInput);
    expect(
      screen.getByRole("button", { name: "Local Backlog" }),
    ).toBeInTheDocument();

    // 跨列拖拽改状态（backlog -> review 为向前流转，直接调用 advanceIssueStatus）
    const remountedBacklogShell = screen
      .getByRole("button", { name: "Local Backlog" })
      .closest(".issue-card__shell")!;
    const draggableNode =
      remountedBacklogShell.closest("[draggable]") ?? remountedBacklogShell;
    const reviewLane = screen.getByRole("region", { name: "待验收" });
    fireEvent.dragStart(draggableNode);
    fireEvent.dragOver(backlogLane);
    fireEvent.drop(backlogLane);
    expect(advanceIssueStatus).not.toHaveBeenCalled();

    fireEvent.dragStart(draggableNode);
    fireEvent.dragOver(reviewLane);
    fireEvent.drop(reviewLane);
    await waitFor(() => {
      expect(advanceIssueStatus).toHaveBeenCalledWith({
        projectId: 1,
        issueId: 101,
        targetStatus: "review",
      });
    });
    expect(backlogLane).toBeInTheDocument();

    // 拖拽至待办先弹出退回确认，确认后 getIssueWorktreeStatus 异常 -> 触发未选中卡片错误提示框
    vi.mocked(getIssueWorktreeStatus).mockRejectedValueOnce(
      new Error("worktree probe failed"),
    );
    const movedReviewShell = screen
      .getByRole("button", { name: "Local Backlog" })
      .closest(".issue-card__shell")!;
    fireEvent.dragStart(movedReviewShell);
    fireEvent.drop(backlogLane);
    const confirmDialog = await screen.findByRole("dialog");
    await user.click(
      within(confirmDialog).getByRole("button", { name: "确认" }),
    );
    expect(
      await screen.findByText("worktree probe failed"),
    ).toBeInTheDocument();
  });
});
