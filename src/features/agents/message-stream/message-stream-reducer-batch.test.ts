import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  AgentStreamEvent,
  AgentTimelineItem,
} from "../agent-stream-types";
import * as foldModule from "./message-stream-fold";
import {
  createInitialState,
  messageStreamReducer,
} from "./message-stream-reducer";
import type { MessageStreamEntry } from "./message-stream-types";
import { closeEndedCollabLaunches } from "./output-source";

function makeCollabEntry(
  id: string,
  receiverThreadIds: string[],
  status: "running" | "completed" | "canceled" = "running",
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
        receiverThreadIds,
      },
      status,
    },
  };
}

describe("closeEndedCollabLaunches 引用稳定性", () => {
  it("非 subagent_roster、未结束状态或无匹配发射记录时返回严格 === 原数组", () => {
    const entries: MessageStreamEntry[] = [
      makeCollabEntry("c1", ["sub-1"], "running"),
      {
        id: "m1",
        kind: "assistant_message",
        item: { type: "assistant_message", messageId: "m1", text: "hi" },
      },
    ];

    const nonRosterItem: AgentTimelineItem = {
      type: "assistant_message",
      messageId: "m2",
      text: "next",
    };
    expect(closeEndedCollabLaunches(entries, nonRosterItem)).toBe(entries);

    const runningRosterItem: AgentTimelineItem = {
      type: "subagent_roster",
      subagentId: "sub-1",
      status: "running",
    };
    expect(closeEndedCollabLaunches(entries, runningRosterItem)).toBe(entries);

    const unmatchedEndedRosterItem: AgentTimelineItem = {
      type: "subagent_roster",
      subagentId: "sub-other",
      status: "ended",
    };
    expect(closeEndedCollabLaunches(entries, unmatchedEndedRosterItem)).toBe(
      entries,
    );
  });

  it("存在匹配 running collab_agent 时返回新数组并收口为 canceled", () => {
    const entries: MessageStreamEntry[] = [
      makeCollabEntry("c1", ["sub-1"], "running"),
      makeCollabEntry("c2", ["sub-2"], "running"),
    ];
    const endedRosterItem: AgentTimelineItem = {
      type: "subagent_roster",
      subagentId: "sub-1",
      status: "ended",
    };

    const next = closeEndedCollabLaunches(entries, endedRosterItem);
    expect(next).not.toBe(entries);
    expect(next[0]?.item.type === "tool_call" && next[0].item.status).toBe(
      "canceled",
    );
    expect(next[1]).toBe(entries[1]);
  });
});

describe("EVENT_BATCH 批末折叠", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("含 >50 个 turn 的 EVENT_BATCH 仅批末折叠 1 次，且状态与逐条单发完全一致", () => {
    const events: Array<{ event: AgentStreamEvent; logOffset?: number }> = [];
    let seq = 1;
    for (let turn = 1; turn <= 55; turn += 1) {
      events.push({
        event: {
          type: "turn_started",
          turnId: `t-${turn}`,
        },
      });
      events.push({
        event: {
          type: "timeline",
          item: {
            type: "tool_call",
            callId: `call-${turn}`,
            name: "read",
            detail: { type: "read", path: `file-${turn}.ts`, content: "data" },
            status: "completed",
          },
          turnId: `t-${turn}`,
          seq: seq++,
          timestamp: turn * 100 + 1,
        },
        logOffset: turn * 1000,
      });
      events.push({
        event: {
          type: "timeline",
          item: {
            type: "assistant_message",
            messageId: `msg-${turn}`,
            text: `reply ${turn}`,
          },
          turnId: `t-${turn}`,
          seq: seq++,
          timestamp: turn * 100 + 2,
        },
      });
    }

    const foldSpy = vi.spyOn(foldModule, "foldColdCollapsibleEntries");
    const initial = { ...createInitialState(), isInitialized: true };

    const batchedState = messageStreamReducer(initial, {
      type: "EVENT_BATCH",
      events,
    });
    expect(foldSpy).toHaveBeenCalledTimes(1);

    foldSpy.mockClear();
    let sequentialState = initial;
    for (const queued of events) {
      sequentialState = messageStreamReducer(sequentialState, {
        type: "EVENT",
        event: queued.event,
        logOffset: queued.logOffset,
      });
    }

    expect(batchedState).toEqual(sequentialState);
  });

  it("不含 turn_started 与 timeline 的 EVENT_BATCH 不触发折叠", () => {
    const foldSpy = vi.spyOn(foldModule, "foldColdCollapsibleEntries");
    const initial = { ...createInitialState(), isInitialized: true };

    const next = messageStreamReducer(initial, {
      type: "EVENT_BATCH",
      events: [
        {
          event: {
            type: "usage_updated",
            usage: { inputTokens: 100, outputTokens: 20 },
          },
        },
        {
          event: {
            type: "model_changed",
            modelId: "gpt-5",
          },
        },
      ],
    });

    expect(foldSpy).not.toHaveBeenCalled();
    expect(next.model).toBe("gpt-5");
    expect(next.usage).toEqual({
      inputTokens: 100,
      outputTokens: 20,
      contextWindowMaxTokens: undefined,
      contextWindowUsedTokens: undefined,
    });
  });
});
