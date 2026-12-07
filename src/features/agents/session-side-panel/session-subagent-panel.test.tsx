import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { SubagentDisplayItem } from "../message-stream/subagent-roster";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { SessionSubagentPanel } from "./session-subagent-panel";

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
});
