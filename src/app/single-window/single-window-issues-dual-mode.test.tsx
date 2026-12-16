import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { INITIAL_LANE_TOTALS } from "../../features/issues/issue-lane-helpers";
import { listIssues } from "../../features/issues/issue-commands";
import { DEFAULT_ISSUE_BOARD_STAGE_SETTINGS } from "../../shared/issues/issue-stages";
import { getIssueBoardStageSettings } from "../../shared/issues/issue-board-stage-commands";
import { I18nProvider } from "../../shared/i18n/i18n";
import { makeIssueBoardRecord } from "../../test/issue-fixture";
import { SingleWindowIssuesView } from "./single-window-issues-view";
import { makeSingleWindowProjectItem } from "./single-window-test-fixtures";
import { toSingleWindowProjectSummary } from "./single-window-types";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => undefined),
}));
vi.mock("../../features/issues/issue-commands", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../features/issues/issue-commands")
    >();
  return {
    ...actual,
    listIssues: vi.fn(),
  };
});
vi.mock("../../features/issues/change-request-commands", () => ({
  CHANGE_REQUEST_SYNC_CHANGED_EVENT: "change-request-sync-changed",
  listProjectChangeRequests: vi.fn(async () => ({
    rows: [],
    tabCount: 0,
    counts: { open: 0, closed: 0 },
    pullRequestRefs: [],
    lastSyncedAt: null,
    syncError: null,
  })),
  syncProjectChangeRequests: vi.fn(async () => ({ outcome: "skipped" })),
}));
vi.mock("../../features/settings/issue-source-commands", () => ({
  getProjectIssueSourceSettings: vi.fn(async (projectId: number) => ({
    projectId,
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
      getIssueBoardStageSettings: vi.fn(
        async () => DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
      ),
    };
  },
);

describe("SingleWindowIssuesView All 态顶栏统一与双模式", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getIssueBoardStageSettings).mockResolvedValue(
      DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
    );
  });

  it("All 态顶栏统一为同步+刷新 -> 检索 -> 看板/列表 -> 新建 -> PR，支持切换列表模式与标题/#编号搜索", async () => {
    const user = userEvent.setup();
    const onOpenIssueInProject = vi.fn();
    vi.mocked(listIssues).mockResolvedValue({
      issues: [
        makeIssueBoardRecord({
          id: 401,
          number: 15,
          projectId: 1,
          title: "Alpha 可搜索任务",
          status: "backlog",
        }),
        makeIssueBoardRecord({
          id: 402,
          number: 22,
          externalNumber: 901,
          projectId: 2,
          source: "remote",
          provider: "github",
          remoteState: "closed",
          status: "completed",
          title: "Beta 已完成任务",
        }),
      ],
      statusTotals: { ...INITIAL_LANE_TOTALS, backlog: 1, completed: 1 },
    });

    const projects = [
      toSingleWindowProjectSummary(makeSingleWindowProjectItem(1, "Alpha")),
      toSingleWindowProjectSummary(makeSingleWindowProjectItem(2, "Beta")),
    ];

    const { container } = render(
      <I18nProvider initialLocale="zh">
        <SingleWindowIssuesView
          projects={projects}
          projectScope="all"
          issuesDrill={null}
          requestedIssue={null}
          issueCreateRequest={null}
          onAnchorProject={vi.fn()}
          onRequestAddProject={vi.fn()}
          onOpenAgentSession={vi.fn()}
          onOpenIssueInProject={onOpenIssueInProject}
          onCreateIssueInProject={vi.fn()}
          onExitIssuesDrill={vi.fn()}
          onOpenProjectSettingsLabels={vi.fn()}
          onOpenProjectSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    await screen.findByRole("button", { name: "Alpha 可搜索任务" });
    expect(container.querySelector(".issue-board-mode")).toBeNull();

    const headerActions = container.querySelector(
      ".sw-global-issues-shell > .issue-surface-header .issue-surface-header__actions",
    )!;
    const searchInput = screen.getByPlaceholderText("搜索标题或编号…");
    expect(headerActions).toContainElement(searchInput);
    const listBtn = within(headerActions as HTMLElement).getByRole("button", {
      name: "列表模式",
    });
    const newBtn = within(headerActions as HTMLElement).getByRole("button", {
      name: "新建 Issue",
    });
    const prBtn = headerActions.querySelector(".issue-board-pr-btn")!;
    expect(
      Boolean(
        searchInput.compareDocumentPosition(listBtn) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);
    expect(
      Boolean(
        listBtn.compareDocumentPosition(newBtn) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);
    expect(
      Boolean(
        newBtn.compareDocumentPosition(prBtn) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);

    await user.click(listBtn);
    expect(screen.getByText("点击任意一行进入 Issue 详情")).toBeInTheDocument();

    const backlogRow = screen
      .getByRole("button", { name: "Alpha 可搜索任务" })
      .closest(".issue-list-row")!;
    expect(backlogRow).toHaveTextContent("Alpha");
    await user.click(backlogRow.querySelector(".issue-list-row__run")!);
    expect(onOpenIssueInProject).toHaveBeenCalledWith(1, {
      issueId: 401,
      intent: "run",
    });

    const closedChip = screen.getByRole("button", { name: /已关闭/ });
    expect(closedChip).toHaveTextContent("1");
    await user.click(closedChip);
    expect(
      screen.getByRole("button", { name: "Beta 已完成任务" }),
    ).toBeInTheDocument();

    await user.type(searchInput, "#901");
    expect(
      screen.getByRole("button", { name: "Beta 已完成任务" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Alpha 可搜索任务" }),
    ).toBeNull();
  });
});
