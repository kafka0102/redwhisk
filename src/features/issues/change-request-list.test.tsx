import { fireEvent, render, screen } from "@testing-library/react";
import type { JSX } from "react";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import type { Locale } from "../../shared/i18n/i18n-constants";
import { isTauriDragRegionTarget } from "../../test/tauri-drag-region";
import { IssueBoardHeader } from "./issue-board-header";
import { ChangeRequestList } from "./change-request-list";
import type { ChangeRequestListResponse } from "./change-request-commands";

import "../../shared/styles/issues-board.css";

const NOW = Date.parse("2026-11-07T15:00:00Z");

function renderList(
  locale: Locale,
  ui: JSX.Element,
): ReturnType<typeof render> {
  return render(<I18nProvider initialLocale={locale}>{ui}</I18nProvider>);
}

function response(): ChangeRequestListResponse {
  return {
    tabCount: 8,
    counts: {
      open: 6,
      closed: 2,
    },
    pullRequestRefs: [],
    lastSyncedAt: null,
    syncError: null,
    rows: [
      row({
        id: 132,
        number: 132,
        title: "Remote issue sync",
        checksOk: 3,
        checksFailed: 1,
        checksPending: 0,
        reviewDecision: "review_required",
        remoteUpdatedAt: Date.parse("2026-11-07T14:58:00Z"),
        linkedIssues: [
          { issueId: 12, label: "#12 · 本地标题", linkKind: "branch" },
          {
            issueId: 128,
            label: "#128 · 这是一个长到放不进关联列的标题",
            linkKind: "closing",
          },
        ],
      }),
      row({
        id: 127,
        number: 127,
        title: "Draft checks",
        state: "draft",
        checksOk: 2,
        checksFailed: 0,
        checksPending: 1,
        reviewDecision: "pending",
        remoteUpdatedAt: Date.parse("2026-11-07T12:00:00Z"),
        linkedIssues: [
          { issueId: 7, label: "#7 · 完成流程", linkKind: "closing" },
        ],
      }),
      row({
        id: 130,
        number: 130,
        title: "Empty checks",
        state: "draft",
        checksOk: 0,
        checksFailed: 0,
        checksPending: 0,
        reviewDecision: "review_required",
        remoteUpdatedAt: Date.parse("2026-11-07T14:40:00Z"),
      }),
      row({
        id: 128,
        number: 128,
        title: "Unknown checks",
        checksOk: null,
        checksFailed: null,
        checksPending: null,
        reviewDecision: "none",
        remoteUpdatedAt: Date.parse("2026-11-07T13:00:00Z"),
        linkedIssues: [
          { issueId: 12, label: "#12 · 本地标题", linkKind: "branch" },
        ],
      }),
      row({
        id: 140,
        number: 140,
        title: "Changes",
        checksOk: 1,
        checksFailed: 1,
        checksPending: 0,
        reviewDecision: "changes_requested",
        remoteUpdatedAt: Date.parse("2026-11-07T01:00:00Z"),
      }),
      row({
        id: 125,
        number: 125,
        title: "Merged row",
        state: "merged",
        checksOk: 4,
        checksFailed: 0,
        checksPending: 0,
        reviewDecision: "approved",
        remoteUpdatedAt: Date.parse("2026-11-06T15:00:00Z"),
      }),
    ],
  };
}

function row(
  patch: Partial<ChangeRequestListResponse["rows"][number]> & {
    id: number;
    number: number;
    title: string;
  },
): ChangeRequestListResponse["rows"][number] {
  return {
    projectId: 1,
    url: `https://github.com/acme/redwhisk/pull/${patch.number}`,
    provider: "github",
    state: "open",
    authorLogin: "yujianjia",
    sourceBranch: "feat/remote-issue",
    targetBranch: "main",
    checksOk: 0,
    checksFailed: 0,
    checksPending: 0,
    reviewDecision: "none",
    remoteUpdatedAt: NOW,
    linkedIssues: [],
    ...patch,
  };
}

