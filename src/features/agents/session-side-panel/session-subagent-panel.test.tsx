import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const focusState = vi.hoisted(() => ({
  windowFocused: true,
}));

vi.mock("../../../shared/window/use-window-focus", () => ({
  useWindowFocus: () => focusState.windowFocused,
}));

import type { SubagentDisplayItem } from "../message-stream/subagent-roster";
import { I18nProvider } from "../../../shared/i18n/i18n";
import {
  SessionSubagentPanel,
  type TeamMemberCardItem,
} from "./session-subagent-panel";

function makeSubagentItem(
  overrides: Partial<SubagentDisplayItem> & { subagentId: string },
): SubagentDisplayItem {
  return {
    title: overrides.subagentId,
    status: "running",
    isRunning: overrides.status ? overrides.status === "running" : true,
    latestSummary: null,
    lastActivityOrder: 1,
    endedOrder: null,
    startedAtMs: 1_000,
    endedAtMs: null,
    ordinal: 1,
    ...overrides,
  };
}

function renderSubagentPanel(props: {
  subagents: readonly SubagentDisplayItem[];
  activeSubagentId?: string | null;
  isActive?: boolean;
  onOpenSubagentTab?: (subagentId: string) => void;
  teamMembers?: readonly TeamMemberCardItem[];
  activeMemberSessionId?: number | null;
  onOpenMemberTab?: (member: TeamMemberCardItem) => void;
  locale?: "zh" | "en";
}) {
  const { locale = "zh", ...panelProps } = props;
  return render(
    <I18nProvider initialLocale={locale}>
      <SessionSubagentPanel {...panelProps} />
    </I18nProvider>,
  );
}

