import { useSyncExternalStore } from "react";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const focusState = vi.hoisted(() => {
  let focused = true;
  const listeners = new Set<() => void>();
  return {
    get windowFocused() {
      return focused;
    },
    set windowFocused(next: boolean) {
      if (focused === next) return;
      focused = next;
      for (const listener of Array.from(listeners)) {
        listener();
      }
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot() {
      return focused;
    },
  };
});

vi.mock("../../../shared/window/use-window-focus", () => ({
  useWindowFocus: () =>
    useSyncExternalStore(
      focusState.subscribe,
      focusState.getSnapshot,
      focusState.getSnapshot,
    ),
}));

import type { MessageStreamEntry } from "./message-stream-types";
import type { SubagentDisplayItem } from "./subagent-roster";
import { SubagentActivityGroupCard } from "./subagent-activity-card";
import { groupMainStreamSubagentBlocks } from "./subagent-activity-rows";

function buildAssistantEntry(id: string, text: string): MessageStreamEntry {
  return {
    id,
    kind: "assistant_message",
    item: {
      type: "assistant_message",
      messageId: id,
      text,
    },
  };
}

function buildShellEntry(id: string): MessageStreamEntry {
  return {
    id,
    kind: "tool_call",
    item: {
      type: "tool_call",
      callId: id,
      name: "shell",
      detail: { type: "shell", command: "ls -la" },
      status: "completed",
    },
  };
}

function buildCollabEntry(
  id: string,
  receiverThreadIds: string[],
  options: {
    prompt?: string;
    status?: "running" | "completed" | "failed" | "canceled";
  } = {},
): MessageStreamEntry {
  return {
    id,
    kind: "tool_call",
    item: {
      type: "tool_call",
      callId: id,
      name: "spawn_agent",
      detail: {
        type: "collab_agent",
        prompt: options.prompt,
        receiverThreadIds,
      },
      status: options.status ?? "running",
    },
  };
}

function buildSubAgentEntry(
  id: string,
  childSessionId?: string,
  status: "running" | "completed" | "failed" | "canceled" = "running",
): MessageStreamEntry {
  return {
    id,
    kind: "tool_call",
    item: {
      type: "tool_call",
      callId: id,
      name: "Agent",
      detail: {
        type: "sub_agent",
        ...(childSessionId !== undefined ? { childSessionId } : {}),
      },
      status,
    },
  };
}

function buildDisplayItem(
  overrides: Partial<SubagentDisplayItem> & { subagentId: string },
): SubagentDisplayItem {
  return {
    title: overrides.subagentId,
    status: "running",
    isRunning: true,
    latestSummary: null,
    lastActivityOrder: 1,
    endedOrder: null,
    startedAtMs: null,
    endedAtMs: null,
    ordinal: 1,
    ...overrides,
  };
}

describe("groupMainStreamSubagentBlocks", () => {
  it("将连续的 collab_agent / sub_agent 条目聚合成紧凑分组块并保持非子智能体条目顺序", () => {
    const msg1 = buildAssistantEntry("m1", "开始任务");
    const c1 = buildCollabEntry("c1", ["thread-1"]);
    const s1 = buildSubAgentEntry("s1", "child-2");
    const shell = buildShellEntry("sh1");
    const c2 = buildCollabEntry("c2", ["thread-3"]);
    const msg2 = buildAssistantEntry("m2", "任务完成");

    const blocks = groupMainStreamSubagentBlocks([
      msg1,
      c1,
      s1,
      shell,
      c2,
      msg2,
    ]);

    expect(blocks).toHaveLength(5);
    expect(blocks[0]).toEqual({ kind: "entry", entry: msg1 });
    expect(blocks[1]).toEqual({
      kind: "subagent_group",
      id: "subagent-group:c1",
      entries: [c1, s1],
    });
    expect(blocks[2]).toEqual({ kind: "entry", entry: shell });
    expect(blocks[3]).toEqual({
      kind: "subagent_group",
      id: "subagent-group:c2",
      entries: [c2],
    });
    expect(blocks[4]).toEqual({ kind: "entry", entry: msg2 });
  });
});

describe("SubagentActivityGroupCard", () => {
  it("展开分组条目，按 sortSubagents 将运行中子智能体排在上方，并展示状态文字、agentLabel 与摘要", () => {
    const endedEntry = buildCollabEntry("c-ended", ["sub-ended"], {
      prompt: "已结束任务的提示词",
      status: "completed",
    });
    const runningEntry = buildCollabEntry("c-running", ["sub-running"], {
      prompt: "运行中任务的提示词",
      status: "running",
    });

    const subagents: SubagentDisplayItem[] = [
      buildDisplayItem({
        subagentId: "sub-ended",
        title: "已完成检查",
        status: "completed",
        isRunning: false,
        latestSummary: "测试全部通过",
        endedOrder: 10,
        lastActivityOrder: 10,
        startedAtMs: 1_000,
        endedAtMs: 6_000,
        ordinal: 1,
      }),
      buildDisplayItem({
        subagentId: "sub-running",
        title: "正在修类型",
        status: "running",
        isRunning: true,
        latestSummary: "正在检查组件接口",
        lastActivityOrder: 5,
        startedAtMs: 2_000,
        endedAtMs: null,
        ordinal: 2,
      }),
    ];

    render(
      <SubagentActivityGroupCard
        entries={[endedEntry, runningEntry]}
        subagents={subagents}
        agentLabel="Codex"
        onOpenSubagentTab={vi.fn()}
      />,
    );

    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(2);
    expect(buttons[0]).toHaveTextContent("正在修类型");
    expect(buttons[0]).toHaveTextContent("正在检查组件接口");
    expect(buttons[0]).toHaveTextContent("Codex");
    expect(buttons[1]).toHaveTextContent("已完成检查");
    expect(buttons[1]).toHaveTextContent("测试全部通过");
    expect(buttons[1]).toHaveTextContent("5s");
  });

  it("点击带 subagentId 的行触发 onOpenSubagentTab", async () => {
    const user = userEvent.setup();
    const onOpenSubagentTab = vi.fn();
    const entry = buildCollabEntry("c1", ["thread-alpha", "thread-beta"]);

    render(
      <SubagentActivityGroupCard
        entries={[entry]}
        subagents={[
          buildDisplayItem({
            subagentId: "thread-alpha",
            title: "Alpha",
            status: "running",
            isRunning: true,
            lastActivityOrder: 2,
          }),
          buildDisplayItem({
            subagentId: "thread-beta",
            title: "Beta",
            status: "completed",
            isRunning: false,
            endedOrder: 1,
          }),
        ]}
        onOpenSubagentTab={onOpenSubagentTab}
      />,
    );

    await user.click(screen.getByRole("button", { name: /Alpha/i }));
    expect(onOpenSubagentTab).toHaveBeenCalledTimes(1);
    expect(onOpenSubagentTab).toHaveBeenCalledWith("thread-alpha");
  });

  it("无 subagentId 或省略 onOpenSubagentTab 时安全降级为只读行", async () => {
    const user = userEvent.setup();
    const onOpenSubagentTab = vi.fn();
    const withoutIdEntry = buildSubAgentEntry(
      "s-no-id",
      undefined,
      "completed",
    );
    const withIdEntry = buildCollabEntry("c-with-id", ["sub-1"]);

    const { rerender } = render(
      <SubagentActivityGroupCard
        entries={[withoutIdEntry]}
        subagents={[]}
        onOpenSubagentTab={onOpenSubagentTab}
      />,
    );

    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("Agent")).toBeInTheDocument();

    rerender(
      <SubagentActivityGroupCard
        entries={[withIdEntry]}
        subagents={[
          buildDisplayItem({
            subagentId: "sub-1",
            title: "只读子智能体",
            status: "running",
            isRunning: true,
          }),
        ]}
      />,
    );

    expect(screen.queryByRole("button")).toBeNull();
    await user.click(screen.getByText("只读子智能体"));
    expect(onOpenSubagentTab).not.toHaveBeenCalled();
  });

  it("省略 activeSubagentId 默认不高亮，传入 activeSubagentId 时仅高亮对应行", () => {
    const entry = buildCollabEntry("c1", ["sub-a", "sub-b"]);
    const subagents: SubagentDisplayItem[] = [
      buildDisplayItem({
        subagentId: "sub-a",
        title: "子智能体 A",
        status: "running",
        isRunning: true,
        lastActivityOrder: 2,
      }),
      buildDisplayItem({
        subagentId: "sub-b",
        title: "子智能体 B",
        status: "running",
        isRunning: true,
        lastActivityOrder: 1,
      }),
    ];

    const { rerender } = render(
      <SubagentActivityGroupCard
        entries={[entry]}
        subagents={subagents}
        onOpenSubagentTab={vi.fn()}
      />,
    );

    for (const button of screen.getAllByRole("button")) {
      expect(button).not.toHaveClass("agents-subagent-row--selected");
    }

    rerender(
      <SubagentActivityGroupCard
        entries={[entry]}
        subagents={subagents}
        activeSubagentId="sub-b"
        onOpenSubagentTab={vi.fn()}
      />,
    );

    const btnA = screen.getByRole("button", { name: /子智能体 A/i });
    const btnB = screen.getByRole("button", { name: /子智能体 B/i });
    expect(btnA).not.toHaveClass("agents-subagent-row--selected");
    expect(btnB).toHaveClass("agents-subagent-row--selected");
  });

  it("省略 subagents 与 agentLabel 时仍能按条目打开任意带 id 的子智能体且不渲染 agent 标签", async () => {
    const user = userEvent.setup();
    const onOpenSubagentTab = vi.fn();
    const subEntry = buildSubAgentEntry(
      "s-only-entry",
      "child-only",
      "running",
    );

    const { container } = render(
      <SubagentActivityGroupCard
        entries={[subEntry]}
        onOpenSubagentTab={onOpenSubagentTab}
      />,
    );

    expect(container.querySelector(".agents-subagent-row__agent")).toBeNull();
    expect(screen.getByText("Subagent (1 running / 1)")).toBeInTheDocument();
    expect(screen.getByText("Running")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Agent/i }));
    expect(onOpenSubagentTab).toHaveBeenCalledWith("child-only");
  });
});

