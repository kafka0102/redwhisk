import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import { makeIssueBoardRecord } from "../../test/issue-fixture";
import { IssueBoardHeader } from "./issue-board-header";
import { computeCardLabelLayout } from "./issue-card-label-layout";
import { IssueCardLabelRow } from "./issue-card-label-row";
import type { IssueStatus } from "./issue-commands";
import type { IssueBoardRecord } from "./issue-mirror-commands";
import { IssuesKanban } from "./issues-kanban";

const DEFAULT_LANE_LOAD_STATE: Record<
  IssueStatus,
  { hasMore: boolean; isLoadingMore: boolean }
> = {
  planning: { hasMore: false, isLoadingMore: false },
  backlog: { hasMore: false, isLoadingMore: false },
  running: { hasMore: false, isLoadingMore: false },
  review: { hasMore: false, isLoadingMore: false },
  blocked: { hasMore: false, isLoadingMore: false },
  completed: { hasMore: false, isLoadingMore: false },
  cancelled: { hasMore: false, isLoadingMore: false },
};

function makeRect(width: number): DOMRect {
  return {
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: width,
    bottom: 18,
    width,
    height: 18,
    toJSON: () => ({}),
  } as DOMRect;
}

function makeLabeledIssue(
  overrides: Partial<IssueBoardRecord> = {},
): IssueBoardRecord {
  return makeIssueBoardRecord({
    id: 501,
    number: 501,
    title: "多标签卡片",
    source: "remote",
    provider: "github",
    externalNumber: 501,
    labels: [
      {
        id: 1,
        projectId: 1,
        name: "bug",
        scope: "project",
        color: "#dc2626",
        workflowSkill: null,
        workflowIds: [],
        skillIds: [],
      },
      {
        id: 2,
        projectId: 1,
        name: "frontend",
        scope: "project",
        color: "#2563eb",
        workflowSkill: null,
        workflowIds: [],
        skillIds: [],
      },
    ],
    remoteLabels: ["urgent", "triage"],
    ...overrides,
  });
}

function renderKanban(
  issues: IssueBoardRecord[],
  options: {
    status?: IssueStatus;
    canRunIssue?: () => boolean;
    onOpenIssue?: (issue: IssueBoardRecord) => void;
    onRunIssue?: (issue: IssueBoardRecord) => void;
  } = {},
) {
  const status = options.status ?? "backlog";
  const onOpenIssue = options.onOpenIssue ?? vi.fn();
  const onRunIssue = options.onRunIssue ?? vi.fn();
  const view = render(
    <I18nProvider fixedLocale="zh">
      <IssuesKanban
        canRunIssue={options.canRunIssue ?? (() => false)}
        cardRefs={{ current: new Map<number, HTMLButtonElement>() }}
        isLoading={false}
        laneLoadState={DEFAULT_LANE_LOAD_STATE}
        lanes={[
          {
            status,
            label: "待办",
            issues,
            total: issues.length,
          },
        ]}
        selectedIssueId={null}
        toDescriptionExcerpt={(markdown) => markdown}
        onLoadMore={vi.fn()}
        onOpenIssue={(issue) => onOpenIssue(issue as IssueBoardRecord)}
        onRunIssue={(issue) => onRunIssue(issue as IssueBoardRecord)}
      />
    </I18nProvider>,
  );
  return { view, onOpenIssue, onRunIssue };
}

