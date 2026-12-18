import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import i18n from "../../shared/i18n/i18n-instance";
import { I18nProvider } from "../../shared/i18n/i18n";
import { makeAgentSession } from "../../test/agent-session-fixture";
import type { ProjectSummary } from "../app";
import {
  SingleWindowSidebar,
  type SingleWindowSidebarProps,
} from "./single-window-sidebar";
import { SingleWindowSidebarStatusFilter } from "./single-window-sidebar-status-filter";
import { useExecutionAttention } from "./use-execution-attention";

function makeProject(overrides: Partial<ProjectSummary> = {}): ProjectSummary {
  return {
    id: 1,
    name: "redwhisk",
    path: "/tmp/redwhisk",
    worktreeLocation: "repo_sibling",
    worktreeSetupCommand: "",
    recentOpenedAt: "Opened just now",
    status: "available",
    codeWorkspaces: [],
    ...overrides,
  };
}

describe("SingleWindowSidebarStatusFilter 三态图标标签", () => {
  it("按 all -> running -> review 顺序渲染图标与计数、支持 100+ 封顶且无嵌套 button 与原生 title", () => {
    render(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebarStatusFilter
          activeFilter="running"
          activeExpanded={true}
          counts={{ all: 201, running: 100, review: 101, confirm: 2 }}
          onSelectFilter={vi.fn()}
          onOpenWhenCollapsed={vi.fn()}
        />
      </I18nProvider>,
    );

    const tablist = screen.getByRole("tablist", { name: "会话状态筛选" });
    const tabs = within(tablist).getAllByRole("tab");
    expect(tabs).toHaveLength(3);
    expect(tabs.map((tab) => tab.getAttribute("aria-label"))).toEqual([
      "全部 (201)",
      "运行中 (100)",
      "Review (101)",
    ]);
    expect(tabs.map((tab) => tab.getAttribute("aria-selected"))).toEqual([
      "false",
      "true",
      "false",
    ]);

    for (const tab of tabs) {
      expect(tab.tagName).toBe("BUTTON");
      expect(tab).toHaveAttribute("type", "button");
      expect(tab).not.toHaveAttribute("title");
      expect(tab.querySelector("button")).toBeNull();
      expect(tab.querySelector("svg")).not.toBeNull();
    }

    expect(tabs[0].querySelector("svg.lucide-layers")).not.toBeNull();
    expect(tabs[1].querySelector("svg.lucide-play")).not.toBeNull();
    expect(tabs[2].querySelector("svg.lucide-eye")).not.toBeNull();

    expect(tabs[0]).toHaveTextContent("100+");
    expect(tabs[1]).toHaveTextContent("100");
    expect(tabs[2]).toHaveTextContent("100+");
    for (const hiddenLabel of ["全部", "运行中", "Review"]) {
      expect(tabs[0].textContent).not.toContain(hiddenLabel);
      expect(tabs[1].textContent).not.toContain(hiddenLabel);
      expect(tabs[2].textContent).not.toContain(hiddenLabel);
    }
  });

  it("仅 Review 在 counts.confirm > 0 时标红，全为已读蓝点(confirm=0, review>0)时不标红", () => {
    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebarStatusFilter
          activeFilter="all"
          activeExpanded={true}
          counts={{ all: 5, running: 2, review: 3, confirm: 1 }}
          onSelectFilter={vi.fn()}
          onOpenWhenCollapsed={vi.fn()}
        />
      </I18nProvider>,
    );

    let tabs = screen.getAllByRole("tab");
    expect(tabs[0].querySelector(".tab-count--danger")).toBeNull();
    expect(tabs[1].querySelector(".tab-count--danger")).toBeNull();
    expect(tabs[2].querySelector(".tab-count--danger")).toHaveTextContent("3");

    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebarStatusFilter
          activeFilter="review"
          activeExpanded={true}
          counts={{ all: 5, running: 2, review: 3, confirm: 0 }}
          onSelectFilter={vi.fn()}
          onOpenWhenCollapsed={vi.fn()}
        />
      </I18nProvider>,
    );

    tabs = screen.getAllByRole("tab");
    expect(tabs[0].querySelector(".tab-count--danger")).toBeNull();
    expect(tabs[1].querySelector(".tab-count--danger")).toBeNull();
    expect(tabs[2].querySelector(".tab-count--danger")).toBeNull();
  });

  it("折叠态下 3 个 Tab 均未选中且点击同时触发 onOpenWhenCollapsed 与 onSelectFilter；展开态下无误触", async () => {
    const user = userEvent.setup();
    const onSelectFilter = vi.fn();
    const onOpenWhenCollapsed = vi.fn();

    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebarStatusFilter
          activeFilter="running"
          activeExpanded={false}
          counts={{ all: 3, running: 1, review: 2, confirm: 0 }}
          onSelectFilter={onSelectFilter}
          onOpenWhenCollapsed={onOpenWhenCollapsed}
        />
      </I18nProvider>,
    );

    const collapsedTabs = screen.getAllByRole("tab");
    for (const tab of collapsedTabs) {
      expect(tab).toHaveAttribute("aria-selected", "false");
      expect(tab).not.toHaveClass("is-active");
    }

    await user.click(collapsedTabs[2]);
    expect(onOpenWhenCollapsed).toHaveBeenCalledTimes(1);
    expect(onSelectFilter).toHaveBeenCalledWith("review");

    onOpenWhenCollapsed.mockClear();
    onSelectFilter.mockClear();

    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebarStatusFilter
          activeFilter="review"
          activeExpanded={true}
          counts={{ all: 3, running: 1, review: 2, confirm: 0 }}
          onSelectFilter={onSelectFilter}
          onOpenWhenCollapsed={onOpenWhenCollapsed}
        />
      </I18nProvider>,
    );

    const expandedTabs = screen.getAllByRole("tab");
    expect(expandedTabs[2]).toHaveAttribute("aria-selected", "true");
    expect(expandedTabs[2]).toHaveClass("is-active");

    await user.click(expandedTabs[1]);
    expect(onOpenWhenCollapsed).not.toHaveBeenCalled();
    expect(onSelectFilter).toHaveBeenCalledWith("running");
  });

  it("悬停与聚焦时通过 Base UI Tooltip 展示含精确数量的语言文案，并在 en 下切换为 All/Running/Review", async () => {
    const user = userEvent.setup();
    const zhView = render(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebarStatusFilter
          activeFilter="all"
          activeExpanded={true}
          counts={{ all: 5, running: 2, review: 3, confirm: 1 }}
          onSelectFilter={vi.fn()}
          onOpenWhenCollapsed={vi.fn()}
        />
      </I18nProvider>,
    );

    const zhTabs = screen.getAllByRole("tab");
    await user.hover(zhTabs[0]);
    expect(await screen.findByText("全部 (5)")).toBeInTheDocument();
    await user.unhover(zhTabs[0]);

    fireEvent.focus(zhTabs[1]);
    expect(await screen.findByText("运行中 (2)")).toBeInTheDocument();
    fireEvent.blur(zhTabs[1]);

    await user.hover(zhTabs[2]);
    expect(await screen.findByText("Review (3)")).toBeInTheDocument();
    await user.unhover(zhTabs[2]);
    zhView.unmount();

    render(
      <I18nProvider initialLocale="en">
        <SingleWindowSidebarStatusFilter
          activeFilter="all"
          activeExpanded={true}
          counts={{ all: 5, running: 2, review: 3, confirm: 1 }}
          onSelectFilter={vi.fn()}
          onOpenWhenCollapsed={vi.fn()}
        />
      </I18nProvider>,
    );

    const enTablist = screen.getByRole("tablist", {
      name: "Filter sessions by status",
    });
    const enTabs = within(enTablist).getAllByRole("tab");
    expect(enTabs.map((tab) => tab.getAttribute("aria-label"))).toEqual([
      "All (5)",
      "Running (2)",
      "Review (3)",
    ]);

    await user.hover(enTabs[0]);
    expect(await screen.findByText("All (5)")).toBeInTheDocument();
    await user.unhover(enTabs[0]);

    fireEvent.focus(enTabs[1]);
    expect(await screen.findByText("Running (2)")).toBeInTheDocument();
    fireEvent.blur(enTabs[1]);

    await user.hover(enTabs[2]);
    expect(await screen.findByText("Review (3)")).toBeInTheDocument();
  });

  it("agentsFeature.singleWindowTabReview 随 i18n.addResource 临时覆写同步更新 aria-label 与 Tooltip（防止硬编码）", async () => {
    const user = userEvent.setup();
    const originalZh = i18n.getResource(
      "zh",
      "translation",
      "agentsFeature.singleWindowTabReview",
    ) as string;
    expect(originalZh).toBe("Review");

    try {
      i18n.addResource(
        "zh",
        "translation",
        "agentsFeature.singleWindowTabReview",
        "审阅测试",
      );
      render(
        <I18nProvider initialLocale="zh">
          <SingleWindowSidebarStatusFilter
            activeFilter="review"
            activeExpanded={true}
            counts={{ all: 5, running: 2, review: 3, confirm: 1 }}
            onSelectFilter={vi.fn()}
            onOpenWhenCollapsed={vi.fn()}
          />
        </I18nProvider>,
      );

      const reviewTab = screen.getByRole("tab", { name: "审阅测试 (3)" });
      expect(reviewTab).toHaveAttribute("aria-label", "审阅测试 (3)");
      await user.hover(reviewTab);
      expect(await screen.findByText("审阅测试 (3)")).toBeInTheDocument();
    } finally {
      i18n.addResource(
        "zh",
        "translation",
        "agentsFeature.singleWindowTabReview",
        originalZh,
      );
    }
  });
});