function emptyResponse(): ChangeRequestListResponse {
  return {
    tabCount: 0,
    counts: {
      open: 0,
      closed: 0,
    },
    pullRequestRefs: [],
    lastSyncedAt: null,
    syncError: null,
    rows: [],
  };
}

function expectEmptyChangeRequests(copy: string): void {
  expect(screen.getByRole("button", { name: "Open" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Closed" })).toBeInTheDocument();
  expect(document.querySelector(".change-request-head")).toBeNull();
  expect(screen.queryByText("标题")).toBeNull();
  expect(screen.queryByText("检查 / 评审")).toBeNull();
  expect(screen.queryByText("关联 Issue")).toBeNull();
  expect(screen.queryByText("Title")).toBeNull();
  expect(screen.queryByText("Checks / review")).toBeNull();
  expect(screen.queryByText("Linked issues")).toBeNull();
  const empty = document.querySelector(".issue-pull-requests-empty");
  expect(empty).not.toBeNull();
  const icon = empty?.querySelector("svg");
  const copyNode = empty?.querySelector("p");
  expect(icon).not.toBeNull();
  expect(icon?.getAttribute("fill")).toBe("none");
  expect(icon?.getAttribute("stroke")).toBe("currentColor");
  expect(copyNode).toHaveTextContent(copy);
  expect(
    icon!.compareDocumentPosition(copyNode!) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).not.toBe(0);
  expect(window.getComputedStyle(empty!).placeItems).toBe("center");
}

describe("change request list", () => {
  it("renders issue-style rows with deferred checks and visible borders", () => {
    const onOpenDetail = vi.fn();
    const view = renderList(
      "zh",
      <ChangeRequestList
        filter="open"
        now={NOW}
        response={response()}
        sourceMode="remote"
        onOpenDetail={onOpenDetail}
      />,
    );

    expect(document.querySelector(".change-request-head")).toBeNull();
    expect(screen.queryByText("标题")).toBeNull();
    expect(screen.queryByText("检查 / 评审")).toBeNull();
    expect(screen.queryByText("关联 Issue")).toBeNull();

    const rows = [
      ...document.querySelectorAll<HTMLElement>(".change-request-row"),
    ];
    expect(rows).toHaveLength(6);
    expect(rows[0]).toHaveTextContent("#132");
    expect(rows[0]).toHaveTextContent("Remote issue sync");
    expect(rows[0]).toHaveTextContent("#12");
    expect(rows[0]).toHaveTextContent("#128");
    expect(rows[0]).toHaveTextContent("feat/remote-issue → main");
    expect(rows[0]).toHaveTextContent("3/4 通过");
    expect(rows[0]).toHaveTextContent("OPEN");
    expect(rows[0]).toHaveTextContent("2 分钟前");
    expect(rows[0]).toHaveTextContent("yujianjia");
    expect(rows[0]).not.toHaveTextContent("#12 · 本地标题");
    expect(rows[1]).toHaveTextContent("DRAFT");
    expect(rows[5]).toHaveTextContent("MERGED");
    expect(rows[2]).toHaveTextContent("0/0 通过");
    expect(rows[3]).not.toHaveTextContent("未知");
    expect(
      rows[3].querySelector(".change-request-check"),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Remote issue sync" }));
    expect(onOpenDetail).toHaveBeenCalledWith(
      expect.objectContaining({ number: 132 }),
    );
    onOpenDetail.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Draft checks" }));
    expect(onOpenDetail).toHaveBeenCalledWith(
      expect.objectContaining({ number: 127 }),
    );

    const checksReturned = response();
    checksReturned.rows[3] = {
      ...checksReturned.rows[3],
      checksOk: 2,
      checksFailed: 0,
      checksPending: 0,
    };
    view.rerender(
      <I18nProvider initialLocale="zh">
        <ChangeRequestList
          filter="open"
          now={NOW}
          response={checksReturned}
          sourceMode="remote"
          onOpenDetail={onOpenDetail}
        />
      </I18nProvider>,
    );
    const returnedRow = screen
      .getByRole("heading", { name: "Unknown checks" })
      .closest(".change-request-row");
    expect(returnedRow).toHaveTextContent("2/2 通过");
  });

  it("renders available check data when some counters are still null", () => {
    renderList(
      "zh",
      <ChangeRequestList
        filter="open"
        now={NOW}
        response={{
          ...emptyResponse(),
          rows: [
            row({
              id: 201,
              number: 201,
              title: "Partial running checks",
              checksOk: 2,
              checksFailed: null,
              checksPending: 1,
            }),
            row({
              id: 202,
              number: 202,
              title: "Partial failed checks",
              checksOk: null,
              checksFailed: 1,
              checksPending: null,
            }),
          ],
        }}
        sourceMode="remote"
      />,
    );

    expect(screen.getByText("2 通过 · 1 运行中")).toHaveClass(
      "change-request-check--warning",
    );
    expect(screen.getByText("0/1 通过")).toHaveClass(
      "change-request-check--danger",
    );
  });

  it("shows check summaries in metadata without opening remote links", () => {
    const onOpenUrl = vi.fn();
    const onOpenDetail = vi.fn();
    renderList(
      "zh",
      <ChangeRequestList
        filter="open"
        now={NOW}
        response={response()}
        sourceMode="remote"
        syncSlot={<span>slot</span>}
        onOpenUrl={onOpenUrl}
        onOpenDetail={onOpenDetail}
      />,
    );

    const openFilter = screen.getByRole("button", { name: "Open" });
    const closedFilter = screen.getByRole("button", { name: "Closed" });
    expect(openFilter).toHaveAttribute("aria-pressed", "true");
    expect(closedFilter).toHaveAttribute("aria-pressed", "false");
    expect(
      openFilter.querySelector(".issue-board-tab__count"),
    ).toHaveTextContent("6");
    expect(
      closedFilter.querySelector(".issue-board-tab__count"),
    ).toHaveTextContent("2");
    expect(openFilter.querySelector(".issue-board-tab__count")).toHaveClass(
      "issue-board-tab__count",
    );
    expect(screen.getByText("3/4 通过")).toHaveClass(
      "change-request-check--danger",
    );
    expect(screen.getByText("2 通过 · 1 运行中")).toHaveClass(
      "change-request-check--warning",
    );
    expect(screen.getByText("0/0 通过")).toHaveClass(
      "change-request-check--success",
    );
    expect(screen.queryByText("未知")).toBeNull();
    expect(screen.getByText(/2 分钟前/)).toBeInTheDocument();
    expect(screen.getByText(/14 小时前/)).toBeInTheDocument();
    expect(screen.getByText(/1 天前/)).toBeInTheDocument();
    expect(screen.queryByText("#12 · 本地标题")).toBeNull();
    expect(screen.queryByText("#7 · 完成流程")).toBeNull();
    expect(document.querySelector(".change-request-link")).toBeNull();
    expect(screen.queryByRole("link", { name: "打开" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Open" })).toBeNull();
    expect(document.querySelector("a[href*='github.com']")).toBeNull();
    const row = document.querySelector(".change-request-row");
    const title = document.querySelector(".change-request-title");
    const meta = document.querySelector(".change-request-meta");
    expect(row).not.toBeNull();
    expect(title).not.toBeNull();
    expect(row).toHaveTextContent("#132");
    expect(row).toHaveTextContent("feat/remote-issue → main");
    expect(row).toHaveTextContent("3/4 通过");
    expect(row).toHaveTextContent("OPEN");
    expect(meta).toHaveTextContent("yujianjia");
    fireEvent.click(screen.getByRole("button", { name: "Remote issue sync" }));
    expect(onOpenDetail).toHaveBeenCalledWith(
      expect.objectContaining({ number: 132, provider: "github" }),
    );
    expect(onOpenUrl).not.toHaveBeenCalled();
    expect(screen.getByText("slot")).toBeInTheDocument();
    expect(screen.queryByText("已同步")).toBeNull();
  });

  it("uses english relative time", () => {
    renderList(
      "en",
      <ChangeRequestList now={NOW} response={response()} sourceMode="mixed" />,
    );
    expect(screen.getByText(/2 minutes ago/)).toBeInTheDocument();
    expect(screen.getByText(/14 hours ago/)).toBeInTheDocument();
    expect(screen.getByText(/1 day ago/)).toBeInTheDocument();
  });

  it("uses months and years for older pull requests", () => {
    renderList(
      "en",
      <ChangeRequestList
        now={NOW}
        response={{
          ...emptyResponse(),
          rows: [
            row({
              id: 90,
              number: 90,
              title: "Three months old",
              remoteUpdatedAt: NOW - 90 * 86_400_000,
            }),
            row({
              id: 400,
              number: 400,
              title: "One year old",
              remoteUpdatedAt: NOW - 400 * 86_400_000,
            }),
          ],
        }}
        sourceMode="remote"
      />,
    );

    expect(screen.getByText(/3 months ago/)).toBeInTheDocument();
    expect(screen.getByText(/1 year ago/)).toBeInTheDocument();
  });

  it("keeps filters when the current filter is empty", () => {
    renderList(
      "zh",
      <ChangeRequestList
        filter="open"
        now={NOW}
        response={{ ...response(), rows: [] }}
        sourceMode="remote"
      />,
    );
    expectEmptyChangeRequests("没有打开的 Pull request");
    expect(screen.queryByText("Pull requests 还没有连接")).toBeNull();
  });

  it("shows one pull request without tabular columns", () => {
    renderList(
      "zh",
      <ChangeRequestList
        filter="open"
        now={NOW}
        provider="github"
        response={{
          ...emptyResponse(),
          counts: { open: 1, closed: 0 },
          rows: [
            row({
              id: 7,
              number: 7,
              title: "完成流程",
              linkedIssues: [
                { issueId: 7, label: "#7 · 完成流程", linkKind: "closing" },
              ],
            }),
          ],
        }}
        sourceMode="remote"
      />,
    );
    expect(document.querySelector(".change-request-head")).toBeNull();
    expect(screen.queryByText("标题")).toBeNull();
    expect(screen.queryByText("检查 / 评审")).toBeNull();
    expect(screen.queryByText("关联 Issue")).toBeNull();
    expect(document.querySelector(".change-request-row")).not.toBeNull();
    expect(
      screen.getByRole("heading", { name: "完成流程" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("#7 · 完成流程")).toBeNull();
    expect(screen.queryByText("没有打开的 Pull request")).toBeNull();
  });

  it("shows the connection empty state only for local mode", () => {
    const onOpenProjectSettings = vi.fn();
    const { rerender } = renderList(
      "zh",
      <ChangeRequestList
        now={NOW}
        response={response()}
        sourceMode={null}
        onOpenProjectSettings={onOpenProjectSettings}
      />,
    );
    expect(screen.queryByRole("button", { name: "Open" })).toBeNull();
    expect(screen.queryByText("0")).toBeNull();
    expect(screen.queryByText("去设置连接")).toBeNull();

    rerender(
      <I18nProvider initialLocale="zh">
        <ChangeRequestList
          now={NOW}
          response={response()}
          sourceMode="local"
          onOpenProjectSettings={onOpenProjectSettings}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("button", { name: "Open" })).toBeNull();
    expect(screen.queryByText("Remote issue sync")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "去设置连接" }));
    expect(onOpenProjectSettings).toHaveBeenCalledOnce();
    expect(screen.queryByText("Pull requests 还没有连接")).toBeNull();
    expect(screen.queryByRole("heading")).toBeNull();
    const empty = screen
      .getByRole("button", { name: "去设置连接" })
      .closest("section");
    expect(empty?.querySelector("h3")).toBeNull();
    expect(empty?.querySelectorAll("button")).toHaveLength(1);
    expect(window.getComputedStyle(empty!).gridArea).toBe("kanban");
    expect(window.getComputedStyle(empty!).placeItems).toBe("center");
  });

  it("uses english connection button copy without a disconnected title", () => {
    renderList(
      "en",
      <ChangeRequestList
        now={NOW}
        response={response()}
        sourceMode="local"
        onOpenProjectSettings={vi.fn()}
      />,
    );
    expect(screen.queryByText("Pull requests are not connected")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Set up connection" }),
    ).toBeInTheDocument();
  });

  it("IssueBoardHeader 不再渲染双 Tab，最右侧 PR 图标按钮在 pullRequestCount > 0 时显示数字，为 0 或 null 时隐藏", () => {
    const onPaneChange = vi.fn();
    const { rerender } = renderList(
      "en",
      <IssueBoardHeader
        issueCount={4}
        pane="issues"
        sourceMode={null}
        onPaneChange={onPaneChange}
      />,
    );
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.getByRole("heading", { name: "Issues" })).toBeInTheDocument();
    expect(screen.getByText("4")).toBeInTheDocument();
    const prBtnNull = screen.getByRole("button", { name: /Pull requests/i });
    expect(prBtnNull.querySelector(".issue-board-pr-btn__count")).toBeNull();
    expect(prBtnNull).not.toHaveTextContent("0");

    rerender(
      <I18nProvider initialLocale="en">
        <IssueBoardHeader
          issueCount={4}
          pane="issues"
          pullRequestCount={0}
          sourceMode="local"
          onPaneChange={onPaneChange}
        />
      </I18nProvider>,
    );
    const prBtnZero = screen.getByRole("button", { name: /Pull requests/i });
    expect(prBtnZero.querySelector(".issue-board-pr-btn__count")).toBeNull();
    expect(prBtnZero).not.toHaveTextContent("0");

    rerender(
      <I18nProvider initialLocale="en">
        <IssueBoardHeader
          issueCount={4}
          pane="issues"
          pullRequestCount={8}
          sourceMode="remote"
          onPaneChange={onPaneChange}
        />
      </I18nProvider>,
    );
    const prBtnWithCount = screen.getByRole("button", {
      name: /Pull requests/i,
    });
    expect(
      prBtnWithCount.querySelector(".issue-board-pr-btn__count"),
    ).toHaveTextContent("8");
    fireEvent.click(prBtnWithCount);
    expect(onPaneChange).toHaveBeenCalledWith("pullRequests");
  });

  it("PR 列表顶栏左侧展示纯「返回」、Pull Requests / Merge Requests 标题与数量，点击返回触发 issues", () => {
    const onPaneChange = vi.fn();
    const { rerender } = renderList(
      "zh",
      <IssueBoardHeader
        issueCount={4}
        pane="pullRequests"
        provider="gitlab"
        pullRequestCount={3}
        sourceMode="remote"
        onPaneChange={onPaneChange}
      />,
    );
    expect(screen.queryByRole("tab")).toBeNull();
    const backBtn = screen.getByRole("button", { name: "返回" });
    expect(backBtn).toHaveTextContent("返回");
    expect(backBtn.querySelector("svg")).not.toBeNull();
    expect(
      screen.getByRole("heading", { name: "Merge Requests" }),
    ).toBeInTheDocument();
    expect(screen.getByText("3")).toBeInTheDocument();
    fireEvent.click(backBtn);
    expect(onPaneChange).toHaveBeenCalledWith("issues");

    rerender(
      <I18nProvider initialLocale="zh">
        <IssueBoardHeader
          issueCount={4}
          pane="pullRequests"
          provider="github"
          pullRequestCount={5}
          sourceMode="remote"
          onPaneChange={onPaneChange}
        />
      </I18nProvider>,
    );
    expect(
      screen.getByRole("heading", { name: "Pull Requests" }),
    ).toBeInTheDocument();
    expect(screen.getByText("5")).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="zh">
        <>
          <IssueBoardHeader
            issueCount={4}
            pane="pullRequests"
            provider={null}
            sourceMode={null}
            onPaneChange={onPaneChange}
          />
          <ChangeRequestList
            now={NOW}
            provider={null}
            response={response()}
            sourceMode={null}
            onOpenProjectSettings={vi.fn()}
          />
        </>
      </I18nProvider>,
    );
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.queryByRole("button", { name: "去设置连接" })).toBeNull();
    expect(screen.queryByText("Pull requests 还没有连接")).toBeNull();
  });

  it("IssueBoardHeader pullRequestListCount 在 remote 时覆盖 pullRequestCount、local 时隐藏、省略时回退", () => {
    const onPaneChange = vi.fn();
    const { container, rerender } = renderList(
      "zh",
      <IssueBoardHeader
        issueCount={4}
        pane="pullRequests"
        provider="github"
        pullRequestCount={2}
        pullRequestListCount={8}
        sourceMode="remote"
        onPaneChange={onPaneChange}
      />,
    );
    expect(
      container.querySelector(".issue-board-tab__count"),
    ).toHaveTextContent("8");
    expect(screen.queryByText("2")).toBeNull();

    rerender(
      <I18nProvider initialLocale="zh">
        <IssueBoardHeader
          issueCount={4}
          pane="pullRequests"
          provider="github"
          pullRequestCount={2}
          pullRequestListCount={8}
          sourceMode="local"
          onPaneChange={onPaneChange}
        />
      </I18nProvider>,
    );
    expect(container.querySelector(".issue-board-tab__count")).toBeNull();
    expect(screen.queryByText("8")).toBeNull();
    expect(screen.queryByText("2")).toBeNull();

    rerender(
      <I18nProvider initialLocale="zh">
        <IssueBoardHeader
          issueCount={4}
          pane="pullRequests"
          provider="github"
          pullRequestCount={2}
          sourceMode="remote"
          onPaneChange={onPaneChange}
        />
      </I18nProvider>,
    );
    expect(
      container.querySelector(".issue-board-tab__count"),
    ).toHaveTextContent("2");
    expect(screen.queryByText("8")).toBeNull();
  });

  it("shows GitLab empty copy and region names in Chinese", () => {
    const { rerender } = renderList(
      "zh",
      <ChangeRequestList
        filter="open"
        now={NOW}
        provider="gitlab"
        response={emptyResponse()}
        sourceMode="remote"
      />,
    );
    expect(
      screen.getByRole("region", { name: "Merge requests" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Merge request 筛选")).toBeInTheDocument();
    expectEmptyChangeRequests("没有打开的 Merge request");

    rerender(
      <I18nProvider initialLocale="zh">
        <ChangeRequestList
          filter="closed"
          now={NOW}
          provider="gitlab"
          response={emptyResponse()}
          sourceMode="remote"
        />
      </I18nProvider>,
    );
    expectEmptyChangeRequests("没有关闭的 Merge request");

    rerender(
      <I18nProvider initialLocale="zh">
        <ChangeRequestList
          filter="open"
          now={NOW}
          provider="github"
          response={emptyResponse()}
          sourceMode="remote"
        />
      </I18nProvider>,
    );
    expect(
      screen.getByRole("region", { name: "Pull requests" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Pull request 筛选")).toBeInTheDocument();
    expectEmptyChangeRequests("没有打开的 Pull request");

    rerender(
      <I18nProvider initialLocale="zh">
        <ChangeRequestList
          filter="closed"
          now={NOW}
          provider="github"
          response={emptyResponse()}
          sourceMode="remote"
        />
      </I18nProvider>,
    );
    expectEmptyChangeRequests("没有关闭的 Pull request");
  });

  it("shows open and closed empty copy in English", () => {
    const { rerender } = renderList(
      "en",
      <ChangeRequestList
        filter="open"
        now={NOW}
        provider="gitlab"
        response={emptyResponse()}
        sourceMode="remote"
      />,
    );
    expect(screen.getByLabelText("Merge request filters")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expectEmptyChangeRequests("No open merge requests");

    rerender(
      <I18nProvider initialLocale="en">
        <ChangeRequestList
          filter="closed"
          now={NOW}
          provider="gitlab"
          response={emptyResponse()}
          sourceMode="remote"
        />
      </I18nProvider>,
    );
    expectEmptyChangeRequests("No closed merge requests");

    rerender(
      <I18nProvider initialLocale="en">
        <ChangeRequestList
          filter="open"
          now={NOW}
          provider="github"
          response={emptyResponse()}
          sourceMode="remote"
        />
      </I18nProvider>,
    );
    expect(screen.getByLabelText("Pull request filters")).toBeInTheDocument();
    expectEmptyChangeRequests("No open pull requests");

    rerender(
      <I18nProvider initialLocale="en">
        <ChangeRequestList
          filter="closed"
          now={NOW}
          provider="github"
          response={emptyResponse()}
          sourceMode="remote"
        />
      </I18nProvider>,
    );
    expectEmptyChangeRequests("No closed pull requests");
  });

  it("IssueBoardHeader 在 dragRegion 省略或 false 时不标拖拽属性，为 true 时标为 deep 且页签与操作区阻断拖拽", () => {
    const { container, rerender } = renderList(
      "zh",
      <IssueBoardHeader
        issueCount={3}
        pane="issues"
        provider="github"
        sourceMode="remote"
        actions={<button type="button">同步</button>}
        onPaneChange={vi.fn()}
      />,
    );

    const header = container.querySelector("header.issue-surface-header")!;
    expect(header).not.toHaveAttribute("data-tauri-drag-region");
    expect(isTauriDragRegionTarget(header)).toBe(false);

    rerender(
      <I18nProvider initialLocale="zh">
        <IssueBoardHeader
          issueCount={3}
          pane="issues"
          provider="github"
          sourceMode="remote"
          dragRegion={false}
          actions={<button type="button">同步</button>}
          onPaneChange={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(header).not.toHaveAttribute("data-tauri-drag-region");

    rerender(
      <I18nProvider initialLocale="zh">
        <IssueBoardHeader
          issueCount={3}
          pane="issues"
          provider="github"
          sourceMode="remote"
          dragRegion
          actions={<button type="button">同步</button>}
          onPaneChange={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(header).toHaveAttribute("data-tauri-drag-region", "deep");
    expect(isTauriDragRegionTarget(header)).toBe(true);
    const actions = header.querySelector(".issue-surface-header__actions")!;
    expect(actions).toHaveAttribute("data-tauri-drag-region", "false");
    expect(isTauriDragRegionTarget(actions)).toBe(false);
    expect(
      isTauriDragRegionTarget(header.querySelector(".issue-board-pr-btn")!),
    ).toBe(false);

    rerender(
      <I18nProvider initialLocale="zh">
        <IssueBoardHeader
          issueCount={3}
          pane="issues"
          showPaneTabs={false}
          dragRegion
          onPaneChange={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(
      isTauriDragRegionTarget(
        header.querySelector(".issue-surface-header__title")!,
      ),
    ).toBe(true);
    expect(header.querySelector(".issue-board-pr-btn")).toBeNull();
  });

  it("作者与审阅为空时隐藏摘要行，linkedIssue 无 #前缀时回退 #issueId", () => {
    const { container } = renderList(
      "zh",
      <ChangeRequestList
        filter="open"
        now={NOW}
        response={{
          ...emptyResponse(),
          rows: [
            row({
              id: 301,
              number: 301,
              title: "No summary PR",
              authorLogin: null,
              reviewDecision: "pending",
              checksOk: null,
              checksFailed: null,
              checksPending: null,
              linkedIssues: [
                { issueId: 88, label: "Plain title", linkKind: "branch" },
              ],
            }),
          ],
        }}
        sourceMode="remote"
      />,
    );

    const rowEl = container.querySelector(".change-request-row")!;
    expect(rowEl).toHaveTextContent("#88");
    expect(rowEl.querySelector(".change-request-meta")).toBeNull();
  });
});
