import { describe, expect, it } from "vitest";

import type {
  AgentStreamEvent,
  AgentTimelineItem,
  TimelineHistoryItem,
} from "../agent-stream-types";
import { appendLaterHistoryEntries } from "./message-stream-append";
import {
  FOLD_HOT_TOOL_CALL_LIMIT,
  foldColdCollapsibleEntries,
} from "./message-stream-fold";
import {
  MAX_SESSION_WINDOW_ENTRIES,
  RUNTIME_REASONING_COMPACT_THRESHOLD_BYTES,
} from "./message-stream-memory";
import {
  createInitialState,
  messageStreamReducer,
} from "./message-stream-reducer";
import type {
  MessageStreamEntry,
  MessageStreamState,
} from "./message-stream-types";

type QueuedEv = {
  event: AgentStreamEvent;
  logOffset?: number;
  replayed?: boolean;
};

const msg = (
  messageId: string,
  text: string,
  logOffset: number,
  extra?: { turnId?: string; subagentId?: string },
): TimelineHistoryItem => ({
  logOffset,
  ...(extra?.turnId ? { turnId: extra.turnId } : {}),
  item: {
    type: "assistant_message",
    messageId,
    text,
    ...(extra?.subagentId ? { subagentId: extra.subagentId } : {}),
  },
});

const toolHist = (
  callId: string,
  status: "running" | "completed" | "failed",
  logOffset: number,
  output?: string,
  turnId = "t1",
): TimelineHistoryItem => ({
  logOffset,
  turnId,
  item: {
    type: "tool_call",
    callId,
    name: "bash",
    status,
    detail: {
      type: "shell",
      command: `echo ${callId}`,
      ...(output !== undefined ? { output } : {}),
    },
  },
});

const toolEntry = (
  callId: string,
  status: "running" | "completed",
  logOffset: number,
  output: string,
): MessageStreamEntry => ({
  id: callId,
  kind: "tool_call",
  logOffset,
  item: {
    type: "tool_call",
    callId,
    name: "bash",
    status,
    detail: { type: "shell", command: `cmd ${callId}`, output },
  },
});

const tlEv = (
  item: AgentTimelineItem,
  seq: number,
  logOffset?: number,
  timestamp = 1000,
): QueuedEv => ({
  ...(logOffset !== undefined ? { logOffset } : {}),
  event: { type: "timeline", seq, timestamp, item },
});

const deltaEv = (
  messageId: string,
  delta: string,
  baseUtf16Len: number,
  opts?: { subagentId?: string; logOffset?: number; replayed?: boolean },
): QueuedEv => ({
  ...(opts?.logOffset !== undefined ? { logOffset: opts.logOffset } : {}),
  ...(opts?.replayed ? { replayed: true } : {}),
  event: {
    type: "timeline_delta",
    kind: "assistant_message",
    messageId,
    delta,
    baseUtf16Len,
    ...(opts?.subagentId !== undefined ? { subagentId: opts.subagentId } : {}),
  },
});

const h = (
  item: AgentTimelineItem,
  logOffset?: number,
  turnId?: string,
): TimelineHistoryItem => ({
  ...(logOffset !== undefined ? { logOffset } : {}),
  ...(turnId ? { turnId } : {}),
  item,
});

const batch = (state: MessageStreamState, events: QueuedEv[]) =>
  messageStreamReducer(state, { type: "EVENT_BATCH", events });

const turnStartEv = (turnId: string): QueuedEv => ({
  event: { type: "turn_started", turnId },
});
const turnDoneEv = (turnId: string, stopReason?: string | null): QueuedEv => ({
  event: {
    type: "turn_completed",
    turnId,
    usage: null,
    ...(stopReason !== undefined ? { stopReason } : {}),
  },
});
const turnFailEv = (turnId: string, error: string): QueuedEv => ({
  event: { type: "turn_failed", turnId, error },
});
const turnCancelEv = (turnId: string, reason: string): QueuedEv => ({
  event: { type: "turn_canceled", turnId, reason },
});

const shellOut = (entry: MessageStreamEntry): string | undefined =>
  entry.item.type === "tool_call" && entry.item.detail.type === "shell"
    ? entry.item.detail.output
    : undefined;

