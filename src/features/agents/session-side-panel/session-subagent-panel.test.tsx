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
  onOpenSubagentTab?: (subagentId: string) => void;
  teamMembers?: readonly TeamMemberCardItem[];
  activeMemberSessionId?: number | null;
  onOpenMemberTab?: (member: TeamMemberCardItem) => void;
}) {
  return render(
    <I18nProvider initialLocale="zh">
      <SessionSubagentPanel {...props} />
    </I18nProvider>,
  );
}

describe("SessionSubagentPanel", () => {
  it("renders sorted subagent list with running first and ended last", () => {
    const subagents: SubagentDisplayItem[] = [
      makeSubagentItem({
        subagentId: "sub-running",
        title: "Codebase Explorer",
        status: "running",
        isRunning: true,
        latestSummary: "正在扫描路由文件",
        startedAtMs: 1_000,
        endedAtMs: 6_000,
      }),
      makeSubagentItem({
        subagentId: "sub-waiting",
        title: "Review Waiter",
        status: "waiting",
        isRunning: false,
        latestSummary: "等待主会话确认",
      }),
      makeSubagentItem({
        subagentId: "sub-ended",
        title: "Test Verifier",
        status: "completed",
        isRunning: false,
        latestSummary: "全部测试通过",
        startedAtMs: 1_000,
        endedAtMs: 13_000,
      }),
    ];

    const { container } = renderSubagentPanel({ subagents });

    expect(
      screen.queryByText(
        "主会话只展示主 Agent 消息流；点击任意 Subagent 在上方新开独立 Tab 查看完整过程。",
      ),
    ).toBeNull();
    expect(container.querySelector(".session-subagent-panel__hint")).toBeNull();

    const buttons = screen.getAllByRole("button");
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

  it("groups subagents into running and completed sections with counts, start time, and duration", () => {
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

    renderSubagentPanel({ subagents });

    expect(screen.getByText("正在运行 (1)")).toBeInTheDocument();
    expect(screen.getByText("已完成 (2)")).toBeInTheDocument();
    expect(screen.getAllByText(/开始 /)).toHaveLength(2);
    expect(screen.getByText("12s")).toBeInTheDocument();
  });

  it("renders empty group hints when either running or completed subagents group is empty", () => {
    const { rerender } = renderSubagentPanel({
      subagents: [
        makeSubagentItem({
          subagentId: "sub-only-done",
          title: "Done Only",
          status: "completed",
          isRunning: false,
        }),
      ],
    });

    expect(screen.getByText("正在运行 (0)")).toBeInTheDocument();
    expect(screen.getByText("暂无运行中 Subagent")).toBeInTheDocument();
    expect(screen.getByText("已完成 (1)")).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="zh">
        <SessionSubagentPanel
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

    expect(screen.getByText("正在运行 (1)")).toBeInTheDocument();
    expect(screen.getByText("已完成 (0)")).toBeInTheDocument();
    expect(screen.getByText("暂无已完成 Subagent")).toBeInTheDocument();
  });

  it("renders teamMembers in three layers, shows startedAt/duration, highlights activeMemberSessionId, and disables cards without sessionId", () => {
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
    ];

    renderSubagentPanel({
      subagents: [],
      teamMembers: members,
      activeMemberSessionId: 501,
      onOpenMemberTab,
    });

    expect(screen.getByText("正在运行 (2)")).toBeInTheDocument();
    expect(screen.getByText("已完成 (1)")).toBeInTheDocument();
    expect(screen.getByText("未开始 / 已跳过 (3)")).toBeInTheDocument();
    expect(screen.getByText("开始 14:10")).toBeInTheDocument();
    expect(screen.getByText("2m 15s")).toBeInTheDocument();
    expect(screen.getByText("45s")).toBeInTheDocument();
    expect(screen.getByText("开始 14:00")).toBeInTheDocument();
    expect(screen.getByText("拆解模块边界")).toBeInTheDocument();
    expect(screen.getByText("待确认")).toBeInTheDocument();
    expect(screen.getByText("已跳过")).toBeInTheDocument();
    expect(screen.getByText("已过期")).toBeInTheDocument();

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

  it("handles empty active/completed teamMembers groups and omits pending section when none exist", () => {
    renderSubagentPanel({
      subagents: [],
      teamMembers: [],
    });

    expect(screen.getByText("正在运行 (0)")).toBeInTheDocument();
    expect(screen.getByText("当前无运行中成员")).toBeInTheDocument();
    expect(screen.getByText("已完成 (0)")).toBeInTheDocument();
    expect(screen.getByText("暂无已完成成员")).toBeInTheDocument();
    expect(screen.queryByText(/待处理 \/ 失败/)).toBeNull();
    expect(screen.queryByText(/未开始 \/ 已跳过/)).toBeNull();
  });

  it("renders failed teamMembers in 待处理 / 失败 group with confirm status dot", () => {
    const failedMember: TeamMemberCardItem = {
      nodeId: "n-fail",
      name: "脚本检查",
      status: "failed",
      sessionId: 509,
      summary: "测试失败退出码 1",
    };

    renderSubagentPanel({
      subagents: [],
      teamMembers: [failedMember],
    });

    expect(screen.getByText("待处理 / 失败 (1)")).toBeInTheDocument();
    expect(screen.getByText("失败")).toBeInTheDocument();
    const card = screen.getByRole("button", { name: /脚本检查/ });
    expect(card.querySelector(".exec-dot--confirm")).not.toBeNull();
  });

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
    ];

    renderSubagentPanel({
      subagents: [],
      teamMembers: members,
    });

    const memberButtons = screen.getAllByRole("button");
    expect(memberButtons).toHaveLength(2);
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
