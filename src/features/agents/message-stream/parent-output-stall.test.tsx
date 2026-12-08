import { act, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AgentMessageStreamView } from "./agent-message-stream";
import {
  PARENT_OUTPUT_STALL_MS,
  parentActivityKey,
  useParentOutputStalled,
} from "./parent-output-stall";
import type {
  MessageStreamEntry,
  MessageStreamState,
} from "./message-stream-types";

function userEntry(id: string): MessageStreamEntry {
  return {
    id,
    kind: "user_message",
    item: { type: "user_message", text: id, messageId: id },
  };
}

function assistantEntry(
  id: string,
  text: string,
  subagentId?: string,
): MessageStreamEntry {
  return {
    id,
    kind: "assistant_message",
    item: { type: "assistant_message", text, messageId: id, subagentId },
  };
}

function shellEntry(
  id: string,
  status: "running" | "completed",
  output = "",
  subagentId?: string,
): MessageStreamEntry {
  return {
    id,
    kind: "tool_call",
    item: {
      type: "tool_call",
      callId: id,
      name: "shell",
      status,
      detail: { type: "shell", command: "pnpm test", output },
      subagentId,
    },
  };
}

function reasoningEntry(
  id: string,
  text: string,
  durationMs?: number,
  subagentId?: string,
): MessageStreamEntry {
  return {
    id,
    kind: "reasoning",
    item: { type: "reasoning", text, durationMs, subagentId },
  };
}

function turnBoundaryEntry(id: string): MessageStreamEntry {
  return {
    id,
    kind: "turn_boundary",
    item: { type: "compaction", status: "completed" },
  };
}