const toolStatus = (entry: MessageStreamEntry | undefined) =>
  entry?.item.type === "tool_call" ? entry.item.status : null;

const msgText = (entry: MessageStreamEntry | undefined) =>
  entry?.item.type === "assistant_message" ? entry.item.text : "";

describe("foldColdCollapsibleEntries 单 Turn 40 条已完成工具热区", () => {
  it("导出 FOLD_HOT_TOOL_CALL_LIMIT = 40", () => {
    expect(FOLD_HOT_TOOL_CALL_LIMIT).toBe(40);
  });

  it("单 Turn 内超出最近 40 条已完成 tool_call 剥离正文并保留 logOffset，running 与展开项保留正文", () => {
    const entries: MessageStreamEntry[] = [
      toolEntry("run-old", "running", 10, "live-output"),
      ...Array.from({ length: 45 }, (_, i) =>
        toolEntry(`done-${i}`, "completed", (i + 1) * 100, `out-${i}`),
      ),
    ];
    const folded = foldColdCollapsibleEntries(entries, new Set(["done-0"]));
    expect(shellOut(folded[0])).toBe("live-output");
    expect(shellOut(folded[1])).toBe("out-0");
    for (let i = 1; i <= 4; i += 1) {
      expect(folded[1 + i].logOffset).toBe((i + 1) * 100);
      expect(shellOut(folded[1 + i])).toBeUndefined();
    }
    for (let i = 5; i < 45; i += 1) {
      expect(shellOut(folded[1 + i])).toBe(`out-${i}`);
    }
  });

  it("跨 turn_boundary 重置单 Turn 计数，非 tool_call 不计入工具配额，超 50 Turn 仍折叠", () => {
    const turns: MessageStreamEntry[] = [];
    for (let t = 0; t < 51; t += 1) {
      turns.push({
        id: `turn:t-${t}`,
        kind: "turn_boundary",
        item: { type: "compaction", status: "completed" },
      });
      turns.push(toolEntry(`t-tool-${t}`, "completed", t * 10 + 1, `b-${t}`));
    }
    const foldedTurns = foldColdCollapsibleEntries(turns, new Set());
    expect(shellOut(foldedTurns[1])).toBeUndefined();
    expect(shellOut(foldedTurns[3])).toBe("b-1");

    const mixed: MessageStreamEntry[] = [
      toolEntry("single-tool", "completed", 10, "keep-me"),
      ...Array.from({ length: 45 }, (_, i) => ({
        id: `msg-${i}`,
        kind: "assistant_message" as const,
        item: { type: "assistant_message" as const, text: `m-${i}` },
      })),
    ];
    expect(shellOut(foldColdCollapsibleEntries(mixed, new Set())[0])).toBe(
      "keep-me",
    );
  });
});