describe("SingleWindowSidebar 与 useExecutionAttention 联动", () => {
  function renderSidebar(overrides: Partial<SingleWindowSidebarProps> = {}) {
    const props: SingleWindowSidebarProps = {
      projects: [makeProject({ id: 1, name: "redwhisk" })],
      allSessions: [
        makeAgentSession({
          sessionId: 101,
          projectId: 1,
          issueStatus: "running",
          status: "running",
          isTurnRunning: false,
          issueTitle: "小队托管会话",
          title: "小队托管会话",
          sessionKind: "workflow_node",
        }),
        makeAgentSession({
          sessionId: 102,
          projectId: 1,
          issueStatus: "review",
          status: "running",
          isTurnRunning: false,
          issueTitle: "待审阅会话",
          title: "待审阅会话",
        }),
        makeAgentSession({
          sessionId: 103,
          projectId: 1,
          issueStatus: "completed",
          status: "closed",
          issueTitle: "已完成会话",
          title: "已完成会话",
        }),
      ],
      projectScope: "all",
      selectedSessionId: null,
      isDraftActive: false,
      onStartDraft: vi.fn(),
      onSelectSession: vi.fn(),
      onRequestAddProject: vi.fn(),
      ...overrides,
    };
    return {
      ...render(
        <I18nProvider initialLocale="zh">
          <SingleWindowSidebar {...props} />
        </I18nProvider>,
      ),
      props,
    };
  }

  it("resolveInitialFilter 将 statusTab='confirm' 与 'review' 均映射为选中 Review Tab", () => {
    const first = renderSidebar({ statusTab: "confirm" });
    expect(screen.getByRole("tab", { name: /^Review \(/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    first.unmount();

    renderSidebar({ statusTab: "review" });
    expect(screen.getByRole("tab", { name: /^Review \(/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("底部已完成面板展开时点击任意顶部图标 Tab 立即切回活跃面板并激活对应筛选", async () => {
    const user = userEvent.setup();
    renderSidebar({
      allSessions: [
        makeAgentSession({
          sessionId: 111,
          projectId: 1,
          issueStatus: "running",
          status: "running",
          isTurnRunning: true,
          issueTitle: "活跃运行卡",
          title: "活跃运行卡",
        }),
        makeAgentSession({
          sessionId: 112,
          projectId: 1,
          issueStatus: "completed",
          status: "closed",
          issueTitle: "底部已完成卡",
          title: "底部已完成卡",
        }),
      ],
    });

    await user.click(screen.getByRole("button", { name: /^已完成/ }));
    expect(screen.getByText("底部已完成卡")).toBeInTheDocument();
    expect(screen.queryByText("活跃运行卡")).not.toBeInTheDocument();

    const runningTab = screen.getByRole("tab", { name: "运行中 (1)" });
    expect(runningTab).toHaveAttribute("aria-selected", "false");
    await user.click(runningTab);

    expect(runningTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("活跃运行卡")).toBeInTheDocument();
    expect(screen.queryByText("底部已完成卡")).not.toBeInTheDocument();
  });

  it("SingleWindowSidebar 透传 executionMetaBySessionId 决定小队卡在 running/review 的计数与过滤", async () => {
    const user = userEvent.setup();
    const { rerender, props } = renderSidebar();

    // 省略 executionMetaBySessionId：101(isTurnRunning=false) 落入 review，running=0
    expect(screen.getByRole("tab", { name: "运行中 (0)" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Review (2)" })).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar
          {...props}
          executionMetaBySessionId={{
            101: { kind: "team", activeNodeStatus: "waiting_children" },
          }}
        />
      </I18nProvider>,
    );

    const runningTab = screen.getByRole("tab", { name: "运行中 (1)" });
    expect(runningTab).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Review (1)" })).toBeInTheDocument();

    await user.click(runningTab);
    expect(screen.getByText("小队托管会话")).toBeInTheDocument();
    expect(screen.queryByText("待审阅会话")).not.toBeInTheDocument();
  });

  it("useExecutionAttention.reconcileScopeFilter 透传与省略 executionMetaBySessionId 的保流/回退差异", () => {
    const teamIdleSession = makeAgentSession({
      sessionId: 901,
      projectId: 2,
      issueStatus: "running",
      status: "running",
      isTurnRunning: false,
      sessionKind: "workflow_node",
    });
    const { result } = renderHook(() =>
      useExecutionAttention({
        sessions: [teamIdleSession],
        activeView: "sessions",
        selectedSessionId: null,
        isDraftActive: false,
        projectScope: "all",
      }),
    );

    act(() => {
      result.current.setExecActiveFilter("running");
    });
    act(() => {
      result.current.reconcileScopeFilter([teamIdleSession], 2, {
        901: { activeNodeStatus: "running" },
      });
    });
    expect(result.current.execActiveFilter).toBe("running");

    act(() => {
      result.current.reconcileScopeFilter([teamIdleSession], 2);
    });
    expect(result.current.execActiveFilter).toBe("all");
  });

  it("handleActiveHeadClick 在已完成展开态下拦截 .sw-sidebar-head__actions 与 .sw-status-tabs 容器点击，仅空白头切回 active", async () => {
    const user = userEvent.setup();
    const onChangePanelFocus = vi.fn();
    const onSelectStatusTab = vi.fn();

    const { container } = renderSidebar({
      execPanelFocus: "completed",
      onChangePanelFocus,
      onSelectStatusTab,
      onStartDraft: vi.fn(),
    });

    // 1) 点击 .sw-sidebar-head__actions 内的 + 按钮，不应触发头部展开 active 回调
    await user.click(screen.getByRole("button", { name: "新建 Session" }));
    expect(onChangePanelFocus).not.toHaveBeenCalled();
    expect(onSelectStatusTab).not.toHaveBeenCalled();

    // 2) 点击 .sw-status-tabs 轨道容器本身（非 Tab 按钮），不应触发头部展开 active 回调
    const tablist = container.querySelector(".sw-status-tabs") as HTMLElement;
    await user.click(tablist);
    expect(onChangePanelFocus).not.toHaveBeenCalled();
    expect(onSelectStatusTab).not.toHaveBeenCalled();

    // 3) 点击 .exec-panel__head 空白处应切换回 active 面板
    const activeHead = container.querySelector(
      ".exec-panel__head",
    ) as HTMLElement;
    await user.click(activeHead);
    expect(onChangePanelFocus).toHaveBeenCalledWith("active");
    expect(onSelectStatusTab).toHaveBeenCalledWith("all");
  });
});
