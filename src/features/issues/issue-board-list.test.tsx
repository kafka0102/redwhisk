import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import { DEFAULT_ISSUE_BOARD_STAGE_SETTINGS } from "../../shared/issues/issue-stages";
import { makeIssueBoardRecord } from "../../test/issue-fixture";
import { IssueBoardList } from "./issue-board-list";
import { issueListBucket } from "./issue-board-list-model";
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
      createButtonRef: { current: null },
      onCreateIssue: vi.fn(),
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
      hiddenFilters.getByRole("button", { name: /Open/i }),
    ).toHaveTextContent("5");
    expect(
      hiddenFilters.getByRole("button", { name: /Closed/i }),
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
      visibleFilters.getByRole("button", { name: /Closed/i }),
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
      createButtonRef: { current: null },
      onCreateIssue: vi.fn(),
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
});