describe("双向滑动窗口 reducer 与 appendLaterHistoryEntries", () => {
  it("HYDRATE 与 LOAD_LATER_* / JUMP_TO_LATEST_START 维护双向字段与估算内存", () => {
    const initial = messageStreamReducer(createInitialState(), {
      type: "HYDRATE",
      viewScope: "main",
      subagentId: null,
      readOnly: false,
      hasEarlier: true,
      windowStartOffset: 1000,
      hasLater: true,
      windowEndOffset: 2000,
      logSizeBytes: 5000,
      reasoningOmitted: true,
      subagentSummaries: [
        {
          subagentId: "sub-1",
          status: "running",
          latestSummary: "bash: ls",
          startedAtMs: 100,
          lastActivityOrder: 3,
        },
      ],
      items: [msg("m1", "hello", 1500, { turnId: "t1" })],
    });
    expect(initial.viewScope).toBe("main");
    expect(initial.hasEarlierHistory).toBe(true);
    expect(initial.earliestLogOffset).toBe(1000);
    expect(initial.hasLaterHistory).toBe(true);
    expect(initial.latestLogOffset).toBe(2000);
    expect(initial.logSizeBytes).toBe(5000);
    expect(initial.reasoningOmitted).toBe(true);
    expect(initial.estimatedMemoryBytes).toBeGreaterThan(0);
    expect(initial.subagents[0]).toMatchObject({
      id: "sub-1",
      latestSummary: "bash: ls",
      status: "running",
    });

    const loading = messageStreamReducer(initial, { type: "LOAD_LATER_START" });
    expect(loading.isLoadingLater).toBe(true);
    expect(loading.loadLaterError).toBeNull();
    const failed = messageStreamReducer(loading, {
      type: "LOAD_LATER_FAILED",
      error: "boom",
    });
    expect(failed.isLoadingLater).toBe(false);
    expect(failed.loadLaterError).toBe("boom");
    const jumping = messageStreamReducer(failed, {
      type: "JUMP_TO_LATEST_START",
    });
    expect(jumping.isLoadingLater).toBe(true);
    expect(jumping.loadLaterError).toBeNull();
  });

  it("PREPEND_HISTORY 超 300 条触发 trim_tail 并置 hasLaterHistory = true 与更新 latestLogOffset", () => {
    const base = messageStreamReducer(createInitialState(), {
      type: "HYDRATE",
      hasEarlier: true,
      windowStartOffset: 20000,
      items: Array.from({ length: 180 }, (_, i) =>
        msg(`new-${i}`, `new-${i}`, 20000 + i * 10, { turnId: "t2" }),
      ),
    });
    const next = messageStreamReducer(base, {
      type: "PREPEND_HISTORY",
      hasEarlier: true,
      windowStartOffset: 1000,
      items: Array.from({ length: 150 }, (_, i) =>
        msg(`old-${i}`, `old-${i}`, 1000 + i * 10, { turnId: "t1" }),
      ),
    });
    expect(next.entries).toHaveLength(MAX_SESSION_WINDOW_ENTRIES);
    expect(next.hasLaterHistory).toBe(true);
    expect(next.latestLogOffset).toBeGreaterThanOrEqual(20000);
    expect(next.latestLogOffset).toBeLessThan(20000 + 179 * 10);
    expect(next.estimatedMemoryBytes).toBeGreaterThan(0);
  });

  it("APPEND_HISTORY 按 callId/messageId/logOffset 去重合并并在超 300 条时 trim_head", () => {
    const base = messageStreamReducer(createInitialState(), {
      type: "HYDRATE",
      hasLater: true,
      windowEndOffset: 5000,
      items: [
        toolHist("c1", "running", 4000),
        msg("m1", "partial", 4100, { turnId: "t1" }),
        {
          logOffset: 4200,
          turnId: "t1",
          item: { type: "error", message: "same error" },
        },
      ],
    });
    const merged = appendLaterHistoryEntries(base, {
      type: "APPEND_HISTORY",
      hasLater: false,
      windowEndOffset: 8000,
      logSizeBytes: 12000,
      items: [
        toolHist("c1", "completed", 5000, "done"),
        msg("m1", "complete", 5100, { turnId: "t1" }),
        {
          logOffset: 4200,
          turnId: "t1",
          item: { type: "error", message: "same error" },
        },
        msg("m2", "later", 5200, { turnId: "t1" }),
      ],
    });
    expect(merged.hasLaterHistory).toBe(false);
    expect(merged.latestLogOffset).toBe(8000);
    expect(merged.logSizeBytes).toBe(12000);
    expect(merged.entries.filter((e) => e.id === "c1")).toHaveLength(1);
    expect(toolStatus(merged.entries.find((e) => e.id === "c1"))).toBe(
      "completed",
    );
    expect(merged.entries.filter((e) => e.id === "m1")).toHaveLength(1);
    expect(msgText(merged.entries.find((e) => e.id === "m1"))).toBe("complete");
    expect(merged.entries.filter((e) => e.kind === "error")).toHaveLength(1);
    expect(merged.entries.some((e) => e.id === "m2")).toBe(true);

    const overflow = messageStreamReducer(merged, {
      type: "APPEND_HISTORY",
      hasLater: true,
      windowEndOffset: 90000,
      items: Array.from({ length: 305 }, (_, i) =>
        msg(`tail-${i}`, `t-${i}`, 10000 + i * 10, { turnId: "t2" }),
      ),
    });
    expect(overflow.entries).toHaveLength(MAX_SESSION_WINDOW_ENTRIES);
    expect(overflow.hasEarlierHistory).toBe(true);
    expect(overflow.earliestLogOffset).not.toBeNull();
  });

  it("APPEND_HISTORY 覆盖空项/roster 跳过、跨页 turn_boundary 去重、状态转移及偏移回落", () => {
    const base = messageStreamReducer(createInitialState(), {
      type: "HYDRATE",
      hasEarlier: true,
      windowStartOffset: 100,
      hasLater: true,
      reasoningOmitted: true,
      items: [toolHist("done-1", "completed", 200, "ok")],
    });
    const next = appendLaterHistoryEntries(base, {
      type: "APPEND_HISTORY",
      hasEarlier: false,
      windowStartOffset: null,
      items: [
        h({ type: "subagent_roster", subagentId: "s1", status: "running" }),
        h({ type: "assistant_message", text: "   " }),
        h({ type: "assistant_message", text: "no-id-a" }, 250, "t1"),
        h({ type: "user_message", text: "no-id-u" }, 260, "t1"),
        h({ type: "user_message", text: "no-id-no-offset-u" }, undefined, "t1"),
        h(
          { type: "user_message", messageId: "u-id", text: "with-id" },
          270,
          "t2",
        ),
        h(
          {
            type: "user_message",
            messageId: "u-id",
            text: "with-id-no-offset",
          },
          undefined,
          "t2",
        ),
        toolHist("done-1", "running", 280, undefined, "t2"),
        h(
          {
            type: "tool_call",
            callId: "done-1",
            name: "bash",
            status: "running",
            detail: { type: "shell", command: "echo done-1" },
          },
          undefined,
          "t2",
        ),
        h(
          {
            type: "tool_call",
            callId: "no-off-tool",
            name: "bash",
            status: "completed",
            detail: { type: "shell", command: "ls" },
          },
          undefined,
          "t2",
        ),
        toolHist("new-tool", "completed", 290, "res", "t2"),
        h({ type: "error", message: "no-turn-err" }),
        h({ type: "error", message: "no-offset-err" }, undefined, "t2"),
      ],
    });
    expect(next.hasEarlierHistory).toBe(false);
    expect(next.earliestLogOffset).toBeNull();
    expect(next.reasoningOmitted).toBe(true);
    expect(next.latestLogOffset).toBe(290);
    expect(toolStatus(next.entries.find((e) => e.id === "done-1"))).toBe(
      "completed",
    );
    expect(next.entries.some((e) => e.id === "u-id")).toBe(true);
    for (const id of [
      "later-250",
      "later-260",
      "later-4",
      "no-off-tool",
      "new-tool",
    ]) {
      expect(next.entries.some((e) => e.id === id)).toBe(true);
    }
    expect(next.entries.some((e) => e.kind === "error")).toBe(true);
    expect(next.entries.some((e) => e.kind === "subagent_roster")).toBe(false);
    expect(
      next.entries.some(
        (e) => e.item.type === "assistant_message" && e.item.text === "   ",
      ),
    ).toBe(false);
    expect(
      next.entries.filter((e) => e.kind === "turn_boundary").map((e) => e.id),
    ).toEqual(["turn:t1", "turn:t1", "turn:t2"]);

    expect(
      appendLaterHistoryEntries(
        {
          ...createInitialState(),
          latestLogOffset: 777,
          hasLaterHistory: true,
        },
        { type: "APPEND_HISTORY", items: [] },
      ).latestLogOffset,
    ).toBe(777);
    expect(
      appendLaterHistoryEntries(
        { ...createInitialState(), reasoningOmitted: false },
        { type: "APPEND_HISTORY", reasoningOmitted: true, items: [] },
      ).reasoningOmitted,
    ).toBe(true);
    const unchanged = appendLaterHistoryEntries(
      { ...createInitialState(), latestLogOffset: null, hasLaterHistory: true },
      { type: "APPEND_HISTORY", items: [] },
    );
    expect(unchanged.latestLogOffset).toBeNull();
    expect(unchanged.hasLaterHistory).toBe(false);

    const boundaryBase: MessageStreamState = {
      ...createInitialState(),
      entries: [
        {
          id: "turn:t9",
          kind: "turn_boundary",
          item: { type: "compaction", status: "completed" },
        },
      ],
    };
    const sameTurn = appendLaterHistoryEntries(boundaryBase, {
      type: "APPEND_HISTORY",
      items: [
        { turnId: "t9", item: { type: "assistant_message", text: "after" } },
      ],
    });
    expect(
      sameTurn.entries.filter((e) => e.kind === "turn_boundary"),
    ).toHaveLength(1);
    expect(sameTurn.entries.some((e) => e.id === "later-0")).toBe(true);

    const sameTurnAfterOther = appendLaterHistoryEntries(boundaryBase, {
      type: "APPEND_HISTORY",
      items: [
        { turnId: "t8", item: { type: "assistant_message", text: "before" } },
        { turnId: "t9", item: { type: "assistant_message", text: "after" } },
      ],
    });
    expect(
      sameTurnAfterOther.entries
        .filter((e) => e.kind === "turn_boundary")
        .map((e) => e.id),
    ).toEqual(["turn:t9", "turn:t8", "turn:t9"]);

    const upgraded = appendLaterHistoryEntries(
      {
        ...createInitialState(),
        entries: [toolEntry("u1", "running", 10, "")],
      },
      {
        type: "APPEND_HISTORY",
        items: [toolHist("u1", "completed", 20, "ok")],
      },
    );
    expect(toolStatus(upgraded.entries[0])).toBe("completed");
    const toFailed = appendLaterHistoryEntries(
      {
        ...createInitialState(),
        entries: [toolEntry("f1", "completed", 10, "ok")],
      },
      { type: "APPEND_HISTORY", items: [toolHist("f1", "failed", 20, "err")] },
    );
    expect(toolStatus(toFailed.entries[0])).toBe("failed");
  });

  it("HYDRATE 在 readOnly 或 >= 10 MiB 运行态下执行推理裁剪并标记 reasoningOmitted", () => {
    const readOnlyState = messageStreamReducer(createInitialState(), {
      type: "HYDRATE",
      readOnly: true,
      logSizeBytes: 200,
      items: [
        {
          logOffset: 10,
          item: { type: "reasoning", text: "secret", durationMs: 50 },
        },
        msg("a1", "hi", 20),
      ],
    });
    expect(readOnlyState.reasoningOmitted).toBe(true);
    expect(readOnlyState.entries.some((e) => e.kind === "reasoning")).toBe(
      false,
    );

    const separated = messageStreamReducer(createInitialState(), {
      type: "HYDRATE",
      readOnly: false,
      logSizeBytes: RUNTIME_REASONING_COMPACT_THRESHOLD_BYTES,
      items: Array.from({ length: 7 }, (_, i) => [
        {
          logOffset: i * 20 + 10,
          item: { type: "reasoning" as const, text: `r-${i}`, durationMs: 10 },
        },
        msg(`m-${i}`, `m-${i}`, i * 20 + 20),
      ]).flat(),
    });
    expect(separated.reasoningOmitted).toBe(true);
    expect(
      separated.entries.filter((e) => e.kind === "reasoning"),
    ).toHaveLength(5);
  });
});