function runningState(entries: MessageStreamEntry[]): MessageStreamState {
  return {
    entries,
    turnStatus: "running",
    usage: null,
    pendingPermissions: [],
    mode: null,
    model: null,
    effort: null,
    lastSeq: null,
    lastError: null,
    turnInterrupted: false,
    interruptedStopReason: null,
    subagentInterrupted: false,
    subagents: [],
    isInitialized: true,
    expandedEntryIds: [],
    entryLoadErrors: {},
    unclaimedUserEchoId: null,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("parentActivityKey", () => {
  it("停滞超时常量为 5 分钟", () => {
    expect(PARENT_OUTPUT_STALL_MS).toBe(5 * 60 * 1000);
  });

  it("子智能体的正文、推理和工具输出同样刷新活动标记", () => {
    const before = [userEntry("u1"), shellEntry("call-1", "running")];
    const withChildAssistant = [
      ...before,
      assistantEntry("child", "子线程还在写", "thr_child"),
    ];
    const withChildReasoning = [
      ...before,
      reasoningEntry("r-child", "子推理", undefined, "thr_child"),
    ];
    const withChildReasoningDuration = [
      ...before,
      reasoningEntry("r-child", "子推理", 320, "thr_child"),
    ];
    const withChildTool = [
      ...before,
      shellEntry("child-call", "completed", "done", "thr_child"),
    ];
    expect(parentActivityKey(withChildAssistant)).not.toBe(
      parentActivityKey(before),
    );
    expect(parentActivityKey(withChildReasoning)).not.toBe(
      parentActivityKey(before),
    );
    expect(parentActivityKey(withChildReasoningDuration)).not.toBe(
      parentActivityKey(withChildReasoning),
    );
    expect(parentActivityKey(withChildTool)).not.toBe(
      parentActivityKey(before),
    );
  });

  it("父会话新正文、工具状态、用户消息与 turn_boundary 会改变活动标记，历史轮次变更不影响当前轮次", () => {
    const base = [userEntry("u1")];
    const withAssistant = [...base, assistantEntry("a1", "先看")];
    const longer = [...base, assistantEntry("a1", "先看规格")];
    const completed = [...base, shellEntry("call-1", "completed", "ok")];
    const nextUser = [...completed, userEntry("u2")];
    const nextBoundary = [...nextUser, turnBoundaryEntry("turn:t2")];
    expect(parentActivityKey(withAssistant)).not.toBe(parentActivityKey(base));
    expect(parentActivityKey(longer)).not.toBe(
      parentActivityKey(withAssistant),
    );
    expect(parentActivityKey(completed)).not.toBe(parentActivityKey(base));
    expect(parentActivityKey(nextUser)).not.toBe(parentActivityKey(completed));
    expect(parentActivityKey(nextBoundary)).not.toBe(
      parentActivityKey(nextUser),
    );

    const oldTurnMutated = [
      userEntry("u1"),
      assistantEntry("a1", "历史轮次冷折叠变化长度翻倍"),
      userEntry("u2"),
      turnBoundaryEntry("turn:t2"),
      assistantEntry("a2", "本轮输出"),
    ];
    const currentBaseline = [
      userEntry("u1"),
      assistantEntry("a1", "旧长度"),
      userEntry("u2"),
      turnBoundaryEntry("turn:t2"),
      assistantEntry("a2", "本轮输出"),
    ];
    expect(parentActivityKey(oldTurnMutated)).toBe(
      parentActivityKey(currentBaseline),
    );
    expect(
      parentActivityKey([assistantEntry("no-boundary", "无边界输出")]),
    ).not.toBe(parentActivityKey([]));
  });

  it("并发工具原地更新非末尾条目时同样改变活动标记", () => {
    const before = [
      userEntry("u1"),
      shellEntry("call-early", "running", "step 1"),
      shellEntry("call-tail", "running", "tail"),
    ];
    const earlyOutputGrew = [
      userEntry("u1"),
      shellEntry("call-early", "running", "step 1 + step 2"),
      shellEntry("call-tail", "running", "tail"),
    ];
    const earlyCompleted = [
      userEntry("u1"),
      shellEntry("call-early", "completed", "step 1"),
      shellEntry("call-tail", "running", "tail"),
    ];
    expect(parentActivityKey(earlyOutputGrew)).not.toBe(
      parentActivityKey(before),
    );
    expect(parentActivityKey(earlyCompleted)).not.toBe(
      parentActivityKey(before),
    );
  });

  it("忽略非产出条目并覆盖所有工具详情变体的大小计算", () => {
    const base = [userEntry("u1")];
    const withNonOutput: MessageStreamEntry[] = [
      ...base,
      {
        id: "err-1",
        kind: "error",
        item: { type: "error", message: "boom" },
      },
      {
        id: "cmp-1",
        kind: "compaction",
        item: { type: "compaction", status: "completed", subagentId: "s1" },
      },
    ];
    expect(parentActivityKey(withNonOutput)).toBe(parentActivityKey(base));

    const detailEntries: MessageStreamEntry[] = [
      {
        id: "d-shell-empty",
        kind: "tool_call",
        item: {
          type: "tool_call",
          callId: "d-shell-empty",
          name: "shell",
          status: "running",
          detail: { type: "shell", command: "ls" },
        },
      },
      {
        id: "d-read-empty",
        kind: "tool_call",
        item: {
          type: "tool_call",
          callId: "d-read-empty",
          name: "read",
          status: "running",
          detail: { type: "read", path: "a.ts" },
        },
      },
      {
        id: "d-read-full",
        kind: "tool_call",
        item: {
          type: "tool_call",
          callId: "d-read-full",
          name: "read",
          status: "completed",
          detail: { type: "read", path: "a.ts", content: "body" },
        },
      },
      {
        id: "d-edit-empty",
        kind: "tool_call",
        item: {
          type: "tool_call",
          callId: "d-edit-empty",
          name: "edit",
          status: "running",
          detail: { type: "edit", path: "a.ts" },
        },
      },
      {
        id: "d-edit-full",
        kind: "tool_call",
        item: {
          type: "tool_call",
          callId: "d-edit-full",
          name: "edit",
          status: "completed",
          detail: { type: "edit", path: "a.ts", diff: "+line" },
        },
      },
      {
        id: "d-write-empty",
        kind: "tool_call",
        item: {
          type: "tool_call",
          callId: "d-write-empty",
          name: "write",
          status: "running",
          detail: { type: "write", path: "b.ts" },
        },
      },
      {
        id: "d-write-full",
        kind: "tool_call",
        item: {
          type: "tool_call",
          callId: "d-write-full",
          name: "write",
          status: "completed",
          detail: { type: "write", path: "b.ts", content: "export {}" },
        },
      },
      {
        id: "d-search",
        kind: "tool_call",
        item: {
          type: "tool_call",
          callId: "d-search",
          name: "search",
          status: "completed",
          detail: {
            type: "search",
            query: "foo",
            mode: "files_with_matches",
            matches: ["a.ts", "b.ts"],
          },
        },
      },
      {
        id: "d-plan",
        kind: "tool_call",
        item: {
          type: "tool_call",
          callId: "d-plan",
          name: "plan",
          status: "completed",
          detail: { type: "plan", text: "step 1" },
        },
      },
      {
        id: "d-collab-empty",
        kind: "tool_call",
        item: {
          type: "tool_call",
          callId: "d-collab-empty",
          name: "invoke_subagent",
          status: "running",
          detail: { type: "collab_agent", receiverThreadIds: [] },
        },
      },
      {
        id: "d-collab-full",
        kind: "tool_call",
        item: {
          type: "tool_call",
          callId: "d-collab-full",
          name: "invoke_subagent",
          status: "completed",
          detail: {
            type: "collab_agent",
            prompt: "worker",
            receiverThreadIds: ["thr-1"],
          },
        },
      },
      {
        id: "d-sub-empty",
        kind: "tool_call",
        item: {
          type: "tool_call",
          callId: "d-sub-empty",
          name: "sub_agent",
          status: "running",
          detail: { type: "sub_agent" },
        },
      },
      {
        id: "d-sub-full",
        kind: "tool_call",
        item: {
          type: "tool_call",
          callId: "d-sub-full",
          name: "sub_agent",
          status: "completed",
          detail: { type: "sub_agent", childSessionId: "child-1" },
        },
      },
      {
        id: "d-unknown-empty",
        kind: "tool_call",
        item: {
          type: "tool_call",
          callId: "d-unknown-empty",
          name: "custom",
          status: "running",
          detail: { type: "unknown" },
        },
      },
      {
        id: "d-unknown-full",
        kind: "tool_call",
        item: {
          type: "tool_call",
          callId: "d-unknown-full",
          name: "custom",
          status: "completed",
          detail: { type: "unknown", rawInput: "in", rawOutput: "out" },
        },
      },
    ];
    for (const entry of detailEntries) {
      expect(parentActivityKey([...base, entry])).not.toBe(
        parentActivityKey(base),
      );
    }
    expect(parentActivityKey([...base, detailEntries[2]])).not.toBe(
      parentActivityKey([...base, detailEntries[1]]),
    );
    expect(parentActivityKey([...base, detailEntries[4]])).not.toBe(
      parentActivityKey([...base, detailEntries[3]]),
    );
    expect(parentActivityKey([...base, detailEntries[6]])).not.toBe(
      parentActivityKey([...base, detailEntries[5]]),
    );
    expect(parentActivityKey([...base, detailEntries[10]])).not.toBe(
      parentActivityKey([...base, detailEntries[9]]),
    );
    expect(parentActivityKey([...base, detailEntries[12]])).not.toBe(
      parentActivityKey([...base, detailEntries[11]]),
    );
    expect(parentActivityKey([...base, detailEntries[14]])).not.toBe(
      parentActivityKey([...base, detailEntries[13]]),
    );
  });
});

describe("useParentOutputStalled", () => {
  it("连续 5 分钟无新输出才算停滞，子智能体输出会重置计时并解除停滞", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-28T16:01:50Z"));
    const entries = [userEntry("u1"), shellEntry("call-1", "completed")];
    const hook = renderHook(
      ({ items, active }) => useParentOutputStalled(items, active),
      { initialProps: { items: entries, active: true } },
    );
    expect(hook.result.current).toBe(false);

    act(() => {
      vi.advanceTimersByTime(4 * 60 * 1000);
    });
    expect(hook.result.current).toBe(false);

    // 第 4 分钟子智能体产出新输出，重新开始 5 分钟计时
    const withChild = [
      ...entries,
      assistantEntry("child-1", "正在写入代码", "thr_child"),
    ];
    hook.rerender({ items: withChild, active: true });
    act(() => {
      vi.advanceTimersByTime(4 * 60 * 1000);
    });
    expect(hook.result.current).toBe(false);

    act(() => {
      vi.advanceTimersByTime(60 * 1000 - 1);
    });
    expect(hook.result.current).toBe(false);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(hook.result.current).toBe(true);

    // 停滞后相同内容重渲染仍保持停滞（覆盖 stalledForKey === activityKey 分支）
    hook.rerender({ items: withChild, active: true });
    expect(hook.result.current).toBe(true);

    // 停滞后收到子智能体新输出会立即恢复非停滞
    hook.rerender({
      items: [
        ...withChild,
        assistantEntry("child-2", "子智能体恢复输出", "thr_child"),
      ],
      active: true,
    });
    expect(hook.result.current).toBe(false);

    // 再次满 5 分钟停滞，期间关闭再重新激活应重新计时而非直接沿用停滞状态
    act(() => {
      vi.advanceTimersByTime(PARENT_OUTPUT_STALL_MS);
    });
    expect(hook.result.current).toBe(true);

    hook.rerender({ items: withChild, active: false });
    expect(hook.result.current).toBe(false);

    hook.rerender({ items: withChild, active: true });
    expect(hook.result.current).toBe(false);
    act(() => {
      vi.advanceTimersByTime(PARENT_OUTPUT_STALL_MS - 1);
    });
    expect(hook.result.current).toBe(false);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(hook.result.current).toBe(true);
  });
});

describe("AgentMessageStreamView parent output stall", () => {
  it("把正在思考换成超过 5 分钟没有新输出", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-28T16:01:50Z"));
    render(
      <AgentMessageStreamView
        sessionFileLinks={undefined}
        agentType="grok"
        isTurnRunning
        state={runningState([userEntry("u1")])}
      />,
    );
    expect(screen.getByText("Thinking...")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(4 * 60 * 1000);
    });
    expect(screen.getByText("Thinking...")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(60 * 1000);
    });
    expect(screen.getByText("No new output for 5 minutes")).toBeInTheDocument();
    expect(screen.queryByText("Thinking...")).not.toBeInTheDocument();
  });

  it("省略 activityEntries 时仅跟踪当前 state.entries，不受 sourceEntries 中其他子智能体输出影响", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-28T16:01:50Z"));
    const ownEntries = [assistantEntry("sub-a1", "自身输出", "sub-alpha")];
    const { rerender } = render(
      <AgentMessageStreamView
        sessionFileLinks={undefined}
        agentType="codex"
        isTurnRunning
        sourceEntries={ownEntries}
        state={runningState(ownEntries)}
      />,
    );

    act(() => {
      vi.advanceTimersByTime(4 * 60 * 1000);
    });
    rerender(
      <AgentMessageStreamView
        sessionFileLinks={undefined}
        agentType="codex"
        isTurnRunning
        sourceEntries={[
          ...ownEntries,
          assistantEntry("other-sub", "无关子智能体输出", "sub-beta"),
        ]}
        state={runningState(ownEntries)}
      />,
    );

    act(() => {
      vi.advanceTimersByTime(60 * 1000);
    });
    expect(screen.getByText("No new output for 5 minutes")).toBeInTheDocument();
  });

  it("显式传入 activityEntries 时依据其更新重置 5 分钟计时", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-28T16:01:50Z"));
    const mainEntries = [userEntry("u1"), assistantEntry("m1", "等待子代理")];
    const { rerender } = render(
      <AgentMessageStreamView
        sessionFileLinks={undefined}
        agentType="codex"
        isTurnRunning
        sourceEntries={mainEntries}
        activityEntries={mainEntries}
        state={runningState(mainEntries)}
      />,
    );

    act(() => {
      vi.advanceTimersByTime(4 * 60 * 1000);
    });
    const fullEntriesWithSub = [
      ...mainEntries,
      assistantEntry("sub-1", "子代理输出", "sub-alpha"),
    ];
    rerender(
      <AgentMessageStreamView
        sessionFileLinks={undefined}
        agentType="codex"
        isTurnRunning
        sourceEntries={fullEntriesWithSub}
        activityEntries={fullEntriesWithSub}
        state={runningState(mainEntries)}
      />,
    );

    act(() => {
      vi.advanceTimersByTime(4 * 60 * 1000);
    });
    expect(screen.getByText("Thinking...")).toBeInTheDocument();
    expect(
      screen.queryByText("No new output for 5 minutes"),
    ).not.toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(60 * 1000);
    });
    expect(screen.getByText("No new output for 5 minutes")).toBeInTheDocument();
  });
});