function mockLabelMetrics(
  container: HTMLElement,
  options: {
    clientWidth: number;
    chipWidths: number[];
    overflowWidth?: number | ((hiddenCount: number) => number);
  },
) {
  const row = container.querySelector<HTMLElement>(".issue-card__labels");
  if (!row) {
    throw new Error("missing .issue-card__labels container");
  }
  let currentClientWidth = options.clientWidth;
  Object.defineProperty(row, "clientWidth", {
    configurable: true,
    get: () => currentClientWidth,
  });
  const chipNodes = row.querySelectorAll<HTMLElement>(
    ".issue-card__label-measure-chip",
  );
  chipNodes.forEach((node, index) => {
    const width = options.chipWidths[index] ?? 40;
    vi.spyOn(node, "getBoundingClientRect").mockImplementation(() =>
      makeRect(width),
    );
  });
  const overflowNode = row.querySelector<HTMLElement>(
    ".issue-card__label-overflow--measure",
  );
  if (overflowNode) {
    vi.spyOn(overflowNode, "getBoundingClientRect").mockImplementation(() => {
      const hidden = Number(
        (overflowNode.getAttribute("data-label-text") ?? "").replace("+", "") ||
          "1",
      );
      const width =
        typeof options.overflowWidth === "function"
          ? options.overflowWidth(hidden)
          : (options.overflowWidth ?? 28);
      return makeRect(width);
    });
  }
  return {
    row,
    setClientWidth(width: number) {
      currentClientWidth = width;
    },
  };
}

describe("IssueBoardHeader A1 去总数角标", () => {
  it("pane=issues 时不渲染 .issue-board-tab__count，但保留 PR 入口角标", () => {
    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <IssueBoardHeader
          issueCount={12}
          pane="issues"
          pullRequestCount={4}
          sourceMode="remote"
          onPaneChange={vi.fn()}
        />
      </I18nProvider>,
    );
    const titleGroup = container.querySelector(".issue-board-title-group");
    expect(titleGroup).not.toBeNull();
    expect(titleGroup?.querySelector("h2")).toHaveTextContent("Issues");
    expect(titleGroup?.querySelector(".issue-board-tab__count")).toBeNull();
    expect(
      container.querySelector(".issue-board-pr-btn__count"),
    ).toHaveTextContent("4");
  });

  it("pane=pullRequests 时仍保留 resolvedListCount 角标", () => {
    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <IssueBoardHeader
          issueCount={12}
          pane="pullRequests"
          pullRequestCount={4}
          pullRequestListCount={9}
          sourceMode="remote"
          onPaneChange={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(
      container.querySelector(
        ".issue-board-title-group .issue-board-tab__count",
      ),
    ).toHaveTextContent("9");
  });
});

describe("computeCardLabelLayout", () => {
  it("空数组返回全 0 且不截断", () => {
    expect(computeCardLabelLayout(200, [], () => 28, 4)).toEqual({
      visibleCount: 0,
      hiddenCount: 0,
      truncateFirst: false,
    });
  });

  it("availableWidth <= 0 时安全降级展示全部标签", () => {
    expect(computeCardLabelLayout(0, [60, 50], () => 28, 4)).toEqual({
      visibleCount: 2,
      hiddenCount: 0,
      truncateFirst: false,
    });
    expect(computeCardLabelLayout(-12, [60, 50], () => 28, 4)).toEqual({
      visibleCount: 2,
      hiddenCount: 0,
      truncateFirst: false,
    });
  });

  it("全部标签连同 gap 可放入时不折叠（含恰好相等边界）", () => {
    expect(computeCardLabelLayout(200, [60, 50, 40], () => 28, 4)).toEqual({
      visibleCount: 3,
      hiddenCount: 0,
      truncateFirst: false,
    });
    expect(computeCardLabelLayout(158, [60, 50, 40], () => 28, 4)).toEqual({
      visibleCount: 3,
      hiddenCount: 0,
      truncateFirst: false,
    });
  });

  it("空间不足时预留 gap 和 +N 宽度进行折叠", () => {
    expect(computeCardLabelLayout(150, [60, 50, 40], () => 28, 4)).toEqual({
      visibleCount: 2,
      hiddenCount: 1,
      truncateFirst: false,
    });
    expect(computeCardLabelLayout(146, [60, 50, 40], () => 28, 4)).toEqual({
      visibleCount: 2,
      hiddenCount: 1,
      truncateFirst: false,
    });
    expect(computeCardLabelLayout(145, [60, 50, 40], () => 28, 4)).toEqual({
      visibleCount: 1,
      hiddenCount: 2,
      truncateFirst: false,
    });
  });

  it("单标签超宽时截断首项且不产出 +0", () => {
    expect(computeCardLabelLayout(120, [160], () => 28, 4)).toEqual({
      visibleCount: 1,
      hiddenCount: 0,
      truncateFirst: true,
    });
  });

  it("多标签首项超宽时保留首项截断并折叠其余标签", () => {
    expect(computeCardLabelLayout(120, [140, 40, 40], () => 28, 4)).toEqual({
      visibleCount: 1,
      hiddenCount: 2,
      truncateFirst: true,
    });
  });
});

