import { act, render, renderHook } from "@testing-library/react";
import { createElement, memo } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SubagentDisplayItem } from "../message-stream/subagent-roster";
import type { SessionSidePanelTab } from "../session-workspace/session-workspace-types";
import { useSessionSubagentsState } from "./use-session-subagents-state";

function makeSubagentItem(
  overrides: Partial<SubagentDisplayItem> = {},
): SubagentDisplayItem {
  return {
    subagentId: "sub-1",
    title: "Researcher",
    status: "running",
    isRunning: true,
    latestSummary: "s0",
    lastActivityOrder: 1,
    endedOrder: null,
    startedAtMs: 1000,
    endedAtMs: null,
    ordinal: 1,
    ...overrides,
  };
}

function renderSubagentsHook({
  currentSessionId = 1 as number | null,
  sidePanelTab = "subagent" as SessionSidePanelTab,
  hasTeamAgentsPanel = false,
  openSubagentTabForSession = vi.fn(),
} = {}) {
  return renderHook(
    (props: {
      currentSessionId: number | null;
      sidePanelTab: SessionSidePanelTab;
      hasTeamAgentsPanel: boolean;
    }) =>
      useSessionSubagentsState({
        currentSessionId: props.currentSessionId,
        activeWorkspaceTab: "session",
        sidePanelTab: props.sidePanelTab,
        openSubagentTabForSession,
        hasTeamAgentsPanel: props.hasTeamAgentsPanel,
      }),
    {
      initialProps: {
        currentSessionId,
        sidePanelTab,
        hasTeamAgentsPanel,
      },
    },
  );
}