describe("实时 EVENT_BATCH 历史窗口与 viewScope 隔离", () => {
  it("hasLaterHistory === true 时仅更新控制态，不把实时消息或 delta 追加到尾部", () => {
    const base = messageStreamReducer(createInitialState(), {
      type: "HYDRATE",
      hasLater: true,
      windowEndOffset: 2000,
      items: [msg("m1", "old", 1000)],
    });
    const next = batch(base, [
      turnStartEv("t-live"),
      { event: { type: "model_changed", modelId: "gpt-5" } },
      { event: { type: "effort_changed", effort: "high" } },
      { event: { type: "usage_updated", usage: { inputTokens: 123 } } },
      {
        event: {
          type: "permission_requested",
          request: {
            id: "perm-1",
            kind: "tool",
            actions: [{ id: "allow", label: "Allow", behavior: "allow" }],
          },
        },
      },
      tlEv(
        {
          type: "assistant_message",
          messageId: "m-live",
          text: "should not enter",
          subagentId: "sub-1",
        },
        9,
        9000,
      ),
      deltaEv("m1", "!", 3, { logOffset: 9100 }),
      turnFailEv("t-live", "err"),
    ]);
    expect(next.entries.map((e) => e.id)).toEqual(["m1"]);
    expect(msgText(next.entries[0])).toBe("old");
    expect(next.model).toBe("gpt-5");
    expect(next.effort).toBe("high");
    expect(next.usage?.inputTokens).toBe(123);
    expect(next.pendingPermissions).toHaveLength(1);
    expect(next.turnStatus).toBe("failed");
    expect(next.subagents.some((s) => s.id === "sub-1")).toBe(true);
    expect(next.needsDeltaResync).toBe(false);
    expect(next.logSizeBytes).toBeGreaterThanOrEqual(9100);

    const withToolTail = messageStreamReducer(createInitialState(), {
      type: "HYDRATE",
      hasLater: true,
      items: [toolHist("tail-done", "completed", 500, "ok")],
    });
    const afterControls = batch(withToolTail, [
      turnDoneEv("t1"),
      tlEv(
        { type: "subagent_roster", subagentId: "s-live", status: "running" },
        1,
      ),
      deltaEv("x", "a", 0, { logOffset: 0 }),
      turnCancelEv("t1", "no_interruptible_turn"),
    ]);
    expect(afterControls.turnInterrupted).toBe(false);
    expect(afterControls.turnStatus).toBe("canceled");
    expect(afterControls.subagents.find((s) => s.id === "s-live")?.ended).toBe(
      true,
    );
    expect(afterControls.logSizeBytes).toBe(0);

    expect(
      batch(withToolTail, [turnDoneEv("t1", "max_tokens")]).turnInterrupted,
    ).toBe(true);

    const liveToolTail = messageStreamReducer(createInitialState(), {
      type: "HYDRATE",
      hasLater: false,
      items: [toolHist("live-done", "completed", 500, "ok")],
    });
    expect(
      batch(liveToolTail, [turnDoneEv("t1", "end_turn")]).turnInterrupted,
    ).toBe(true);
  });

  it("非历史窗口控制流、offset 守卫、delta 中断语义及单条 EVENT 更新", () => {
    const withMsg = messageStreamReducer(createInitialState(), {
      type: "HYDRATE",
      items: [msg("dm", "a", 10)],
    });
    const interrupted = {
      ...withMsg,
      turnInterrupted: true,
      interruptedStopReason: "max_tokens",
    };
    const stillInterrupted = batch(interrupted, [
      deltaEv("dm", "b", 1, { replayed: true }),
      deltaEv("dm", "", 2),
    ]);
    expect(stillInterrupted.turnInterrupted).toBe(true);
    const cleared = batch(stillInterrupted, [deltaEv("dm", "c", 2)]);
    expect(cleared.turnInterrupted).toBe(false);
    expect(cleared.turnStatus).toBe("running");

    const subInterrupted = {
      ...messageStreamReducer(createInitialState(), {
        type: "HYDRATE",
        items: [msg("sdm", "a", 10, { subagentId: "sub-z" })],
      }),
      turnInterrupted: true,
      interruptedStopReason: "max_tokens",
    };
    expect(
      batch(subInterrupted, [deltaEv("sdm", "b", 1, { subagentId: "sub-z" })])
        .turnInterrupted,
    ).toBe(true);
    expect(
      batch(
        {
          ...withMsg,
          turnStatus: "canceled",
          turnInterrupted: false,
          subagentInterrupted: false,
        },
        [deltaEv("dm", "b", 1)],
      ).turnStatus,
    ).toBe("canceled");

    expect(
      batch({ ...createInitialState(), logSizeBytes: 500 }, [
        tlEv(
          { type: "subagent_roster", subagentId: "s0", status: "running" },
          1,
          0,
        ),
        tlEv(
          { type: "subagent_roster", subagentId: "s1", status: "running" },
          2,
        ),
      ]).logSizeBytes,
    ).toBe(500);
    expect(
      batch({ ...createInitialState(), logSizeBytes: undefined }, [
        tlEv(
          { type: "subagent_roster", subagentId: "sn", status: "running" },
          1,
          0,
        ),
        tlEv(
          { type: "subagent_roster", subagentId: "sn", status: "running" },
          2,
          -5,
        ),
      ]).logSizeBytes,
    ).toBeUndefined();

    const liveSingle = messageStreamReducer(
      messageStreamReducer(
        { ...createInitialState(), logSizeBytes: undefined },
        { type: "HYDRATE", hasEarlier: true, items: [] },
      ),
      {
        type: "EVENT",
        logOffset: 500,
        event: {
          type: "timeline",
          seq: 1,
          timestamp: 100,
          item: { type: "assistant_message", messageId: "lm1", text: "live" },
        },
      },
    );
    expect(liveSingle.earliestLogOffset).toBeNull();
    expect(liveSingle.hasEarlierHistory).toBe(false);
    expect(liveSingle.latestLogOffset).toBe(500);
    expect(liveSingle.logSizeBytes).toBe(500);
    expect(
      batch(liveSingle, [turnDoneEv("t1", "end_turn")]).turnInterrupted,
    ).toBe(false);

    const liveControls = batch({ ...liveSingle, logSizeBytes: undefined }, [
      turnStartEv("t-live-1"),
      tlEv(
        { type: "assistant_message", messageId: "lm-adv", text: "adv" },
        1,
        550,
        150,
      ),
      tlEv(
        { type: "subagent_roster", subagentId: "sr-1", status: "running" },
        2,
        600,
        200,
      ),
      turnFailEv("t-live-1", "fail"),
      turnDoneEv("t-live-1"),
      turnCancelEv("t-live-1", "no_interruptible_turn"),
    ]);
    expect(liveControls.turnStatus).toBe("canceled");
    expect(liveControls.logSizeBytes).toBe(600);
    expect(liveControls.latestLogOffset).toBe(550);
    expect(liveControls.subagents.find((s) => s.id === "sr-1")?.ended).toBe(
      true,
    );
    expect(liveControls.entries.some((e) => e.kind === "error")).toBe(true);

    expect(
      messageStreamReducer(liveControls, {
        type: "EVENT",
        event: { type: "turn_started", turnId: "t-single" },
      }).turnStatus,
    ).toBe("running");

    const noLogSize = messageStreamReducer(
      { ...createInitialState(), logSizeBytes: undefined },
      {
        type: "EVENT",
        logOffset: 120,
        event: {
          type: "timeline",
          seq: 1,
          timestamp: 100,
          item: { type: "assistant_message", messageId: "lm2", text: "ok" },
        },
      },
    );
    expect(noLogSize.logSizeBytes).toBe(120);
    expect(noLogSize.latestLogOffset).toBe(120);
    expect(
      batch(noLogSize, [{ event: { type: "model_changed", modelId: "m-x" } }])
        .model,
    ).toBe("m-x");
  });

  it("viewScope === 'main' 时带 subagentId 事件与 delta 仅更新 subagentRoster 不写入 entries", () => {
    const base = messageStreamReducer(createInitialState(), {
      type: "HYDRATE",
      viewScope: "main",
      items: [msg("main-1", "main", 100)],
    });
    const next = batch(base, [
      tlEv(
        {
          type: "tool_call",
          callId: "sub-call-1",
          name: "bash",
          status: "running",
          subagentId: "sub-A",
          detail: { type: "shell", command: "pnpm test" },
        },
        2,
        200,
        2000,
      ),
      deltaEv("sub-m1", "hi", 0, { subagentId: "sub-A", logOffset: 210 }),
      tlEv(
        { type: "assistant_message", messageId: "main-2", text: "main-next" },
        3,
        220,
        2100,
      ),
    ]);
    expect(next.entries.map((e) => e.id)).toEqual(["main-1", "main-2"]);
    expect(next.needsDeltaResync).toBe(false);
    expect(next.subagents.find((s) => s.id === "sub-A")?.latestSummary).toBe(
      "bash: pnpm test",
    );
  });

  it("viewScope === 'subagent' 时仅接收匹配 state.subagentId 的实时事件与 delta（含空白 subagentId 归一化）", () => {
    const base = messageStreamReducer(createInitialState(), {
      type: "HYDRATE",
      viewScope: "subagent",
      subagentId: "sub-target",
      items: [msg("sm1", "hi", 100, { subagentId: "sub-target" })],
    });
    const next = batch(base, [
      tlEv(
        { type: "assistant_message", messageId: "main-ignore", text: "main" },
        1,
        150,
      ),
      tlEv(
        {
          type: "assistant_message",
          messageId: "other-sub",
          subagentId: "sub-other",
          text: "other",
        },
        2,
        160,
        1100,
      ),
      deltaEv("main-ignore", "!", 4, { logOffset: 170 }),
      deltaEv("sm1", "!", 2, { subagentId: "sub-target", logOffset: 180 }),
      tlEv(
        {
          type: "assistant_message",
          messageId: "sm2",
          subagentId: "sub-target",
          text: "done",
        },
        3,
        190,
        1200,
      ),
    ]);
    expect(next.entries.map((e) => e.id)).toEqual([
      "sub-target:sm1",
      "sub-target:sm2",
    ]);
    expect(msgText(next.entries[0])).toBe("hi!");
    expect(next.needsDeltaResync).toBe(false);
    expect(next.latestLogOffset).toBe(190);

    const unsetSubagent = batch(
      { ...createInitialState(), viewScope: "subagent", subagentId: undefined },
      [
        tlEv(
          {
            type: "assistant_message",
            messageId: "ignore-s",
            subagentId: "s-x",
            text: "nope",
          },
          1,
          10,
          10,
        ),
        tlEv(
          { type: "assistant_message", messageId: "keep-null", text: "ok" },
          2,
          20,
          20,
        ),
      ],
    );
    expect(unsetSubagent.entries.map((e) => e.id)).toEqual(["keep-null"]);

    const blankSubDelta = batch(
      { ...unsetSubagent, viewScope: "subagent", subagentId: null },
      [deltaEv("keep-null", "!", 2, { subagentId: "   ", logOffset: 30 })],
    );
    expect(msgText(blankSubDelta.entries[0])).toBe("ok!");
  });

  it("PREPEND_HISTORY 透传/合并 logSizeBytes、reasoningOmitted、hasLater 与 windowEndOffset", () => {
    const base = messageStreamReducer(createInitialState(), {
      type: "HYDRATE",
      hasEarlier: true,
      windowStartOffset: 500,
      hasLater: true,
      windowEndOffset: 900,
      logSizeBytes: 1000,
      items: [msg("m2", "new", 600)],
    });
    const next = messageStreamReducer(base, {
      type: "PREPEND_HISTORY",
      hasEarlier: false,
      windowStartOffset: null,
      windowEndOffset: 500,
      logSizeBytes: 2000,
      reasoningOmitted: true,
      items: [msg("m1", "old", 100)],
    });
    expect(next.logSizeBytes).toBe(2000);
    expect(next.reasoningOmitted).toBe(true);
    expect(next.hasLaterHistory).toBe(true);
    expect(next.latestLogOffset).toBe(900);

    expect(
      messageStreamReducer(
        { ...createInitialState(), latestLogOffset: 900 },
        {
          type: "PREPEND_HISTORY",
          hasEarlier: false,
          windowStartOffset: null,
          items: [],
        },
      ).latestLogOffset,
    ).toBe(900);

    expect(
      messageStreamReducer(
        { ...createInitialState(), latestLogOffset: null },
        {
          type: "PREPEND_HISTORY",
          hasEarlier: false,
          windowStartOffset: null,
          items: [msg("fb", "fb", 321)],
        },
      ).latestLogOffset,
    ).toBe(321);

    const keepOmitted = messageStreamReducer(
      { ...createInitialState(), reasoningOmitted: true },
      {
        type: "PREPEND_HISTORY",
        hasEarlier: false,
        windowStartOffset: null,
        windowEndOffset: 999,
        items: [msg("o1", "o", 100)],
      },
    );
    expect(keepOmitted.reasoningOmitted).toBe(true);
    expect(keepOmitted.latestLogOffset).toBe(999);

    const noEarlier = messageStreamReducer(createInitialState(), {
      type: "HYDRATE",
      hasEarlier: false,
      windowStartOffset: 123,
      items: [],
    });
    expect(noEarlier.hasEarlierHistory).toBe(false);
    expect(noEarlier.earliestLogOffset).toBeNull();
  });
});