describe("IssueCardLabelRow", () => {
  let resizeCallbacks: ResizeObserverCallback[] = [];

  beforeEach(() => {
    resizeCallbacks = [];
    class MockResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        resizeCallbacks.push(callback);
      }

      observe() {}

      unobserve() {}

      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", MockResizeObserver);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function notifyResize() {
    act(() => {
      for (const callback of resizeCallbacks) {
        callback([], {} as ResizeObserver);
      }
    });
  }

  function notifyLatestResize() {
    const latest = resizeCallbacks[resizeCallbacks.length - 1];
    if (!latest) {
      throw new Error("missing ResizeObserver callback");
    }
    act(() => {
      latest([], {} as ResizeObserver);
    });
  }

  it("无项目标签且无远程标签时返回 null", () => {
    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <IssueCardLabelRow
          id="empty-labels"
          issue={makeIssueBoardRecord({ labels: [], remoteLabels: [] })}
        />
      </I18nProvider>,
    );
    expect(container.firstChild).toBeNull();
  });

  it("clientWidth === 0 时跳过重算不误折叠", () => {
    const issue = makeLabeledIssue();
    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <IssueCardLabelRow id="labels-zero" issue={issue} />
      </I18nProvider>,
    );
    mockLabelMetrics(container, {
      clientWidth: 0,
      chipWidths: [60, 60, 60, 60],
      overflowWidth: 28,
    });
    notifyResize();

    expect(container.querySelector(".issue-card__label-overflow")).toBeNull();
    expect(
      container.querySelectorAll(
        ".issue-card__labels > .issue-card__label-chip:not(.issue-card__label-overflow)",
      ),
    ).toHaveLength(4);
  });

  it("ResizeObserver 未定义时安全降级展示全部标签且不抛错", () => {
    vi.stubGlobal("ResizeObserver", undefined);
    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <IssueCardLabelRow id="labels-no-ro" issue={makeLabeledIssue()} />
      </I18nProvider>,
    );
    expect(container.querySelector(".issue-card__label-overflow")).toBeNull();
    expect(
      container.querySelectorAll(
        ".issue-card__labels > .issue-card__label-chip:not(.issue-card__label-overflow)",
      ),
    ).toHaveLength(4);
  });

  it("宽度缩窄触发 +N 折叠并截断首项，拉宽后重新展开全部标签", () => {
    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <IssueCardLabelRow id="labels-resize" issue={makeLabeledIssue()} />
      </I18nProvider>,
    );
    const metrics = mockLabelMetrics(container, {
      clientWidth: 150,
      chipWidths: [60, 50, 40, 40],
      overflowWidth: 28,
    });

    notifyResize();
    expect(
      container.querySelector(".issue-card__label-overflow"),
    ).toHaveTextContent("+2");
    expect(
      container
        .querySelector(".issue-card__label-overflow")
        ?.getAttribute("aria-label"),
    ).toBe("另外 2 个标签：bug, frontend, urgent, triage");
    expect(container.querySelector(".sr-only")).toHaveTextContent(
      "标签: bug, frontend, urgent, triage",
    );

    metrics.setClientWidth(120);
    notifyResize();
    expect(
      container.querySelector(".issue-card__label-overflow"),
    ).toHaveTextContent("+3");
    expect(
      container.querySelector(".issue-card__label-chip--truncate"),
    ).toBeNull();

    metrics.setClientWidth(50);
    notifyResize();
    expect(
      container.querySelector(".issue-card__label-overflow"),
    ).toHaveTextContent("+3");
    expect(
      container.querySelector(".issue-card__label-chip--truncate"),
    ).toHaveTextContent("bug");

    // 相同布局结果连续触发 resize 不报错且保持稳定
    notifyResize();
    expect(
      container.querySelector(".issue-card__label-overflow"),
    ).toHaveTextContent("+3");

    metrics.setClientWidth(300);
    notifyResize();
    expect(container.querySelector(".issue-card__label-overflow")).toBeNull();
    expect(
      container.querySelectorAll(
        ".issue-card__labels > .issue-card__label-chip:not(.issue-card__label-overflow)",
      ),
    ).toHaveLength(4);
  });

  it("悬停或聚焦 +N 经 Portal Tooltip 展示全部项目与远程标签，且点击不冒泡", async () => {
    const user = userEvent.setup();
    const onParentClick = vi.fn();
    const issue = makeLabeledIssue();
    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <div onClick={onParentClick}>
          <IssueCardLabelRow id="labels-tooltip" issue={issue} />
        </div>
      </I18nProvider>,
    );
    mockLabelMetrics(container, {
      clientWidth: 100,
      chipWidths: [50, 50, 40, 40],
      overflowWidth: 28,
    });
    notifyResize();

    const overflowBtn = screen.getByRole("button", {
      name: "另外 3 个标签：bug, frontend, urgent, triage",
    });
    fireEvent.click(overflowBtn);
    expect(onParentClick).not.toHaveBeenCalled();

    await user.hover(overflowBtn);
    const popup = await screen.findByText("frontend", {
      selector: '[data-slot="tooltip-content"] *',
    });
    const tooltipContent = popup.closest('[data-slot="tooltip-content"]');
    expect(tooltipContent).not.toBeNull();
    expect(document.body.contains(tooltipContent)).toBe(true);
    expect(container.contains(tooltipContent)).toBe(false);

    const chips = tooltipContent!.querySelectorAll(".issue-card__label-chip");
    expect(chips).toHaveLength(4);
    expect((chips[0] as HTMLElement).style.backgroundColor).toBe(
      "rgb(220, 38, 38)",
    );
    expect((chips[1] as HTMLElement).style.backgroundColor).toBe(
      "rgb(37, 99, 235)",
    );
    expect(chips[2]).toHaveClass("issue-card__label-chip--remote");
    expect(chips[3]).toHaveClass("issue-card__label-chip--remote");
  });

  it("标签列表变更后正确重算并保持最新可见数量", () => {
    const initial = makeLabeledIssue();
    const { container, rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssueCardLabelRow id="labels-update" issue={initial} />
      </I18nProvider>,
    );
    mockLabelMetrics(container, {
      clientWidth: 100,
      chipWidths: [50, 50, 40, 40],
      overflowWidth: 28,
    });
    notifyResize();
    expect(
      container.querySelector(".issue-card__label-overflow"),
    ).toHaveTextContent("+3");

    const single = makeIssueBoardRecord({
      id: 502,
      labels: [
        {
          id: 1,
          projectId: 1,
          name: "only",
          scope: "project",
          color: "#16a34a",
          workflowSkill: null,
          workflowIds: [],
          skillIds: [],
        },
      ],
      remoteLabels: [],
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueCardLabelRow id="labels-update" issue={single} />
      </I18nProvider>,
    );
    expect(container.querySelector(".issue-card__label-overflow")).toBeNull();
    expect(
      container.querySelectorAll(
        ".issue-card__labels > .issue-card__label-chip:not(.issue-card__label-overflow)",
      ),
    ).toHaveLength(1);
  });

  it("跨 itemCount 变更且仅 visibleCount 变化时仍更新布局（锁定 visibleCount 比较）", () => {
    const initial = makeLabeledIssue({ id: 503 });
    const { container, rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssueCardLabelRow id="labels-same-hidden" issue={initial} />
      </I18nProvider>,
    );
    const metrics = mockLabelMetrics(container, {
      clientWidth: 100,
      chipWidths: [50, 50, 40, 40],
      overflowWidth: 28,
    });
    notifyLatestResize();
    expect(
      container.querySelectorAll(
        ".issue-card__labels > .issue-card__label-chip:not(.issue-card__label-overflow)",
      ),
    ).toHaveLength(1);
    expect(
      container.querySelector(".issue-card__label-overflow"),
    ).toHaveTextContent("+3");

    // 避免 rerender 时 useLayoutEffect 用旧芯片宽度先将 layout 改写为 {1, 4, false}
    metrics.setClientWidth(0);
    const expanded = makeLabeledIssue({
      id: 503,
      remoteLabels: ["urgent", "triage", "extra"],
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueCardLabelRow id="labels-same-hidden" issue={expanded} />
      </I18nProvider>,
    );
    mockLabelMetrics(container, {
      clientWidth: 100,
      chipWidths: [30, 30, 40, 40, 40],
      overflowWidth: 28,
    });
    notifyLatestResize();
    expect(
      container.querySelectorAll(
        ".issue-card__labels > .issue-card__label-chip:not(.issue-card__label-overflow)",
      ),
    ).toHaveLength(2);
    expect(
      container.querySelector(".issue-card__label-overflow"),
    ).toHaveTextContent("+3");
  });

  it("跨 itemCount 变更且仅 hiddenCount 变化时仍更新布局（锁定 hiddenCount 比较）", () => {
    const initial = makeLabeledIssue({ id: 504 });
    const { container, rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssueCardLabelRow id="labels-same-visible" issue={initial} />
      </I18nProvider>,
    );
    const metrics = mockLabelMetrics(container, {
      clientWidth: 100,
      chipWidths: [50, 50, 40, 40],
      overflowWidth: 28,
    });
    notifyLatestResize();
    expect(
      container.querySelectorAll(
        ".issue-card__labels > .issue-card__label-chip:not(.issue-card__label-overflow)",
      ),
    ).toHaveLength(1);
    expect(
      container.querySelector(".issue-card__label-overflow"),
    ).toHaveTextContent("+3");

    // 避免 rerender 时 useLayoutEffect 先用未重 mock 的宽度改写 layout
    metrics.setClientWidth(0);
    const expanded = makeLabeledIssue({
      id: 504,
      remoteLabels: ["urgent", "triage", "extra"],
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueCardLabelRow id="labels-same-visible" issue={expanded} />
      </I18nProvider>,
    );
    mockLabelMetrics(container, {
      clientWidth: 100,
      chipWidths: [50, 50, 40, 40, 40],
      overflowWidth: 28,
    });
    notifyLatestResize();
    expect(
      container.querySelectorAll(
        ".issue-card__labels > .issue-card__label-chip:not(.issue-card__label-overflow)",
      ),
    ).toHaveLength(1);
    expect(
      container.querySelector(".issue-card__label-overflow"),
    ).toHaveTextContent("+4");
  });
});

describe("IssuesKanban 底栏 hasFoot 隔离与结构顺序", () => {
  it("仅标签时渲染底栏且无右区容器", () => {
    const issue = makeLabeledIssue({
      linkedSessionId: null,
      pullRequestUrl: null,
    });
    const { view } = renderKanban([issue]);
    const foot = view.container.querySelector(".issue-card__foot");
    expect(foot).not.toBeNull();
    expect(
      view.container.querySelector(".issue-card__body .issue-card__labels"),
    ).toBeNull();
    expect(foot?.querySelector(".issue-card__labels")).not.toBeNull();
    expect(foot?.querySelector(".issue-card__foot-right")).toBeNull();
  });

  it("仅启动按钮时渲染底栏与右区启动按钮", () => {
    const issue = makeIssueBoardRecord({
      id: 601,
      status: "backlog",
      labels: [],
      remoteLabels: [],
      linkedSessionId: null,
      pullRequestUrl: null,
    });
    const { view } = renderKanban([issue], { canRunIssue: () => true });
    const foot = view.container.querySelector(".issue-card__foot");
    expect(foot).not.toBeNull();
    expect(foot?.querySelector(".issue-card__labels")).toBeNull();
    expect(
      foot?.querySelector(".issue-card__foot-right .issue-card__run"),
    ).not.toBeNull();
  });

  it("仅 execLabel 时渲染底栏与执行徽章", () => {
    const issue = makeIssueBoardRecord({
      id: 602,
      status: "running",
      labels: [],
      remoteLabels: [],
      linkedSessionId: 88,
      linkedSessionStatus: "running",
      pullRequestUrl: null,
    });
    const { view } = renderKanban([issue], { status: "running" });
    const foot = view.container.querySelector(".issue-card__foot");
    expect(foot).not.toBeNull();
    expect(foot?.querySelector(".issue-card__labels")).toBeNull();
    expect(
      foot?.querySelector(".issue-card__foot-right .issue-card__foot-badge"),
    ).toHaveTextContent("执行中");
    expect(foot?.querySelector(".issue-card__run")).toBeNull();
  });

  it("仅 execLabel 且 linkedSessionStatus 为空时省略 data-exec-status 属性", () => {
    const issue = makeIssueBoardRecord({
      id: 607,
      status: "running",
      labels: [],
      remoteLabels: [],
      linkedSessionId: 89,
      linkedSessionStatus: null,
      linkedSessionAttention: "requested",
      pullRequestUrl: null,
    });
    const { view } = renderKanban([issue], { status: "running" });
    const badge = view.container.querySelector(".issue-card__foot-badge");
    expect(badge).not.toBeNull();
    expect(badge?.hasAttribute("data-exec-status")).toBe(false);
  });

  it("仅 requestLabel 时渲染底栏与关联 PR 徽章", () => {
    const issue = makeIssueBoardRecord({
      id: 603,
      status: "review",
      source: "remote",
      provider: "github",
      externalNumber: 603,
      labels: [],
      remoteLabels: [],
      linkedSessionId: null,
      pullRequestUrl: "https://github.com/org/repo/pull/77",
    });
    const { view } = renderKanban([issue], { status: "review" });
    const foot = view.container.querySelector(".issue-card__foot");
    expect(foot).not.toBeNull();
    expect(foot?.querySelector(".issue-card__labels")).toBeNull();
    expect(
      foot?.querySelector(".issue-card__foot-right .issue-card__foot-badge"),
    ).toHaveTextContent("PR #77");
  });

  it("四项条件全无时省略 .issue-card__foot", () => {
    const issue = makeIssueBoardRecord({
      id: 604,
      status: "backlog",
      labels: [],
      remoteLabels: [],
      linkedSessionId: null,
      pullRequestUrl: null,
    });
    const { view } = renderKanban([issue], { canRunIssue: () => false });
    expect(view.container.querySelector(".issue-card__foot")).toBeNull();
  });

  it("右区顺序固定为 requestLabel、execLabel、showLaunch", () => {
    const issue = makeLabeledIssue({
      id: 605,
      status: "backlog",
      linkedSessionId: 91,
      linkedSessionStatus: "running",
      pullRequestUrl: "https://github.com/org/repo/pull/12",
    });
    const { view } = renderKanban([issue], { canRunIssue: () => true });
    const rightSlot = view.container.querySelector(".issue-card__foot-right");
    expect(rightSlot).not.toBeNull();
    const children = Array.from(rightSlot!.children);
    expect(children).toHaveLength(3);
    expect(children[0]).toHaveTextContent("PR #12");
    expect(children[1]).toHaveTextContent("执行中");
    expect(children[2]).toHaveClass("issue-card__run");
  });

  it("点击 +N 不触发卡片打开回调", () => {
    const onOpenIssue = vi.fn();
    const issue = makeLabeledIssue({ id: 606 });
    const { view } = renderKanban([issue], { onOpenIssue });
    const resizeCallbacks: ResizeObserverCallback[] = [];
    class LocalRO {
      constructor(cb: ResizeObserverCallback) {
        resizeCallbacks.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", LocalRO);
    view.unmount();

    const mounted = renderKanban([issue], { onOpenIssue });
    mockLabelMetrics(mounted.view.container, {
      clientWidth: 90,
      chipWidths: [50, 50, 40, 40],
      overflowWidth: 28,
    });
    act(() => {
      for (const cb of resizeCallbacks) {
        cb([], {} as ResizeObserver);
      }
    });
    const overflowBtn = mounted.view.container.querySelector<HTMLButtonElement>(
      ".issue-card__label-overflow",
    );
    expect(overflowBtn).not.toBeNull();
    fireEvent.click(overflowBtn!);
    expect(onOpenIssue).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