describe("SessionSubagentPanel", () => {
  it("renders sorted subagent list with running first and ended last", () => {
    const subagents: SubagentDisplayItem[] = [
      makeSubagentItem({
        subagentId: "sub-ended",
        title: "Test Verifier",
        status: "completed",
        isRunning: false,
        latestSummary: "全部测试通过",
        startedAtMs: 1_000,
        endedAtMs: 13_000,
      }),
      makeSubagentItem({
        subagentId: "sub-waiting",
        title: "Review Waiter",
        status: "waiting",
        isRunning: false,
        latestSummary: "等待主会话确认",
      }),
      makeSubagentItem({
        subagentId: "sub-running",
        title: "Codebase Explorer",
        status: "running",
        isRunning: true,
        latestSummary: "正在扫描路由文件",
        startedAtMs: 1_000,
        endedAtMs: 6_000,
      }),
    ];

    const { container } = renderSubagentPanel({ subagents });

    expect(
      screen.queryByText(
        "主会话只展示主 Agent 消息流；点击任意 Subagent 在上方新开独立 Tab 查看完整过程。",
      ),
    ).toBeNull();
    expect(container.querySelector(".session-subagent-panel__hint")).toBeNull();

    const panel = screen.getByRole("tabpanel");
    const buttons = Array.from(panel.querySelectorAll("button"));
    expect(buttons).toHaveLength(3);
    expect(buttons[0]?.textContent).toContain("Codebase Explorer");
    expect(buttons[0]?.textContent).toContain("运行中");
    expect(buttons[0]?.textContent).toContain("正在扫描路由文件");
    expect(buttons[1]?.textContent).toContain("Review Waiter");
    expect(buttons[1]?.textContent).toContain("等待中");
    expect(buttons[2]?.textContent).toContain("Test Verifier");
    expect(buttons[2]?.textContent).toContain("已完成");
    expect(buttons[2]?.textContent).toContain("全部测试通过");
  });

  it("calls onOpenSubagentTab with subagentId when clicking an item", () => {
    const onOpenSubagentTab = vi.fn();
    const subagents: SubagentDisplayItem[] = [
      makeSubagentItem({
        subagentId: "sub-alpha",
        title: "Alpha",
        status: "running",
        isRunning: true,
      }),
      makeSubagentItem({
        subagentId: "sub-beta",
        title: "Beta",
        status: "ended",
        isRunning: false,
      }),
    ];

    renderSubagentPanel({ subagents, onOpenSubagentTab });

    fireEvent.click(screen.getByRole("button", { name: /Beta/ }));
    expect(onOpenSubagentTab).toHaveBeenCalledTimes(1);
    expect(onOpenSubagentTab).toHaveBeenCalledWith("sub-beta");
  });

  it("defaults to no active highlight when activeSubagentId is omitted and highlights matching item when provided", () => {
    const subagents: SubagentDisplayItem[] = [
      makeSubagentItem({
        subagentId: "sub-1",
        title: "Sub One",
        status: "running",
        isRunning: true,
      }),
      makeSubagentItem({
        subagentId: "sub-2",
        title: "Sub Two",
        status: "ended",
        isRunning: false,
      }),
    ];

    const { rerender } = renderSubagentPanel({ subagents });

    const firstWithoutActive = screen.getByRole("button", { name: /Sub One/ });
    const secondWithoutActive = screen.getByRole("button", {
      name: /Sub Two/,
    });
    expect(firstWithoutActive.getAttribute("aria-pressed")).toBe("false");
    expect(secondWithoutActive.getAttribute("aria-pressed")).toBe("false");
    expect(firstWithoutActive.className).not.toContain("is-active");
    expect(secondWithoutActive.className).not.toContain("is-active");

    rerender(
      <I18nProvider initialLocale="zh">
        <SessionSubagentPanel subagents={subagents} activeSubagentId="sub-2" />
      </I18nProvider>,
    );

    const firstWithActive = screen.getByRole("button", { name: /Sub One/ });
    const secondWithActive = screen.getByRole("button", { name: /Sub Two/ });
    expect(firstWithActive.getAttribute("aria-pressed")).toBe("false");
    expect(secondWithActive.getAttribute("aria-pressed")).toBe("true");
    expect(secondWithActive.className).toContain("is-active");
  });

  it("renders empty state when subagents is empty", () => {
    renderSubagentPanel({ subagents: [] });

    expect(screen.getByText("暂无 Subagent")).toBeTruthy();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("renders three equal filter tabs without section titles and preserves start time and duration", () => {
    const subagents: SubagentDisplayItem[] = [
      makeSubagentItem({
        subagentId: "sub-run",
        title: "Runner",
        status: "running",
        isRunning: true,
        startedAtMs: 1_700_000_000_000,
        endedAtMs: 1_700_000_012_000,
        latestSummary: "执行中摘要",
      }),
      makeSubagentItem({
        subagentId: "sub-no-elapsed",
        title: "StartOnly",
        status: "completed",
        isRunning: false,
        startedAtMs: 1_700_000_000_000,
        endedAtMs: 500,
      }),
      makeSubagentItem({
        subagentId: "sub-done",
        title: "Finisher",
        status: "completed",
        isRunning: false,
        startedAtMs: null,
        endedAtMs: null,
      }),
    ];

    const { container } = renderSubagentPanel({ subagents });

    const root = container.querySelector(".session-subagent-panel");
    expect(root?.className).toContain("session-subagent-panel--tabbed");
    expect(container.querySelector(".drawer-sec-title")).toBeNull();
    expect(screen.queryByText(/正在运行 \(/)).toBeNull();
    expect(screen.queryByText(/暂无运行中 Subagent/)).toBeNull();
    expect(screen.queryByText(/暂无已完成 Subagent/)).toBeNull();

    const tablist = screen.getByRole("tablist", { name: "Subagent 状态筛选" });
    const tabs = screen.getAllByRole("tab");
    expect(tablist).toBeInTheDocument();
    expect(tabs).toHaveLength(3);
    expect(tabs[0]).toHaveTextContent("全部 (3)");
    expect(tabs[1]).toHaveTextContent("运行中 (1)");
    expect(tabs[2]).toHaveTextContent("已完成 (2)");
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    expect(tabs[1]).toHaveAttribute("aria-selected", "false");
    expect(tabs[2]).toHaveAttribute("aria-selected", "false");
    expect(tabs[0]).toHaveAttribute("tabindex", "0");
    expect(tabs[1]).toHaveAttribute("tabindex", "-1");
    expect(tabs[2]).toHaveAttribute("tabindex", "-1");
    expect(
      container.querySelector(".session-subagent-panel__scroll"),
    ).not.toBeNull();
    expect(screen.getAllByText(/开始 /)).toHaveLength(2);
    expect(screen.getByText("12s")).toBeInTheDocument();
  });

  it("renders a single empty hint only after switching to an empty running or completed tab", () => {
    const { rerender, container } = renderSubagentPanel({
      subagents: [
        makeSubagentItem({
          subagentId: "sub-only-done",
          title: "Done Only",
          status: "completed",
          isRunning: false,
        }),
      ],
    });

    expect(container.querySelector(".drawer-sec-title")).toBeNull();
    expect(screen.queryByText("暂无运行中 Subagent")).toBeNull();
    expect(screen.getByRole("tab", { name: "运行中 (0)" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "已完成 (1)" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "运行中 (0)" }));
    const runningEmptyPanel = screen.getByRole("tabpanel");
    const runningEmptyNodes = runningEmptyPanel.querySelectorAll(
      ".session-subagent-panel__empty",
    );
    expect(runningEmptyNodes).toHaveLength(1);
    expect(runningEmptyNodes[0]).toHaveTextContent("暂无运行中 Subagent");
    expect(runningEmptyPanel.querySelectorAll("button")).toHaveLength(0);

    rerender(
      <I18nProvider initialLocale="zh">
        <SessionSubagentPanel
          key="only-running"
          subagents={[
            makeSubagentItem({
              subagentId: "sub-only-run",
              title: "Run Only",
              status: "running",
              isRunning: true,
            }),
          ]}
        />
      </I18nProvider>,
    );

    expect(container.querySelector(".drawer-sec-title")).toBeNull();
    expect(screen.queryByText("暂无已完成 Subagent")).toBeNull();
    expect(screen.getByRole("tab", { name: "运行中 (1)" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "已完成 (0)" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "已完成 (0)" }));
    const completedEmptyPanel = screen.getByRole("tabpanel");
    const completedEmptyNodes = completedEmptyPanel.querySelectorAll(
      ".session-subagent-panel__empty",
    );
    expect(completedEmptyNodes).toHaveLength(1);
    expect(completedEmptyNodes[0]).toHaveTextContent("暂无已完成 Subagent");
    expect(completedEmptyPanel.querySelectorAll("button")).toHaveLength(0);
  });

  it("filters subagents across all, running, and completed tabs and keeps statuses sorted when input is reversed", () => {
    const subagents: SubagentDisplayItem[] = [
      makeSubagentItem({
        subagentId: "sub-stopped",
        title: "Stopped Task",
        status: "stopped",
        isRunning: false,
        lastActivityOrder: 4,
      }),
      makeSubagentItem({
        subagentId: "sub-failed",
        title: "Failed Task",
        status: "failed",
        isRunning: false,
        lastActivityOrder: 3,
      }),
      makeSubagentItem({
        subagentId: "sub-completed",
        title: "Completed Task",
        status: "completed",
        isRunning: false,
        lastActivityOrder: 2,
      }),
      makeSubagentItem({
        subagentId: "sub-waiting",
        title: "Waiting Task",
        status: "waiting",
        isRunning: false,
        lastActivityOrder: 1,
      }),
      makeSubagentItem({
        subagentId: "sub-running",
        title: "Running Task",
        status: "running",
        isRunning: true,
        lastActivityOrder: 5,
      }),
    ];

    renderSubagentPanel({ subagents });

    const allTab = screen.getByRole("tab", { name: "全部 (5)" });
    const runningTab = screen.getByRole("tab", { name: "运行中 (1)" });
    const completedTab = screen.getByRole("tab", { name: "已完成 (4)" });
    expect(allTab).toBeInTheDocument();
    expect(runningTab).toBeInTheDocument();
    expect(completedTab).toBeInTheDocument();

    const getVisibleTitles = () =>
      Array.from(
        screen
          .getByRole("tabpanel")
          .querySelectorAll(".session-subagent-panel__name"),
      ).map((node) => node.textContent);

    expect(getVisibleTitles()).toEqual([
      "Running Task",
      "Waiting Task",
      "Stopped Task",
      "Failed Task",
      "Completed Task",
    ]);

    fireEvent.click(runningTab);
    expect(runningTab).toHaveAttribute("aria-selected", "true");
    expect(allTab).toHaveAttribute("aria-selected", "false");
    expect(getVisibleTitles()).toEqual(["Running Task"]);

    fireEvent.click(completedTab);
    expect(completedTab).toHaveAttribute("aria-selected", "true");
    expect(getVisibleTitles()).toEqual([
      "Waiting Task",
      "Stopped Task",
      "Failed Task",
      "Completed Task",
    ]);

    fireEvent.click(allTab);
    expect(allTab).toHaveAttribute("aria-selected", "true");
    expect(getVisibleTitles()).toHaveLength(5);
  });

  it("applies running and completed tab icon status color classes only when their counts are greater than zero", () => {
    const { rerender } = renderSubagentPanel({
      subagents: [
        makeSubagentItem({
          subagentId: "sub-done-only",
          title: "Done",
          status: "completed",
          isRunning: false,
        }),
      ],
    });

    const getIcons = () => ({
      runningIcon: screen
        .getByRole("tab", { name: /运行中|Running/ })
        .querySelector("svg"),
      completedIcon: screen
        .getByRole("tab", { name: /已完成|Completed/ })
        .querySelector("svg"),
    });

    let icons = getIcons();
    expect(icons.runningIcon?.getAttribute("class") ?? "").not.toContain(
      "session-subagent-panel__tab-icon--running",
    );
    expect(icons.completedIcon?.getAttribute("class") ?? "").toContain(
      "session-subagent-panel__tab-icon--completed",
    );

    rerender(
      <I18nProvider initialLocale="zh">
        <SessionSubagentPanel
          subagents={[
            makeSubagentItem({
              subagentId: "sub-run-only",
              title: "Run",
              status: "running",
              isRunning: true,
            }),
          ]}
        />
      </I18nProvider>,
    );

    icons = getIcons();
    expect(icons.runningIcon?.getAttribute("class") ?? "").toContain(
      "session-subagent-panel__tab-icon--running",
    );
    expect(icons.completedIcon?.getAttribute("class") ?? "").not.toContain(
      "session-subagent-panel__tab-icon--completed",
    );
  });

  it("supports cyclic ArrowRight, ArrowLeft, Home, and End keyboard navigation with roving tabindex and focus", () => {
    renderSubagentPanel({
      subagents: [
        makeSubagentItem({
          subagentId: "sub-run",
          title: "Runner",
          status: "running",
          isRunning: true,
        }),
        makeSubagentItem({
          subagentId: "sub-done",
          title: "Finisher",
          status: "completed",
          isRunning: false,
        }),
      ],
    });

    const tablist = screen.getByRole("tablist");
    const [allTab, runningTab, completedTab] = screen.getAllByRole("tab");

    allTab?.focus();
    expect(allTab).toHaveFocus();

    fireEvent.keyDown(tablist, { key: "ArrowRight" });
    expect(runningTab).toHaveAttribute("aria-selected", "true");
    expect(runningTab).toHaveAttribute("tabindex", "0");
    expect(allTab).toHaveAttribute("tabindex", "-1");
    expect(runningTab).toHaveFocus();

    fireEvent.keyDown(tablist, { key: "ArrowRight" });
    expect(completedTab).toHaveAttribute("aria-selected", "true");
    expect(completedTab).toHaveFocus();

    fireEvent.keyDown(tablist, { key: "ArrowRight" });
    expect(allTab).toHaveAttribute("aria-selected", "true");
    expect(allTab).toHaveFocus();

    fireEvent.keyDown(tablist, { key: "ArrowLeft" });
    expect(completedTab).toHaveAttribute("aria-selected", "true");
    expect(completedTab).toHaveFocus();

    fireEvent.keyDown(tablist, { key: "Home" });
    expect(allTab).toHaveAttribute("aria-selected", "true");
    expect(allTab).toHaveFocus();

    fireEvent.keyDown(tablist, { key: "End" });
    expect(completedTab).toHaveAttribute("aria-selected", "true");
    expect(completedTab).toHaveFocus();

    fireEvent.keyDown(tablist, { key: "Enter" });
    expect(completedTab).toHaveAttribute("aria-selected", "true");
  });

  it("resets active filter tab back to all when key changes across contexts", () => {
    const subagentsA: SubagentDisplayItem[] = [
      makeSubagentItem({
        subagentId: "sub-a-run",
        title: "Alpha Runner",
        status: "running",
        isRunning: true,
      }),
      makeSubagentItem({
        subagentId: "sub-a-done",
        title: "Alpha Done",
        status: "completed",
        isRunning: false,
      }),
    ];
    const subagentsB: SubagentDisplayItem[] = [
      makeSubagentItem({
        subagentId: "sub-b-done",
        title: "Beta Done",
        status: "completed",
        isRunning: false,
      }),
    ];

    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <SessionSubagentPanel key="ctx-a" subagents={subagentsA} />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole("tab", { name: "已完成 (1)" }));
    expect(screen.getByRole("tab", { name: "已完成 (1)" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    rerender(
      <I18nProvider initialLocale="zh">
        <SessionSubagentPanel key="ctx-b" subagents={subagentsB} />
      </I18nProvider>,
    );
    expect(screen.getByRole("tab", { name: "全部 (1)" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    fireEvent.click(screen.getByRole("tab", { name: "运行中 (0)" }));
    expect(screen.getByText("暂无运行中 Subagent")).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="zh">
        <SessionSubagentPanel key="ctx-a-revisit" subagents={subagentsA} />
      </I18nProvider>,
    );
    expect(screen.getByRole("tab", { name: "全部 (2)" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("handles clicking a subagent item safely when onOpenSubagentTab is omitted", () => {
    renderSubagentPanel({
      subagents: [
        makeSubagentItem({
          subagentId: "sub-no-handler",
          title: "No Handler",
          status: "running",
          isRunning: true,
        }),
      ],
    });

    expect(() =>
      fireEvent.click(screen.getByRole("button", { name: /No Handler/ })),
    ).not.toThrow();
  });

  it("renders English filter tab labels and empty hints when locale is en", () => {
    renderSubagentPanel({
      locale: "en",
      subagents: [
        makeSubagentItem({
          subagentId: "sub-en-done",
          title: "EN Done",
          status: "completed",
          isRunning: false,
        }),
      ],
    });

    expect(
      screen.getByRole("tablist", { name: "Filter subagents" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "All (1)" })).toBeInTheDocument();
    expect(
      screen.getByRole("tab", { name: "Running (0)" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("tab", { name: "Completed (1)" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Running (0)" }));
    expect(screen.getByText("No running subagents")).toBeInTheDocument();
  });

  it("renders teamMembers across all four groups in fixed order, highlights activeMemberSessionId, and disables cards without sessionId", () => {
    const onOpenMemberTab = vi.fn();
    const members: TeamMemberCardItem[] = [
      {
        nodeId: "n-run",
        name: "架构师",
        status: "running",
        sessionId: 501,
        startedAtLabel: "14:10",
        durationLabel: "2m 15s",
        summary: "拆解模块边界",
      },
      {
        nodeId: "n-wait",
        name: "审批门禁",
        status: "waiting_approval",
        sessionId: 502,
        durationLabel: "45s",
      },
      {
        nodeId: "n-done",
        name: "调研员",
        status: "succeeded",
        sessionId: 503,
        startedAtLabel: "14:00",
      },
      {
        nodeId: "n-pending",
        name: "测试员",
        status: "pending",
        sessionId: null,
      },
      {
        nodeId: "n-skipped",
        name: "兜底审校",
        status: "skipped",
        sessionId: null,
      },
      {
        nodeId: "n-stale",
        name: "过期节点",
        status: "stale",
        sessionId: null,
      },
      {
        nodeId: "n-fail",
        name: "脚本检查",
        status: "failed",
        sessionId: 504,
      },
    ];

    const { container } = renderSubagentPanel({
      subagents: [],
      teamMembers: members,
      activeMemberSessionId: 501,
      onOpenMemberTab,
    });

    expect(
      Array.from(container.querySelectorAll(".drawer-sec-title"), (el) =>
        el.textContent?.trim(),
      ),
    ).toEqual([
      "正在运行 (2)",
      "待处理 / 失败 (1)",
      "已完成 (1)",
      "未开始 / 已跳过 (3)",
    ]);
    expect(screen.getByText("开始 14:10")).toBeInTheDocument();
    expect(screen.getByText("2m 15s")).toBeInTheDocument();
    expect(screen.getByText("45s")).toBeInTheDocument();
    expect(screen.getByText("开始 14:00")).toBeInTheDocument();
    expect(screen.getByText("拆解模块边界")).toBeInTheDocument();
    expect(screen.getByText("待确认")).toBeInTheDocument();
    expect(screen.getByText("已跳过")).toBeInTheDocument();
    expect(screen.getByText("已过期")).toBeInTheDocument();

    const waitingBtn = screen.getByRole("button", { name: /审批门禁/ });
    expect(waitingBtn.querySelector(".exec-dot--confirm")).not.toBeNull();

    const activeBtn = screen.getByRole("button", { name: /架构师/ });
    expect(activeBtn).toHaveAttribute("aria-pressed", "true");
    expect(activeBtn.className).toContain("is-active");
    expect(activeBtn).toBeEnabled();

    const doneBtn = screen.getByRole("button", { name: /调研员/ });
    expect(doneBtn).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(doneBtn);
    expect(onOpenMemberTab).toHaveBeenCalledWith(members[2]);

    const pendingBtn = screen.getByRole("button", { name: /测试员/ });
    expect(pendingBtn).toBeDisabled();
    expect(pendingBtn.className).toContain("sub-card--dim");
    fireEvent.click(pendingBtn);
    expect(onOpenMemberTab).toHaveBeenCalledTimes(1);
  });

  it("renders panel-level empty state without group headers when teamMembers is empty in zh and en", () => {
    const zhView = renderSubagentPanel({
      subagents: [],
      teamMembers: [],
      locale: "zh",
    });

    expect(zhView.container.querySelectorAll(".drawer-sec-title")).toHaveLength(
      0,
    );
    expect(
      zhView.container.querySelector(".session-subagent-panel__empty"),
    ).toHaveTextContent("暂无小队成员");
    zhView.unmount();

    const enView = renderSubagentPanel({
      subagents: [],
      teamMembers: [],
      locale: "en",
    });

    expect(enView.container.querySelectorAll(".drawer-sec-title")).toHaveLength(
      0,
    );
    expect(
      enView.container.querySelector(".session-subagent-panel__empty"),
    ).toHaveTextContent("No team members yet");
  });

  it("renders failed teamMembers in 待处理 / 失败 group only with confirm status dot", () => {
    const failedMember: TeamMemberCardItem = {
      nodeId: "n-fail",
      name: "脚本检查",
      status: "failed",
      sessionId: 509,
      summary: "测试失败退出码 1",
    };

    const { container } = renderSubagentPanel({
      subagents: [],
      teamMembers: [failedMember],
    });

    expect(
      Array.from(container.querySelectorAll(".drawer-sec-title"), (el) =>
        el.textContent?.trim(),
      ),
    ).toEqual(["待处理 / 失败 (1)"]);
    expect(screen.queryByText(/正在运行/)).toBeNull();
    expect(screen.queryByText(/已完成/)).toBeNull();
    expect(screen.queryByText(/未开始 \/ 已跳过/)).toBeNull();
    expect(screen.getByText("失败")).toBeInTheDocument();
    const card = screen.getByRole("button", { name: /脚本检查/ });
    expect(card.querySelector(".exec-dot--confirm")).not.toBeNull();
  });

  it.each([
    {
      label: "only running",
      members: [
        { nodeId: "n-1", name: "架构师", status: "running", sessionId: 601 },
      ] satisfies TeamMemberCardItem[],
      expectedTitles: ["正在运行 (1)"],
      hiddenPatterns: [/待处理 \/ 失败/, /已完成/, /未开始 \/ 已跳过/],
    },
    {
      label: "only succeeded",
      members: [
        { nodeId: "n-1", name: "调研员", status: "succeeded", sessionId: 602 },
        { nodeId: "n-2", name: "审校员", status: "succeeded", sessionId: 603 },
      ] satisfies TeamMemberCardItem[],
      expectedTitles: ["已完成 (2)"],
      hiddenPatterns: [/正在运行/, /待处理 \/ 失败/, /未开始 \/ 已跳过/],
    },
    {
      label: "only pending/skipped/stale",
      members: [
        { nodeId: "n-1", name: "待办", status: "pending", sessionId: null },
        { nodeId: "n-2", name: "跳过", status: "skipped", sessionId: null },
        { nodeId: "n-3", name: "过期", status: "stale", sessionId: null },
      ] satisfies TeamMemberCardItem[],
      expectedTitles: ["未开始 / 已跳过 (3)"],
      hiddenPatterns: [/正在运行/, /待处理 \/ 失败/, /已完成/],
    },
    {
      label: "initial execution with running and pending members",
      members: [
        { nodeId: "n-1", name: "执行中", status: "running", sessionId: 604 },
        { nodeId: "n-2", name: "等待一", status: "pending", sessionId: null },
        { nodeId: "n-3", name: "等待二", status: "pending", sessionId: null },
        { nodeId: "n-4", name: "等待三", status: "pending", sessionId: null },
      ] satisfies TeamMemberCardItem[],
      expectedTitles: ["正在运行 (1)", "未开始 / 已跳过 (3)"],
      hiddenPatterns: [/待处理 \/ 失败/, /已完成/],
    },
  ])(
    "hides empty team member groups when $label",
    ({ members, expectedTitles, hiddenPatterns }) => {
      const { container } = renderSubagentPanel({
        subagents: [],
        teamMembers: members,
      });

      expect(
        Array.from(container.querySelectorAll(".drawer-sec-title"), (el) =>
          el.textContent?.trim(),
        ),
      ).toEqual(expectedTitles);
      for (const pattern of hiddenPatterns) {
        expect(screen.queryByText(pattern)).toBeNull();
      }
    },
  );

  it("defaults activeMemberSessionId to null so no team member card is highlighted when omitted", () => {
    const members: TeamMemberCardItem[] = [
      {
        nodeId: "n-run",
        name: "架构师",
        status: "running",
        sessionId: 501,
      },
      {
        nodeId: "n-done",
        name: "调研员",
        status: "succeeded",
        sessionId: 502,
      },
      {
        nodeId: "n-pending",
        name: "待分配节点",
        status: "pending",
        sessionId: null,
      },
    ];

    renderSubagentPanel({
      subagents: [],
      teamMembers: members,
    });

    const memberButtons = screen.getAllByRole("button");
    expect(memberButtons).toHaveLength(3);
    for (const button of memberButtons) {
      expect(button).toHaveAttribute("aria-pressed", "false");
      expect(button.className).not.toContain("is-active");
    }
  });
});

describe("SessionSubagentPanel timer gate", () => {
  beforeEach(() => {
    focusState.windowFocused = true;
  });

  it("省略 isActive 默认推进；isActive=false 与 windowFocused=false 停止计时，恢复 true 时立即刷新 Date.now()", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(100_000);
      const subagents: SubagentDisplayItem[] = [
        makeSubagentItem({
          subagentId: "sub-run",
          title: "侧栏计时器",
          status: "running",
          isRunning: true,
          startedAtMs: 100_000,
        }),
      ];

      const { rerender } = render(
        <I18nProvider initialLocale="zh">
          <SessionSubagentPanel subagents={subagents} />
        </I18nProvider>,
      );
      expect(screen.getByText("<1s")).toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(2_000);
      });
      expect(screen.getByText("2s")).toBeInTheDocument();

      rerender(
        <I18nProvider initialLocale="zh">
          <SessionSubagentPanel isActive={false} subagents={subagents} />
        </I18nProvider>,
      );
      act(() => {
        vi.advanceTimersByTime(4_000);
      });
      expect(screen.getByText("2s")).toBeInTheDocument();

      rerender(
        <I18nProvider initialLocale="zh">
          <SessionSubagentPanel isActive={true} subagents={subagents} />
        </I18nProvider>,
      );
      expect(screen.getByText("6s")).toBeInTheDocument();

      focusState.windowFocused = false;
      rerender(
        <I18nProvider initialLocale="zh">
          <SessionSubagentPanel isActive={true} subagents={subagents} />
        </I18nProvider>,
      );
      act(() => {
        vi.advanceTimersByTime(3_000);
      });
      expect(screen.getByText("6s")).toBeInTheDocument();

      focusState.windowFocused = true;
      rerender(
        <I18nProvider initialLocale="zh">
          <SessionSubagentPanel isActive={true} subagents={subagents} />
        </I18nProvider>,
      );
      expect(screen.getByText("9s")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("isActive=true 且 windowFocused=true 时，仅已完成子代理或传入 teamMembers 时均不注册 1s 定时器", () => {
    vi.useFakeTimers();
    const setIntervalSpy = vi.spyOn(window, "setInterval");
    try {
      vi.setSystemTime(100_000);
      const completedSubagents: SubagentDisplayItem[] = [
        makeSubagentItem({
          subagentId: "sub-done",
          title: "已完成侧栏项",
          status: "completed",
          isRunning: false,
          startedAtMs: 90_000,
          endedAtMs: 95_000,
        }),
        makeSubagentItem({
          subagentId: "sub-no-start",
          title: "缺开始时间运行项",
          status: "running",
          isRunning: true,
          startedAtMs: null,
        }),
      ];

      const { rerender } = render(
        <I18nProvider initialLocale="zh">
          <SessionSubagentPanel
            isActive={true}
            subagents={completedSubagents}
          />
        </I18nProvider>,
      );
      expect(setIntervalSpy).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);

      const runningSubagents: SubagentDisplayItem[] = [
        makeSubagentItem({
          subagentId: "sub-run-with-team",
          title: "运行中子代理",
          status: "running",
          isRunning: true,
          startedAtMs: 90_000,
        }),
      ];
      const teamMembers: TeamMemberCardItem[] = [
        {
          nodeId: "n-run",
          name: "架构师",
          status: "running",
          sessionId: 501,
        },
        {
          nodeId: "n-done",
          name: "调研员",
          status: "succeeded",
          sessionId: 502,
        },
      ];

      rerender(
        <I18nProvider initialLocale="zh">
          <SessionSubagentPanel
            isActive={true}
            subagents={runningSubagents}
            teamMembers={teamMembers}
          />
        </I18nProvider>,
      );
      expect(setIntervalSpy).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      setIntervalSpy.mockRestore();
      vi.useRealTimers();
    }
  });
});