describe("A4: useSessionSubagentsState 与 areSubagentItemsEqual", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("仅 lastActivityOrder 或 endedOrder 变化时保持 activeSubagents 引用不变且不触发下游重渲染", () => {
    let consumerRenders = 0;
    const ConsumerProbe = memo(function ConsumerProbe({
      subagents,
    }: {
      subagents: SubagentDisplayItem[];
    }) {
      consumerRenders += 1;
      return createElement("div", { "data-count": subagents.length });
    });

    let latestChangeHandler:
      | ((sessionId: number, subagents: SubagentDisplayItem[]) => void)
      | null = null;
    function Host() {
      const state = useSessionSubagentsState({
        currentSessionId: 1,
        activeWorkspaceTab: "session",
        sidePanelTab: "subagent",
        openSubagentTabForSession: vi.fn(),
      });
      latestChangeHandler = state.handleSessionSubagentsChange;
      return createElement(ConsumerProbe, { subagents: state.activeSubagents });
    }

    render(createElement(Host));
    expect(consumerRenders).toBe(1);

    const initial = [
      makeSubagentItem({ lastActivityOrder: 1, endedOrder: null }),
    ];
    act(() => {
      latestChangeHandler?.(1, initial);
    });
    expect(consumerRenders).toBe(2);

    // 仅递增 lastActivityOrder / endedOrder，其他展示字段不变 -> 零重渲染
    act(() => {
      latestChangeHandler?.(1, [
        makeSubagentItem({ lastActivityOrder: 2, endedOrder: 10 }),
      ]);
      latestChangeHandler?.(1, [
        makeSubagentItem({ lastActivityOrder: 3, endedOrder: 20 }),
      ]);
    });
    expect(consumerRenders).toBe(2);
  });

  it("数量或 subagentId 顺序变化立即同步更新", () => {
    const { result } = renderSubagentsHook();
    const a = makeSubagentItem({ subagentId: "sub-a", ordinal: 1 });
    const b = makeSubagentItem({ subagentId: "sub-b", ordinal: 2 });

    act(() => {
      result.current.handleSessionSubagentsChange(1, [a, b]);
    });
    expect(result.current.activeSubagents).toEqual([a, b]);

    // 顺序翻转 [a, b] -> [b, a]
    act(() => {
      result.current.handleSessionSubagentsChange(1, [b, a]);
    });
    expect(
      result.current.activeSubagents.map((item) => item.subagentId),
    ).toEqual(["sub-b", "sub-a"]);

    // 长度变化 [b, a] -> [b]
    act(() => {
      result.current.handleSessionSubagentsChange(1, [b]);
    });
    expect(result.current.activeSubagents).toEqual([b]);
  });

  it.each([
    {
      field: "title",
      patch: { title: "Planner" },
    },
    {
      field: "status",
      patch: { status: "ended" as const },
    },
    {
      field: "isRunning",
      patch: { isRunning: false },
    },
    {
      field: "startedAtMs",
      patch: { startedAtMs: 2500 },
    },
    {
      field: "endedAtMs",
      patch: { endedAtMs: 5000 },
    },
    {
      field: "ordinal",
      patch: { ordinal: 2 },
    },
  ])("仅 $field 变化时零延迟立即更新", ({ patch }) => {
    const { result } = renderSubagentsHook();
    const base = makeSubagentItem();

    act(() => {
      result.current.handleSessionSubagentsChange(1, [base]);
    });
    const prevRef = result.current.activeSubagents;

    const updated = makeSubagentItem(patch);
    act(() => {
      result.current.handleSessionSubagentsChange(1, [updated]);
    });

    expect(result.current.activeSubagents).not.toBe(prevRef);
    expect(result.current.activeSubagents[0]).toEqual(updated);
  });

  it("处理空数组清空、重复空数组早退、clearSubagentsForSession 存在/不存在分支、currentSessionId=null 与打开 tab 回调", () => {
    const openSubagentTabForSession = vi.fn();
    const { result, rerender } = renderSubagentsHook({
      openSubagentTabForSession,
    });

    const emptyInitial = result.current.activeSubagents;
    expect(emptyInitial).toEqual([]);
    expect(result.current.effectiveSidePanelTab).toBe("issue");

    // 首次传 []（session 1 不在列表中）保持引用不变
    act(() => {
      result.current.handleSessionSubagentsChange(1, []);
    });
    expect(result.current.activeSubagents).toBe(emptyInitial);

    // 写入条目后 sidePanelTab 维持 subagent
    act(() => {
      result.current.handleSessionSubagentsChange(1, [makeSubagentItem()]);
    });
    expect(result.current.activeSubagents).toHaveLength(1);
    expect(result.current.effectiveSidePanelTab).toBe("subagent");

    // 传入 [] 立即清空
    act(() => {
      result.current.handleSessionSubagentsChange(1, []);
    });
    expect(result.current.activeSubagents).toBe(emptyInitial);
    expect(result.current.effectiveSidePanelTab).toBe("issue");

    // 再次传 [] 早退
    act(() => {
      result.current.handleSessionSubagentsChange(1, []);
    });
    expect(result.current.activeSubagents).toBe(emptyInitial);

    // clearSubagentsForSession：不存在分支 -> 不变；存在分支 -> 清空
    act(() => {
      result.current.handleSessionSubagentsChange(1, [makeSubagentItem()]);
    });
    const populatedRef = result.current.activeSubagents;
    act(() => {
      result.current.clearSubagentsForSession(999);
    });
    expect(result.current.activeSubagents).toBe(populatedRef);

    act(() => {
      result.current.clearSubagentsForSession(1);
    });
    expect(result.current.activeSubagents).toBe(emptyInitial);

    // handleOpenSubagentTab 与 currentSessionId = null
    act(() => {
      result.current.handleOpenSubagentTab(1, "sub-1");
    });
    expect(openSubagentTabForSession).toHaveBeenCalledWith(1, "sub-1");

    rerender({
      currentSessionId: null,
      sidePanelTab: "subagent",
      hasTeamAgentsPanel: false,
    });
    expect(result.current.activeSubagents).toBe(emptyInitial);
  });

  it("仅 latestSummary 变化时按 250ms trailing 节流合并上报，支持同帧连续调用与回退取消", () => {
    vi.useFakeTimers();
    const { result } = renderSubagentsHook();

    // 同帧连续调用：首帧提交 s0 + 同帧立即追加 s1 -> s0 立即生效，s1 进入 250ms 节流
    act(() => {
      result.current.handleSessionSubagentsChange(1, [
        makeSubagentItem({ latestSummary: "s0" }),
      ]);
      result.current.handleSessionSubagentsChange(1, [
        makeSubagentItem({ latestSummary: "s1" }),
      ]);
    });
    expect(result.current.activeSubagents[0]?.latestSummary).toBe("s0");

    // 250ms 窗口内再连续更新 s2 -> s3，249ms 时仍维持 s0
    act(() => {
      vi.advanceTimersByTime(100);
      result.current.handleSessionSubagentsChange(1, [
        makeSubagentItem({ latestSummary: "s2" }),
      ]);
      vi.advanceTimersByTime(100);
      result.current.handleSessionSubagentsChange(1, [
        makeSubagentItem({ latestSummary: "s3" }),
      ]);
      vi.advanceTimersByTime(49);
    });
    expect(result.current.activeSubagents[0]?.latestSummary).toBe("s0");

    // 第 250ms 一次提交最新 s3
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current.activeSubagents[0]?.latestSummary).toBe("s3");

    // 节流窗口内 latestSummary 回退到当前已提交值 s3 -> 取消挂起 timer，不触发多余提交
    const settledRef = result.current.activeSubagents;
    act(() => {
      result.current.handleSessionSubagentsChange(1, [
        makeSubagentItem({ latestSummary: "s4" }),
      ]);
      result.current.handleSessionSubagentsChange(1, [
        makeSubagentItem({ latestSummary: "s3" }),
      ]);
      vi.advanceTimersByTime(300);
    });
    expect(result.current.activeSubagents).toBe(settledRef);
  });

  it("节流等待期间结构变化打断并取消挂起 timer，250ms 后不回退", () => {
    vi.useFakeTimers();
    const { result } = renderSubagentsHook();

    act(() => {
      result.current.handleSessionSubagentsChange(1, [
        makeSubagentItem({ latestSummary: "s0" }),
      ]);
      result.current.handleSessionSubagentsChange(1, [
        makeSubagentItem({ latestSummary: "s1" }),
      ]);
    });
    expect(result.current.activeSubagents[0]?.latestSummary).toBe("s0");

    // 100ms 时结构变化（status 改为 ended），立即交付新态并取消挂起 timer
    act(() => {
      vi.advanceTimersByTime(100);
      result.current.handleSessionSubagentsChange(1, [
        makeSubagentItem({
          status: "ended",
          isRunning: false,
          latestSummary: "done",
          endedAtMs: 3000,
        }),
      ]);
    });
    expect(result.current.activeSubagents[0]).toMatchObject({
      status: "ended",
      isRunning: false,
      latestSummary: "done",
    });

    // 再推进 300ms 绝不被旧 s1 覆盖
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(result.current.activeSubagents[0]).toMatchObject({
      status: "ended",
      latestSummary: "done",
    });
  });

  it("clearSubagentsForSession 与 unmount 清理挂起 timer 防止回魂", () => {
    vi.useFakeTimers();
    const clearTimeoutSpy = vi.spyOn(window, "clearTimeout");
    const { result, unmount } = renderSubagentsHook();

    act(() => {
      result.current.handleSessionSubagentsChange(1, [
        makeSubagentItem({ latestSummary: "s0" }),
      ]);
      result.current.handleSessionSubagentsChange(1, [
        makeSubagentItem({ latestSummary: "s1" }),
      ]);
    });

    act(() => {
      result.current.clearSubagentsForSession(1);
    });
    expect(result.current.activeSubagents).toEqual([]);

    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(result.current.activeSubagents).toEqual([]);

    // 再次创建挂起 timer 后直接 unmount，应清掉所有 timer
    act(() => {
      result.current.handleSessionSubagentsChange(1, [
        makeSubagentItem({ latestSummary: "s0" }),
      ]);
      result.current.handleSessionSubagentsChange(1, [
        makeSubagentItem({ latestSummary: "s2" }),
      ]);
    });
    const clearCallsBeforeUnmount = clearTimeoutSpy.mock.calls.length;
    unmount();
    expect(clearTimeoutSpy.mock.calls.length).toBeGreaterThan(
      clearCallsBeforeUnmount,
    );

    act(() => {
      vi.advanceTimersByTime(300);
    });
  });

  it("reuses resolveEffectiveSidePanelTab for members and subagent fallback when hasTeamAgentsPanel toggles", () => {
    const { result, rerender } = renderSubagentsHook({
      sidePanelTab: "subagent",
      hasTeamAgentsPanel: true,
    });

    // 小队无 Subagent 时，subagent 回落至 members
    expect(result.current.effectiveSidePanelTab).toBe("members");

    // 小队有 Subagent 时保持 subagent
    act(() => {
      result.current.handleSessionSubagentsChange(1, [makeSubagentItem()]);
    });
    expect(result.current.effectiveSidePanelTab).toBe("subagent");

    // members 无成员面板时回落至 issue；有成员面板时保持 members
    rerender({
      currentSessionId: 1,
      sidePanelTab: "members",
      hasTeamAgentsPanel: false,
    });
    expect(result.current.effectiveSidePanelTab).toBe("issue");

    rerender({
      currentSessionId: 1,
      sidePanelTab: "members",
      hasTeamAgentsPanel: true,
    });
    expect(result.current.effectiveSidePanelTab).toBe("members");
  });
});
