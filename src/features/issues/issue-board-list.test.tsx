import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import { DEFAULT_ISSUE_BOARD_STAGE_SETTINGS } from "../../shared/issues/issue-stages";
import { makeIssueBoardRecord } from "../../test/issue-fixture";
import { IssueBoardHeader } from "./issue-board-header";
import { IssueBoardList } from "./issue-board-list";
import {
  filterIssuesByTitle,
  issueExecutionBadgeLabel,
  issueListBucket,
  issueTitleMatches,
} from "./issue-board-list-model";
import { IssuesKanban } from "./issues-kanban";
import type { IssueStatus } from "./issue-commands";
import { INITIAL_LANE_LOAD_STATE } from "./issue-lane-helpers";
import { IssuesActivityBoard } from "./issues-activity-board";

function makeStageIssues(): ReturnType<typeof makeIssueBoardRecord>[] {
  const statuses: Array<{ status: IssueStatus; title: string }> = [
    { status: "planning", title: "Planning Issue" },
    { status: "backlog", title: "Backlog Issue" },
    { status: "running", title: "Running Issue" },
    { status: "review", title: "Review Issue" },
    { status: "blocked", title: "Blocked Issue" },
    { status: "completed", title: "Completed Issue" },
    { status: "cancelled", title: "Cancelled Issue" },
  ];
  return statuses.map((item, index) =>
    makeIssueBoardRecord({
      id: index + 1,
      number: index + 1,
      status: item.status,
      title: item.title,
    }),
  );
}

