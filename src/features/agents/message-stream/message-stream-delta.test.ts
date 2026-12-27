import { describe, expect, it } from "vitest";

import type { AgentStreamEvent } from "../agent-stream-types";
import {
  createInitialState,
  messageStreamReducer,
} from "./message-stream-reducer";

function applyEvents(
  initial = createInitialState(),
  events: AgentStreamEvent[],
) {
  return messageStreamReducer(initial, {
    type: "EVENT_BATCH",
    events: events.map((event) => ({ event })),
  });
}

describe("messageStreamReducer timeline_delta", () => {
  it("按 UTF-16 偏移追加助手消息（含中文与 4 字节 emoji）并保持 Grok 非尾移尾语义", () => {
    const start = applyEvents(undefined, [
      {
        type: "timeline",
        item: {
          type: "assistant_message",
          messageId: "m1",
          text: "你好😀",
        },
        seq: 1,
        timestamp: 1000,
      },
      {
        type: "timeline",
        item: {
          type: "reasoning",
          text: "思考中",
        },
        seq: 2,
        timestamp: 1001,
      },
    ]);

    // "你好😀".length === 4 (UTF-16 code units, not 10 UTF-8 bytes)
    expect(
      start.entries[0].item.type === "assistant_message" &&
        start.entries[0].item.text.length,
    ).toBe(4);
    const updated = messageStreamReducer(start, {
      type: "EVENT",
      event: {
        type: "timeline_delta",
        kind: "assistant_message",
        messageId: "m1",
        delta: "世界🚀",
        baseUtf16Len: 4,
      },
    });

    expect(updated.needsDeltaResync).toBe(false);
    expect(updated.entries.map((e) => e.kind)).toEqual([
      "reasoning",
      "assistant_message",
    ]);
    expect(updated.entries[1].item).toEqual({
      type: "assistant_message",
      messageId: "m1",
      text: "你好😀世界🚀",
    });

    // 尾部直接原地追加，不改变长度，并透传 logOffset
    const tailAppended = messageStreamReducer(updated, {
      type: "EVENT",
      logOffset: 42,
      event: {
        type: "timeline_delta",
        kind: "assistant_message",
        messageId: "m1",
        delta: "!",
        baseUtf16Len: "你好😀世界🚀".length,
      },
    });
    expect(tailAppended.entries[1].logOffset).toBe(42);
    expect(tailAppended.entries[1].item).toEqual({
      type: "assistant_message",
      messageId: "m1",
      text: "你好😀世界🚀!",
    });
  });

  it("放行 reasoning 的空 delta + durationMs 结算且不被 isEmptyTimelineItem 过滤", () => {
    const start = applyEvents(undefined, [
      {
        type: "timeline",
        item: {
          type: "reasoning",
          text: "思考😀",
        },
        seq: 1,
        timestamp: 1000,
      },
    ]);
    const interrupted = { ...start, turnInterrupted: true };

    const settled = messageStreamReducer(interrupted, {
      type: "EVENT",
      event: {
        type: "timeline_delta",
        kind: "reasoning",
        delta: "",
        baseUtf16Len: 4,
        durationMs: 1234,
      },
    });

    expect(settled.needsDeltaResync).toBe(false);
    expect(settled.entries[0].item).toEqual({
      type: "reasoning",
      text: "思考😀",
      durationMs: 1234,
    });
    // 纯 durationMs 结算不得误清 turnInterrupted
    expect(settled.turnInterrupted).toBe(true);

    // 含文本的 reasoning delta 追加正文并清除中断态
    const appended = messageStreamReducer(settled, {
      type: "EVENT",
      event: {
        type: "timeline_delta",
        kind: "reasoning",
        delta: "补充",
        baseUtf16Len: 4,
      },
    });
    expect(appended.entries[0].item).toEqual({
      type: "reasoning",
      text: "思考😀补充",
      durationMs: 1234,
    });
    expect(appended.turnInterrupted).toBe(false);
  });

  it("缺失基线、缺失 messageId、来源不符或 UTF-16 偏移失配均置 needsDeltaResync = true", () => {
    const base = applyEvents(undefined, [
      {
        type: "timeline",
        item: {
          type: "assistant_message",
          messageId: "m1",
          text: "你好",
        },
        seq: 1,
        timestamp: 1000,
      },
    ]);

    expect(
      messageStreamReducer(base, {
        type: "EVENT",
        event: {
          type: "timeline_delta",
          kind: "assistant_message",
          delta: "x",
          baseUtf16Len: 2,
        },
      }).needsDeltaResync,
    ).toBe(true);

    expect(
      messageStreamReducer(base, {
        type: "EVENT",
        event: {
          type: "timeline_delta",
          kind: "assistant_message",
          messageId: "missing",
          delta: "x",
          baseUtf16Len: 0,
        },
      }).needsDeltaResync,
    ).toBe(true);

    // 偏移失配不污染已有正文
    const mismatched = messageStreamReducer(base, {
      type: "EVENT",
      event: {
        type: "timeline_delta",
        kind: "assistant_message",
        messageId: "m1",
        delta: "x",
        baseUtf16Len: 6, // UTF-8 误传字节数
      },
    });
    expect(mismatched.needsDeltaResync).toBe(true);
    expect(mismatched.entries[0].item).toEqual({
      type: "assistant_message",
      messageId: "m1",
      text: "你好",
    });

    // 空草稿收到 reasoning delta 时置 needsDeltaResync
    expect(
      messageStreamReducer(createInitialState(), {
        type: "EVENT",
        event: {
          type: "timeline_delta",
          kind: "reasoning",
          delta: "x",
          baseUtf16Len: 0,
        },
      }).needsDeltaResync,
    ).toBe(true);

    // 尾部不是 reasoning 时置 needsDeltaResync（baseUtf16Len 与尾部 assistant_message 长度相同，专测 kind 门控）
    expect(
      messageStreamReducer(base, {
        type: "EVENT",
        event: {
          type: "timeline_delta",
          kind: "reasoning",
          delta: "",
          baseUtf16Len: 2,
          durationMs: 100,
        },
      }).needsDeltaResync,
    ).toBe(true);

    // subagentId 不一致时置 needsDeltaResync
    const withReasoning = applyEvents(undefined, [
      {
        type: "timeline",
        item: { type: "reasoning", text: "ok", subagentId: "sub-1" },
        seq: 1,
        timestamp: 1000,
      },
    ]);
    expect(
      messageStreamReducer(withReasoning, {
        type: "EVENT",
        event: {
          type: "timeline_delta",
          kind: "reasoning",
          subagentId: "sub-2",
          delta: "x",
          baseUtf16Len: 2,
        },
      }).needsDeltaResync,
    ).toBe(true);

    // reasoning 偏移失配时置 needsDeltaResync
    expect(
      messageStreamReducer(withReasoning, {
        type: "EVENT",
        event: {
          type: "timeline_delta",
          kind: "reasoning",
          subagentId: "sub-1",
          delta: "x",
          baseUtf16Len: 99,
        },
      }).needsDeltaResync,
    ).toBe(true);
  });

  it("timeline 全量快照保持原覆盖语义且 HYDRATE 复位 needsDeltaResync", () => {
    const mismatched = {
      ...createInitialState(),
      needsDeltaResync: true,
    };
    const hydrated = messageStreamReducer(mismatched, {
      type: "HYDRATE",
      items: [
        { type: "assistant_message", messageId: "m1", text: "recovered" },
      ],
    });
    expect(hydrated.needsDeltaResync).toBe(false);
    expect(hydrated.entries[0].item).toEqual({
      type: "assistant_message",
      messageId: "m1",
      text: "recovered",
    });

    const overwritten = messageStreamReducer(hydrated, {
      type: "EVENT",
      event: {
        type: "timeline",
        item: {
          type: "assistant_message",
          messageId: "m1",
          text: "overwritten",
        },
        seq: 2,
        timestamp: 2000,
      },
    });
    expect(overwritten.entries[0].item).toEqual({
      type: "assistant_message",
      messageId: "m1",
      text: "overwritten",
    });
  });

  it("隔离校验 timeline_delta 清除中断态的各独立门控", () => {
    const baseMain = applyEvents(undefined, [
      {
        type: "timeline",
        item: { type: "assistant_message", messageId: "m1", text: "hi" },
        seq: 1,
        timestamp: 1000,
      },
    ]);
    const mainDelta: AgentStreamEvent = {
      type: "timeline_delta",
      kind: "assistant_message",
      messageId: "m1",
      delta: "!",
      baseUtf16Len: 2,
    };

    // replayed=true 不得清 turnInterrupted
    const replayedRes = messageStreamReducer(
      { ...baseMain, turnInterrupted: true },
      { type: "EVENT_BATCH", events: [{ event: mainDelta, replayed: true }] },
    );
    expect(replayedRes.turnInterrupted).toBe(true);

    // 非中断态收到 main delta 不得把 failed 误翻为 running
    const failedStableRes = messageStreamReducer(
      {
        ...baseMain,
        turnStatus: "failed",
        turnInterrupted: false,
        subagentInterrupted: false,
      },
      { type: "EVENT", event: mainDelta },
    );
    expect(failedStableRes.turnStatus).toBe("failed");

    // subagent delta 不得清主会话 turnInterrupted
    const baseSub = applyEvents(undefined, [
      {
        type: "timeline",
        item: {
          type: "assistant_message",
          messageId: "s1",
          subagentId: "sub-1",
          text: "hi",
        },
        seq: 1,
        timestamp: 1000,
      },
    ]);
    const subRes = messageStreamReducer(
      { ...baseSub, turnInterrupted: true },
      {
        type: "EVENT",
        event: {
          type: "timeline_delta",
          kind: "assistant_message",
          messageId: "s1",
          subagentId: "sub-1",
          delta: "!",
          baseUtf16Len: 2,
        },
      },
    );
    expect(subRes.turnInterrupted).toBe(true);

    // 仅 subagentInterrupted=true 且 turnStatus="idle"、stopReason=null 时清标志并保持 idle
    const cleanLate = messageStreamReducer(
      {
        ...baseMain,
        turnStatus: "idle",
        turnInterrupted: false,
        subagentInterrupted: true,
        interruptedStopReason: null,
      },
      { type: "EVENT", event: mainDelta },
    );
    expect(cleanLate.subagentInterrupted).toBe(false);
    expect(cleanLate.turnStatus).toBe("idle");

    // turnStatus="failed" 且 interruptedStopReason=null 时恢复为 running
    const fromFailed = messageStreamReducer(
      {
        ...baseMain,
        turnStatus: "failed",
        turnInterrupted: true,
        interruptedStopReason: null,
      },
      { type: "EVENT", event: mainDelta },
    );
    expect(fromFailed.turnStatus).toBe("running");
    expect(fromFailed.turnInterrupted).toBe(false);

    // turnStatus="idle" 但 interruptedStopReason 异常时恢复为 running
    const fromAbnormal = messageStreamReducer(
      {
        ...baseMain,
        turnStatus: "idle",
        turnInterrupted: true,
        interruptedStopReason: "max_tokens",
      },
      { type: "EVENT", event: mainDelta },
    );
    expect(fromAbnormal.turnStatus).toBe("running");
    expect(fromAbnormal.turnInterrupted).toBe(false);
    expect(fromAbnormal.interruptedStopReason).toBeNull();
  });
});
