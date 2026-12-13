import { act, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import {
  getIssueBoardStageSettings,
  ISSUE_BOARD_STAGE_SETTINGS_CHANGED_EVENT,
  type IssueBoardStageSettingsChangedEvent,
  type IssueBoardStageSettingsRecord,
} from "../../shared/issues/issue-board-stage-commands";
import { INITIAL_LANE_TOTALS } from "./issue-lane-helpers";
import { listIssues, type IssueRecord } from "./issue-commands";
import { getIssueSyncStatus } from "./issue-mirror-commands";
import { IssuesActivity } from "./issues-activity";
import { resetIssuePageStateCacheForTests } from "./issues-activity-cache";

const tauriMocks = vi.hoisted(() => ({
  listeners: new Map<string, Set<(event: { payload: unknown }) => void>>(),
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
  getProjectIssueSourceSettings: vi.fn(async () => ({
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
  })),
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
  };
}

describe("IssuesActivity 7 阶段看板自适应与迁移刷新", () => {
  beforeEach(() => {
    resetIssuePageStateCacheForTests();
    tauriMocks.listeners.clear();
    getStageSettingsMock.mockReset();
    listIssuesMock.mockReset();
    getIssueSyncStatusMock.mockReset();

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
    ).toHaveTextContent("13");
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
    ).toHaveTextContent("9");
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
    ).toHaveTextContent("8");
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
    ).toHaveTextContent("7");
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
});