describe("SubagentActivityGroupCard timer gate", () => {
  beforeEach(() => {
    focusState.windowFocused = true;
  });

  it("省略 isActive 时默认每秒推进计时；isActive=false 时停止推进，恢复 true 时立即刷新 Date.now()", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(10_000);
      const entry = buildCollabEntry("c-timer", ["sub-timer"]);
      const subagents: SubagentDisplayItem[] = [
        buildDisplayItem({
          subagentId: "sub-timer",
          title: "计时器子代理",
          status: "running",
          isRunning: true,
          startedAtMs: 10_000,
        }),
      ];

      const { rerender } = render(
        <SubagentActivityGroupCard entries={[entry]} subagents={subagents} />,
      );
      expect(screen.getByText("<1s")).toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(2_000);
      });
      expect(screen.getByText("2s")).toBeInTheDocument();

      rerender(
        <SubagentActivityGroupCard
          entries={[entry]}
          subagents={subagents}
          isActive={false}
        />,
      );
      act(() => {
        vi.advanceTimersByTime(5_000);
      });
      expect(screen.getByText("2s")).toBeInTheDocument();

      rerender(
        <SubagentActivityGroupCard
          entries={[entry]}
          subagents={subagents}
          isActive={true}
        />,
      );
      expect(screen.getByText("7s")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("windowFocused=false 时停止计时，恢复 true 时立即刷新 Date.now()", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(20_000);
      const entry = buildCollabEntry("c-focus", ["sub-focus"]);
      const subagents: SubagentDisplayItem[] = [
        buildDisplayItem({
          subagentId: "sub-focus",
          title: "失焦测试子代理",
          status: "running",
          isRunning: true,
          startedAtMs: 20_000,
        }),
      ];

      focusState.windowFocused = false;
      const { rerender } = render(
        <SubagentActivityGroupCard entries={[entry]} subagents={subagents} />,
      );
      expect(screen.getByText("<1s")).toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(4_000);
      });
      expect(screen.getByText("<1s")).toBeInTheDocument();

      act(() => {
        focusState.windowFocused = true;
      });
      rerender(
        <SubagentActivityGroupCard entries={[entry]} subagents={subagents} />,
      );
      expect(screen.getByText("4s")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("isActive=true 且 windowFocused=true 时，仅已完成或缺少 startedAtMs 的子代理不注册 1s 定时器", () => {
    vi.useFakeTimers();
    const setIntervalSpy = vi.spyOn(window, "setInterval");
    try {
      vi.setSystemTime(30_000);
      const completedEntry = buildCollabEntry("c-done", ["sub-done"], {
        status: "completed",
      });
      const completedSubagents: SubagentDisplayItem[] = [
        buildDisplayItem({
          subagentId: "sub-done",
          title: "已完成子代理",
          status: "completed",
          isRunning: false,
          startedAtMs: 20_000,
          endedAtMs: 25_000,
        }),
      ];

      const { rerender } = render(
        <SubagentActivityGroupCard
          entries={[completedEntry]}
          isActive={true}
          subagents={completedSubagents}
        />,
      );
      expect(setIntervalSpy).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);

      const runningNoStartEntry = buildCollabEntry("c-no-start", [
        "sub-no-start",
      ]);
      const runningNoStartSubagents: SubagentDisplayItem[] = [
        buildDisplayItem({
          subagentId: "sub-no-start",
          title: "无开始时间子代理",
          status: "running",
          isRunning: true,
          startedAtMs: null,
        }),
      ];

      rerender(
        <SubagentActivityGroupCard
          entries={[runningNoStartEntry]}
          isActive={true}
          subagents={runningNoStartSubagents}
        />,
      );
      expect(setIntervalSpy).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      setIntervalSpy.mockRestore();
      vi.useRealTimers();
    }
  });
});