describe("IssueBoardList", () => {
  it("renders a stage badge with dot and localized label for all 7 stages", () => {
    const issues = makeStageIssues();
    const { container } = render(
      <I18nProvider initialLocale="zh">
        <IssueBoardList
          bucket="open"
          isLoading={false}
          issues={issues}
          selectedIssueId={null}
          toDescriptionExcerpt={(markdown) => markdown}
          onOpenIssue={vi.fn()}
        />
      </I18nProvider>,
    );

    const expected: Array<[string, IssueStatus, string]> = [
      ["Planning Issue", "planning", "待规划"],
      ["Backlog Issue", "backlog", "待办"],
      ["Running Issue", "running", "进行中"],
      ["Review Issue", "review", "待验收"],
      ["Blocked Issue", "blocked", "已阻塞"],
      ["Completed Issue", "completed", "已完成"],
      ["Cancelled Issue", "cancelled", "已取消"],
    ];

    for (const [title, status, label] of expected) {
      const row = container
        .querySelector(`[aria-label="${title}"]`)
        ?.closest(".issue-list-row");
      expect(row).not.toBeNull();
      const badge = row?.querySelector(
        `.issue-list-row__stage-badge--${status}`,
      );
      expect(badge).not.toBeNull();
      expect(
        badge?.querySelector(`.issue-list-row__stage-dot--${status}`),
      ).not.toBeNull();
      expect(badge).toHaveTextContent(label);
    }
  });

  it("assigns planning and blocked to open, and completed and cancelled to closed", () => {
    const issues = makeStageIssues();
    expect(
      issues.map((issue) => [issue.status, issueListBucket(issue)]),
    ).toEqual([
      ["planning", "open"],
      ["backlog", "open"],
      ["running", "open"],
      ["review", "open"],
      ["blocked", "open"],
      ["completed", "closed"],
      ["cancelled", "closed"],
    ]);
  });

  it("hides cancelled issues from counts and rows when enableCancelledStage is false", () => {
    const issues = makeStageIssues();
    const lanes = [
      {
        status: "planning" as const,
        label: "待规划",
        issues: [issues[0]!],
        total: 1,
      },
      {
        status: "backlog" as const,
        label: "待办",
        issues: [issues[1]!],
        total: 1,
      },
      {
        status: "running" as const,
        label: "进行中",
        issues: [issues[2]!],
        total: 1,
      },
      {
        status: "review" as const,
        label: "待验收",
        issues: [issues[3]!],
        total: 1,
      },
      {
        status: "blocked" as const,
        label: "已阻塞",
        issues: [issues[4]!],
        total: 1,
      },
      {
        status: "completed" as const,
        label: "已完成",
        issues: [issues[5]!],
        total: 1,
      },
      {
        status: "cancelled" as const,
        label: "已取消",
        issues: [issues[6]!],
        total: 1,
      },
    ];

    const sharedProps = {
      pane: "issues" as const,
      projectId: 1,
      sourceMode: "local" as const,
      changeRequestData: {
        filter: "open" as const,
        response: null,
        status: null,
        syncError: null,
        syncing: false,
        selectFilter: vi.fn(),
        reload: vi.fn(async () => {}),
        runSync: vi.fn(async () => "skipped" as const),
        noteManualResult: vi.fn(),
      },
      isLoading: false,
      lanes,
      selectedIssueId: null,
      cardRefs: { current: new Map<number, HTMLButtonElement>() },
      laneLoadState: INITIAL_LANE_LOAD_STATE,
      onOpenIssue: vi.fn(),
      onRunIssue: vi.fn(),
      canRunIssue: () => false,
      toDescriptionExcerpt: (markdown: string) => markdown,
      onLoadMore: vi.fn(),
      issueBoard: {
        view: "list" as const,
        bucket: "closed" as const,
        onViewChange: vi.fn(),
        onBucketChange: vi.fn(),
      },
    };

    const hiddenView = render(
      <I18nProvider initialLocale="zh">
        <IssuesActivityBoard
          {...sharedProps}
          stageSettings={{
            ...DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
            enableCancelledStage: false,
          }}
        />
      </I18nProvider>,
    );

    const hiddenFilters = within(
      screen.getByRole("group", { name: "Issue 开关" }),
    );
    expect(
      hiddenFilters.getByRole("button", { name: /开放中/ }),
    ).toHaveTextContent("5");
    expect(
      hiddenFilters.getByRole("button", { name: /已关闭/ }),
    ).toHaveTextContent("1");
    expect(
      screen.getByRole("button", { name: "Completed Issue" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Cancelled Issue" }),
    ).toBeNull();

    hiddenView.unmount();

    render(
      <I18nProvider initialLocale="zh">
        <IssuesActivityBoard
          {...sharedProps}
          stageSettings={{
            ...DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
            enableCancelledStage: true,
          }}
        />
      </I18nProvider>,
    );

    const visibleFilters = within(
      screen.getByRole("group", { name: "Issue 开关" }),
    );
    expect(
      visibleFilters.getByRole("button", { name: /已关闭/ }),
    ).toHaveTextContent("2");
    expect(
      screen.getByRole("button", { name: "Cancelled Issue" }),
    ).toBeInTheDocument();
  });

  it("omits stageSettings to default to visible cancelled issues and renders open planning/blocked rows", () => {
    const issues = makeStageIssues();
    const lanes = [
      {
        status: "planning" as const,
        label: "待规划",
        issues: [issues[0]!],
        total: 1,
      },
      {
        status: "backlog" as const,
        label: "待办",
        issues: [issues[1]!],
        total: 1,
      },
      {
        status: "running" as const,
        label: "进行中",
        issues: [issues[2]!],
        total: 1,
      },
      {
        status: "review" as const,
        label: "待验收",
        issues: [issues[3]!],
        total: 1,
      },
      {
        status: "blocked" as const,
        label: "已阻塞",
        issues: [issues[4]!],
        total: 1,
      },
      {
        status: "completed" as const,
        label: "已完成",
        issues: [issues[5]!],
        total: 1,
      },
      {
        status: "cancelled" as const,
        label: "已取消",
        issues: [issues[6]!],
        total: 1,
      },
    ];
    const sharedProps = {
      pane: "issues" as const,
      projectId: 1,
      sourceMode: "local" as const,
      changeRequestData: {
        filter: "open" as const,
        response: null,
        status: null,
        syncError: null,
        syncing: false,
        selectFilter: vi.fn(),
        reload: vi.fn(async () => {}),
        runSync: vi.fn(async () => "skipped" as const),
        noteManualResult: vi.fn(),
      },
      isLoading: false,
      lanes,
      selectedIssueId: null,
      cardRefs: { current: new Map<number, HTMLButtonElement>() },
      laneLoadState: INITIAL_LANE_LOAD_STATE,
      onOpenIssue: vi.fn(),
      onRunIssue: vi.fn(),
      canRunIssue: () => false,
      toDescriptionExcerpt: (markdown: string) => markdown,
      onLoadMore: vi.fn(),
    };

    const closedView = render(
      <I18nProvider initialLocale="zh">
        <IssuesActivityBoard
          {...sharedProps}
          issueBoard={{
            view: "list",
            bucket: "closed",
            onViewChange: vi.fn(),
            onBucketChange: vi.fn(),
          }}
        />
      </I18nProvider>,
    );
    expect(
      screen.getByRole("button", { name: "Cancelled Issue" }),
    ).toBeInTheDocument();
    closedView.unmount();

    render(
      <I18nProvider initialLocale="zh">
        <IssuesActivityBoard
          {...sharedProps}
          issueBoard={{
            view: "list",
            bucket: "open",
            onViewChange: vi.fn(),
            onBucketChange: vi.fn(),
          }}
        />
      </I18nProvider>,
    );
    expect(
      screen.getByRole("button", { name: "Planning Issue" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Blocked Issue" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Completed Issue" }),
    ).toBeNull();
  });

  it("filterIssuesByTitle matches title, #number, and #externalNumber case-insensitively", () => {
    const local = makeIssueBoardRecord({
      id: 1,
      number: 42,
      title: "Fix Login Bug",
    });
    const remote = makeIssueBoardRecord({
      id: 2,
      number: 7,
      externalNumber: 128,
      source: "remote",
      provider: "github",
      title: "Improve Cache",
    });

    expect(
      filterIssuesByTitle([local, remote], "login").map((i) => i.id),
    ).toEqual([1]);
    expect(
      filterIssuesByTitle([local, remote], "#42").map((i) => i.id),
    ).toEqual([1]);
    expect(filterIssuesByTitle([local, remote], "42").map((i) => i.id)).toEqual(
      [1],
    );
    expect(
      filterIssuesByTitle([local, remote], "#128").map((i) => i.id),
    ).toEqual([2]);
    expect(
      filterIssuesByTitle([local, remote], "128").map((i) => i.id),
    ).toEqual([2]);
    expect(issueTitleMatches("Plain Title", "plain")).toBe(true);
    expect(
      issueExecutionBadgeLabel(
        makeIssueBoardRecord({
          linkedSessionId: 1,
          linkedSessionStatus: "stopped",
        }),
        (key) => key,
      ),
    ).toBe("issues.executionStopped");
    expect(
      issueExecutionBadgeLabel(
        makeIssueBoardRecord({
          linkedSessionId: 1,
          linkedSessionStatus: "crashed",
        }),
        (key) => key,
      ),
    ).toBe("issues.executionFailed");
    expect(
      issueExecutionBadgeLabel(
        makeIssueBoardRecord({
          linkedSessionId: 1,
          linkedSessionStatus: "closed",
        }),
        (key) => key,
      ),
    ).toBe("issues.executionCompleted");
    expect(
      issueExecutionBadgeLabel(
        makeIssueBoardRecord({
          linkedSessionId: 1,
          linkedSessionAttention: "requested",
        }),
        (key) => key,
      ),
    ).toBe("issues.executionWaitingConfirm");
  });

  it("IssuesKanban handles dataTransfer drop, empty drop, same-lane drop, and dragEnd", () => {
    const onMoveIssueStatus = vi.fn();
    const issue = makeIssueBoardRecord({
      id: 77,
      number: 77,
      status: "backlog",
      title: "Draggable Card",
    });
    render(
      <I18nProvider initialLocale="zh">
        <IssuesKanban
          canRunIssue={() => true}
          cardRefs={{ current: new Map<number, HTMLButtonElement>() }}
          isLoading={false}
          laneLoadState={INITIAL_LANE_LOAD_STATE}
          lanes={[
            { status: "backlog", label: "待办", issues: [issue], total: 1 },
            { status: "review", label: "待验收", issues: [], total: 0 },
          ]}
          selectedIssueId={null}
          toDescriptionExcerpt={() => ""}
          onLoadMore={vi.fn()}
          onMoveIssueStatus={onMoveIssueStatus}
          onOpenIssue={vi.fn()}
          onRunIssue={vi.fn()}
        />
      </I18nProvider>,
    );

    const cardShell = screen
      .getByRole("button", { name: "Draggable Card" })
      .closest(".issue-card__shell")!;
    const backlogLane = screen.getByRole("region", { name: "待办" });
    const reviewLane = screen.getByRole("region", { name: "待验收" });

    const dataTransfer = {
      effectAllowed: "",
      dropEffect: "",
      setData: vi.fn(),
      getData: () => "77",
    };
    fireEvent.dragStart(cardShell, { dataTransfer });
    fireEvent.dragOver(reviewLane, { dataTransfer });
    fireEvent.dragEnd(cardShell);
    fireEvent.drop(reviewLane, {
      dataTransfer: { getData: () => "" },
    });
    expect(onMoveIssueStatus).not.toHaveBeenCalled();

    fireEvent.drop(backlogLane, {
      dataTransfer: { getData: () => "77" },
    });
    expect(onMoveIssueStatus).not.toHaveBeenCalled();

    fireEvent.drop(reviewLane, {
      dataTransfer: { getData: () => "77" },
    });
    expect(onMoveIssueStatus).toHaveBeenCalledWith(issue, "review");
  });

  it("IssueBoardList renders project slot, PR/session badges, and backlog-only launch button stopping propagation", async () => {
    const user = userEvent.setup();
    const onOpenIssue = vi.fn();
    const onRunIssue = vi.fn();
    const backlogIssue = makeIssueBoardRecord({
      id: 10,
      number: 10,
      status: "backlog",
      title: "Backlog Launchable",
      source: "remote",
      provider: "github",
      externalNumber: 88,
      pullRequestUrl: "https://github.com/acme/redwhisk/pull/55",
    });
    const runningIssue = makeIssueBoardRecord({
      id: 11,
      number: 11,
      status: "running",
      title: "Running Task",
      linkedSessionId: 90,
      linkedSessionStatus: "running",
    });
    const backlogWithSession = makeIssueBoardRecord({
      id: 12,
      number: 12,
      status: "backlog",
      title: "Backlog Linked",
      linkedSessionId: 91,
      linkedSessionStatus: null,
    });

    const { container, rerender } = render(
      <I18nProvider initialLocale="zh">
        <IssueBoardList
          bucket="open"
          isLoading={false}
          issues={[backlogIssue, runningIssue, backlogWithSession]}
          selectedIssueId={null}
          toDescriptionExcerpt={(markdown) => markdown}
          onOpenIssue={onOpenIssue}
        />
      </I18nProvider>,
    );

    expect(container.querySelector(".issue-list-row__run")).toBeNull();
    expect(container.querySelector(".test-project-chip")).toBeNull();

    rerender(
      <I18nProvider initialLocale="zh">
        <IssueBoardList
          bucket="open"
          isLoading={false}
          issues={[backlogIssue, runningIssue, backlogWithSession]}
          selectedIssueId={null}
          toDescriptionExcerpt={(markdown) => markdown}
          onOpenIssue={onOpenIssue}
          onRunIssue={onRunIssue}
          renderRowProject={(issue) => (
            <span className="test-project-chip">Proj-{issue.projectId}</span>
          )}
        />
      </I18nProvider>,
    );

    const backlogLinkedRow = screen
      .getByRole("button", { name: "Backlog Linked" })
      .closest(".issue-list-row")!;
    expect(backlogLinkedRow.querySelector(".issue-list-row__run")).toBeNull();

    const backlogRow = screen
      .getByRole("button", { name: "Backlog Launchable" })
      .closest(".issue-list-row")!;
    const runningRow = screen
      .getByRole("button", { name: "Running Task" })
      .closest(".issue-list-row")!;

    expect(backlogRow).toHaveTextContent("Proj-1");
    expect(backlogRow).toHaveTextContent("PR #55");
    expect(runningRow).toHaveTextContent("执行中");
    expect(runningRow.querySelector(".issue-list-row__run")).toBeNull();

    const launchBtn = backlogRow.querySelector(".issue-list-row__run")!;
    expect(launchBtn).not.toBeNull();
    expect(launchBtn).toHaveTextContent("启动");
    await user.click(launchBtn);
    expect(onRunIssue).toHaveBeenCalledTimes(1);
    expect(onOpenIssue).not.toHaveBeenCalled();
  });

  it("omits redundant subbar in board mode and shows bucket bar + detail hint in list mode", () => {
    const issues = makeStageIssues();
    const lanes = [
      {
        status: "backlog" as const,
        label: "待办",
        issues: [issues[1]!],
        total: 1,
      },
      {
        status: "completed" as const,
        label: "已完成",
        issues: [issues[5]!],
        total: 1,
      },
    ];
    const sharedProps = {
      pane: "issues" as const,
      projectId: 1,
      sourceMode: "local" as const,
      changeRequestData: {
        filter: "open" as const,
        response: null,
        status: null,
        syncError: null,
        syncing: false,
        selectFilter: vi.fn(),
        reload: vi.fn(async () => {}),
        runSync: vi.fn(async () => "skipped" as const),
        noteManualResult: vi.fn(),
      },
      isLoading: false,
      lanes,
      selectedIssueId: null,
      cardRefs: { current: new Map<number, HTMLButtonElement>() },
      laneLoadState: INITIAL_LANE_LOAD_STATE,
      onOpenIssue: vi.fn(),
      onRunIssue: vi.fn(),
      canRunIssue: () => true,
      toDescriptionExcerpt: (markdown: string) => markdown,
      onLoadMore: vi.fn(),
    };

    const { container, rerender } = render(
      <I18nProvider initialLocale="zh">
        <IssuesActivityBoard
          {...sharedProps}
          issueBoard={{
            view: "board",
            bucket: "open",
            onViewChange: vi.fn(),
            onBucketChange: vi.fn(),
          }}
        />
      </I18nProvider>,
    );

    expect(container.querySelector(".issue-board-mode")).toBeNull();

    rerender(
      <I18nProvider initialLocale="zh">
        <IssuesActivityBoard
          {...sharedProps}
          issueBoard={{
            view: "list",
            bucket: "open",
            onViewChange: vi.fn(),
            onBucketChange: vi.fn(),
          }}
        />
      </I18nProvider>,
    );

    const modeBar = container.querySelector(".issue-board-mode");
    expect(modeBar).not.toBeNull();
    expect(modeBar).toHaveTextContent("点击任意一行进入 Issue 详情");
    expect(modeBar?.querySelector(".issue-board-mode__search")).toBeNull();
    expect(modeBar?.querySelector(".issue-board-mode__view")).toBeNull();
    expect(modeBar?.querySelector(".issue-board-mode__create")).toBeNull();
  });

  it("IssueBoardHeader aligns sync -> search -> view toggle -> create -> PR icon from left to right and hides tools when omitted", () => {
    const { container, rerender } = render(
      <I18nProvider initialLocale="zh">
        <IssueBoardHeader
          actions={<span data-testid="sync-slot">sync</span>}
          issueCount={5}
          pane="issues"
          onPaneChange={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(container.querySelector(".issue-board-mode__search")).toBeNull();
    expect(container.querySelector(".issue-board-mode__view")).toBeNull();

    rerender(
      <I18nProvider initialLocale="zh">
        <IssueBoardHeader
          actions={<span data-testid="sync-slot">sync</span>}
          boardView="board"
          createAction={<button type="button">新建 Issue</button>}
          dragRegion
          issueCount={5}
          pane="issues"
          pullRequestCount={2}
          searchQuery=""
          sourceMode="mixed"
          onBoardViewChange={vi.fn()}
          onPaneChange={vi.fn()}
          onSearchQueryChange={vi.fn()}
        />
      </I18nProvider>,
    );

    const actions = container.querySelector(".issue-surface-header__actions")!;
    expect(actions).toHaveAttribute("data-tauri-drag-region", "false");
    const children = Array.from(actions.children);
    expect(children[0]).toHaveAttribute("data-testid", "sync-slot");
    expect(children[1]?.querySelector("input") ?? children[1]).toHaveAttribute(
      "placeholder",
      "搜索标题或编号…",
    );
    expect(
      within(children[2] as HTMLElement).getByRole("button", {
        name: "看板模式",
      }),
    ).toBeInTheDocument();
    expect(
      within(children[2] as HTMLElement).getByRole("button", {
        name: "列表模式",
      }),
    ).toBeInTheDocument();
    expect(children[3]).toHaveTextContent("新建 Issue");
    expect(children[4]).toHaveClass("issue-board-pr-btn");
  });

  it("IssueBoardHeader defaults boardView to board and controlled searchQuery to empty string when omitted", async () => {
    const user = userEvent.setup();
    const onBoardViewChange = vi.fn();
    const onSearchQueryChange = vi.fn();

    render(
      <I18nProvider initialLocale="zh">
        <IssueBoardHeader
          issueCount={3}
          pane="issues"
          onBoardViewChange={onBoardViewChange}
          onPaneChange={vi.fn()}
          onSearchQueryChange={onSearchQueryChange}
        />
      </I18nProvider>,
    );

    expect(screen.getByRole("button", { name: "看板模式" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "列表模式" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );

    const searchInput = screen.getByRole("textbox", {
      name: "搜索标题或编号…",
    });
    expect(searchInput).toHaveValue("");
    await user.type(searchInput, "bug");
    expect(onSearchQueryChange).toHaveBeenCalled();
    expect(searchInput).toHaveValue("");
  });

  it("IssuesKanban disables dragging when onMoveIssueStatus is omitted and enables it when provided", () => {
    const issue = makeIssueBoardRecord({
      id: 78,
      number: 78,
      status: "backlog",
      title: "Optional Drag Card",
    });
    const sharedKanbanProps = {
      canRunIssue: () => false,
      cardRefs: { current: new Map<number, HTMLButtonElement>() },
      isLoading: false,
      laneLoadState: INITIAL_LANE_LOAD_STATE,
      lanes: [
        {
          status: "backlog" as const,
          label: "待办",
          issues: [issue],
          total: 1,
        },
      ],
      selectedIssueId: null,
      toDescriptionExcerpt: () => "",
      onLoadMore: vi.fn(),
      onOpenIssue: vi.fn(),
      onRunIssue: vi.fn(),
    };

    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <IssuesKanban {...sharedKanbanProps} />
      </I18nProvider>,
    );

    const cardShellWithoutMove = screen
      .getByRole("button", { name: "Optional Drag Card" })
      .closest(".issue-card__shell");
    expect(cardShellWithoutMove).toHaveAttribute("draggable", "false");

    rerender(
      <I18nProvider initialLocale="zh">
        <IssuesKanban {...sharedKanbanProps} onMoveIssueStatus={vi.fn()} />
      </I18nProvider>,
    );

    const cardShellWithMove = screen
      .getByRole("button", { name: "Optional Drag Card" })
      .closest(".issue-card__shell");
    expect(cardShellWithMove).toHaveAttribute("draggable", "true");
  });

  it("IssuesKanban omits empty issue-card__foot when backlog card is not runnable and has no session or PR", () => {
    const plainBacklog = makeIssueBoardRecord({
      id: 79,
      number: 79,
      status: "backlog",
      title: "Plain Backlog Card",
      linkedSessionId: null,
      pullRequestUrl: null,
    });
    const sessionBacklog = makeIssueBoardRecord({
      id: 80,
      number: 80,
      status: "backlog",
      title: "Session Backlog Card",
      linkedSessionId: 12,
      linkedSessionStatus: "running",
      pullRequestUrl: null,
    });

    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <IssuesKanban
          canRunIssue={() => false}
          cardRefs={{ current: new Map<number, HTMLButtonElement>() }}
          isLoading={false}
          laneLoadState={INITIAL_LANE_LOAD_STATE}
          lanes={[
            {
              status: "backlog",
              label: "待办",
              issues: [plainBacklog, sessionBacklog],
              total: 2,
            },
          ]}
          selectedIssueId={null}
          toDescriptionExcerpt={() => ""}
          onLoadMore={vi.fn()}
          onOpenIssue={vi.fn()}
          onRunIssue={vi.fn()}
        />
      </I18nProvider>,
    );

    const plainShell = screen
      .getByRole("button", { name: "Plain Backlog Card" })
      .closest(".issue-card__shell")!;
    expect(plainShell.querySelector(".issue-card__foot")).toBeNull();

    const sessionShell = screen
      .getByRole("button", { name: "Session Backlog Card" })
      .closest(".issue-card__shell")!;
    expect(sessionShell.querySelector(".issue-card__foot")).not.toBeNull();

    rerender(
      <I18nProvider initialLocale="zh">
        <IssuesKanban
          canRunIssue={() => true}
          cardRefs={{ current: new Map<number, HTMLButtonElement>() }}
          isLoading={false}
          laneLoadState={INITIAL_LANE_LOAD_STATE}
          lanes={[
            {
              status: "backlog",
              label: "待办",
              issues: [plainBacklog],
              total: 1,
            },
          ]}
          selectedIssueId={null}
          toDescriptionExcerpt={() => ""}
          onLoadMore={vi.fn()}
          onOpenIssue={vi.fn()}
          onRunIssue={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      screen
        .getByRole("button", { name: "Plain Backlog Card" })
        .closest(".issue-card__shell")!
        .querySelector(".issue-card__foot"),
    ).not.toBeNull();
  });
});
