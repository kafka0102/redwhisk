import { describe, expect, it } from "vitest";

import {
  appendTurnBoundaryToDraft,
  closeEndedCollabLaunchesInDraft,
  createCopyOnWriteDraft,
  createEmptyTimelineDraft,
  moveEntryToTail,
  pushEntry,
  replaceEntryAt,
} from "./message-stream-draft";
import { applyTimelineItemToDraft } from "./message-stream-draft-apply";
import {
  foldSubagentRosterIntoDraft,
  nextSubagentOrderFromDraft,
} from "./message-stream-draft-subagents";
import {
  createInitialState,
  messageStreamReducer,
} from "./message-stream-reducer";

describe("TimelineDraft 索引与花名册边界", () => {
  it("移尾自身为乐观消息或运行中 collab、replaceEntryAt 互换及空草稿收口", () => {
    const draft = createEmptyTimelineDraft();
    pushEntry(draft, {
      id: "optimistic-0",
      kind: "user_message",
      item: { type: "user_message", text: "a" },
    });
    pushEntry(draft, {
      id: "collab-0",
      kind: "tool_call",
      item: {
        type: "tool_call",
        callId: "collab-0",
        name: "spawn",
        status: "running",
        detail: {
          type: "collab_agent",
          prompt: "p",
          receiverThreadIds: ["r1"],
        },
      },
    });
    pushEntry(draft, {
      id: "m1",
      kind: "assistant_message",
      item: { type: "assistant_message", messageId: "m1", text: "x" },
    });

    moveEntryToTail(draft, 0, {
      id: "optimistic-0",
      kind: "user_message",
      item: { type: "user_message", text: "a2" },
    });
    expect(draft.optimisticUserIndices).toEqual([2]);

    moveEntryToTail(draft, 0, {
      id: "collab-0",
      kind: "tool_call",
      item: {
        type: "tool_call",
        callId: "collab-0",
        name: "spawn",
        status: "running",
        detail: {
          type: "collab_agent",
          prompt: "p",
          receiverThreadIds: ["r1"],
        },
      },
    });
    expect(Array.from(draft.runningCollabIndices)).toEqual([2]);

    moveEntryToTail(draft, 2, {
      id: "collab-0",
      kind: "tool_call",
      item: {
        type: "tool_call",
        callId: "collab-0",
        name: "spawn",
        status: "completed",
        detail: {
          type: "collab_agent",
          prompt: "p",
          receiverThreadIds: ["r1"],
        },
      },
    });
    expect(draft.runningCollabIndices.size).toBe(0);

    replaceEntryAt(draft, 0, {
      id: "optimistic-9",
      kind: "user_message",
      item: { type: "user_message", text: "b" },
    });
    expect(draft.optimisticUserIndices).toEqual([0, 1]);

    replaceEntryAt(draft, 0, {
      id: "real-9",
      kind: "user_message",
      item: { type: "user_message", messageId: "real-9", text: "b" },
    });
    expect(draft.optimisticUserIndices).toEqual([1]);

    const emptyCow = createCopyOnWriteDraft([], [], []);
    closeEndedCollabLaunchesInDraft(emptyCow, {
      type: "subagent_roster",
      subagentId: "r1",
      status: "ended",
    });
    expect(emptyCow.entries).toEqual([]);
  });

  it("非尾 assistant_message 移尾且后缀无 runningCollab / optimistic 时保持不变", () => {
    const draft = createEmptyTimelineDraft();
    pushEntry(draft, {
      id: "m1",
      kind: "assistant_message",
      item: { type: "assistant_message", messageId: "m1", text: "a" },
    });
    pushEntry(draft, {
      id: "t1",
      kind: "turn_boundary",
      item: { type: "compaction", status: "completed" },
    });
    pushEntry(draft, {
      id: "u1",
      kind: "user_message",
      item: { type: "user_message", messageId: "u1", text: "hi" },
    });
    applyTimelineItemToDraft(draft, {
      type: "assistant_message",
      messageId: "m1",
      text: "b",
    });
    expect(draft.entries.map((entry) => entry.id)).toEqual(["t1", "u1", "m1"]);
    expect(draft.turnBoundaryPositions).toEqual([0]);
    expect(draft.indexByScopedId.get("user_message:u1")).toBe(1);
    expect(draft.indexByScopedId.get("assistant_message:m1")).toBe(2);
  });

  it("foldSubagentRosterIntoDraft 摘要、终态保护及 endedOrder 清除后 maxSubagentOrder 回算", () => {
    const roster = createEmptyTimelineDraft();
    foldSubagentRosterIntoDraft(
      roster,
      {
        type: "tool_call",
        callId: "t1",
        subagentId: "sub-a",
        name: "sh",
        status: "completed",
        detail: { type: "shell", command: "ls -la\npwd" },
      },
      { order: 1, timestampMs: 100 },
    );
    expect(roster.subagents.find((s) => s.id === "sub-a")?.latestSummary).toBe(
      "sh: ls -la",
    );

    foldSubagentRosterIntoDraft(
      roster,
      {
        type: "tool_call",
        callId: "t2",
        subagentId: "sub-a",
        name: "rd",
        status: "completed",
        detail: { type: "read", path: "a.ts" },
      },
      { order: 2 },
    );
    expect(roster.subagents.find((s) => s.id === "sub-a")?.latestSummary).toBe(
      "rd: a.ts",
    );

    foldSubagentRosterIntoDraft(
      roster,
      {
        type: "tool_call",
        callId: "t3",
        subagentId: "sub-a",
        name: "sr",
        status: "completed",
        detail: { type: "search", query: "foo", mode: "content", matches: [] },
      },
      { order: 3 },
    );
    expect(roster.subagents.find((s) => s.id === "sub-a")?.latestSummary).toBe(
      "sr: foo",
    );

    foldSubagentRosterIntoDraft(
      roster,
      {
        type: "tool_call",
        callId: "t4",
        subagentId: "sub-a",
        name: "wk",
        status: "failed",
        detail: {
          type: "collab_agent",
          prompt: "w",
          receiverThreadIds: ["sub-b"],
        },
      },
      { order: 4 },
    );
    expect(roster.subagents.find((s) => s.id === "sub-a")?.latestSummary).toBe(
      "wk",
    );
    expect(roster.subagents.find((s) => s.id === "sub-b")?.status).toBe(
      "failed",
    );

    foldSubagentRosterIntoDraft(
      roster,
      {
        type: "tool_call",
        callId: "t5",
        subagentId: "sub-b",
        name: "wk",
        status: "canceled",
        detail: {
          type: "collab_agent",
          prompt: "w",
          receiverThreadIds: ["sub-b"],
        },
      },
      { order: 5 },
    );
    expect(roster.subagents.find((s) => s.id === "sub-b")?.status).toBe(
      "failed",
    );

    foldSubagentRosterIntoDraft(
      roster,
      { type: "subagent_roster", subagentId: "sub-b", status: "ended" },
      { order: 10 },
    );
    expect(nextSubagentOrderFromDraft(roster)).toBe(11);
    foldSubagentRosterIntoDraft(
      roster,
      { type: "subagent_roster", subagentId: "sub-b", status: "running" },
      { order: 6 },
    );
    expect(nextSubagentOrderFromDraft(roster)).toBe(11);
    expect(roster.subagents.find((s) => s.id === "sub-b")?.status).toBe(
      "running",
    );

    const seeded = createCopyOnWriteDraft(
      [],
      [
        {
          id: "sub-c",
          prompt: null,
          ended: true,
          live: false,
          lastActivityOrder: 5,
          endedOrder: 20,
        },
      ],
      [],
    );
    expect(nextSubagentOrderFromDraft(seeded)).toBe(21);
    foldSubagentRosterIntoDraft(
      seeded,
      { type: "subagent_roster", subagentId: "sub-c", status: "running" },
      { order: 6 },
    );
    expect(nextSubagentOrderFromDraft(seeded)).toBe(7);

    // 空白 text / 空 tool name 摘要返回 null，且保持原有 latestSummary
    foldSubagentRosterIntoDraft(
      roster,
      {
        type: "assistant_message",
        subagentId: "sub-a",
        text: "   \n  ",
      },
      { order: 12 },
    );
    expect(roster.subagents.find((s) => s.id === "sub-a")?.latestSummary).toBe(
      "wk",
    );
    foldSubagentRosterIntoDraft(
      roster,
      {
        type: "tool_call",
        callId: "t6",
        subagentId: "sub-a",
        name: "   ",
        status: "completed",
        detail: { type: "unknown" },
      },
      { order: 13 },
    );
    expect(roster.subagents.find((s) => s.id === "sub-a")?.latestSummary).toBe(
      "wk",
    );
    foldSubagentRosterIntoDraft(
      roster,
      { type: "reasoning", subagentId: "sub-a", text: "\nfirst-line\nsecond" },
      { order: 14 },
    );
    expect(roster.subagents.find((s) => s.id === "sub-a")?.latestSummary).toBe(
      "first-line",
    );

    const shiftDraft = createEmptyTimelineDraft();
    pushEntry(shiftDraft, {
      id: "opt-first",
      kind: "user_message",
      item: { type: "user_message", text: "o1" },
    });
    pushEntry(shiftDraft, {
      id: "optimistic-0",
      kind: "user_message",
      item: { type: "user_message", text: "o0" },
    });
    pushEntry(shiftDraft, {
      id: "collab-a",
      kind: "tool_call",
      item: {
        type: "tool_call",
        callId: "collab-a",
        name: "sp",
        status: "running",
        detail: { type: "collab_agent", receiverThreadIds: ["ra"] },
      },
    });
    pushEntry(shiftDraft, {
      id: "collab-b",
      kind: "tool_call",
      item: {
        type: "tool_call",
        callId: "collab-b",
        name: "sp",
        status: "running",
        detail: { type: "collab_agent", receiverThreadIds: ["rb"] },
      },
    });
    pushEntry(shiftDraft, {
      id: "optimistic-9",
      kind: "user_message",
      item: { type: "user_message", text: "o9" },
    });
    moveEntryToTail(shiftDraft, 1, {
      id: "real-0",
      kind: "user_message",
      item: { type: "user_message", messageId: "real-0", text: "o0" },
    });
    moveEntryToTail(shiftDraft, 1, {
      id: "collab-a",
      kind: "tool_call",
      item: {
        type: "tool_call",
        callId: "collab-a",
        name: "sp",
        status: "running",
        detail: { type: "collab_agent", receiverThreadIds: ["ra"] },
      },
    });
    expect(Array.from(shiftDraft.runningCollabIndices)).toEqual([1, 4]);
    expect(shiftDraft.optimisticUserIndices).toEqual([2]);
    moveEntryToTail(shiftDraft, 1, {
      id: "collab-b",
      kind: "tool_call",
      item: {
        type: "tool_call",
        callId: "collab-b",
        name: "sp",
        status: "completed",
        detail: { type: "collab_agent", receiverThreadIds: ["rb"] },
      },
    });
    expect(Array.from(shiftDraft.runningCollabIndices)).toEqual([3]);
    expect(
      shiftDraft.indexByScopedId.get("user_message:optimistic-0"),
    ).toBeUndefined();
    appendTurnBoundaryToDraft(shiftDraft, "same");
    appendTurnBoundaryToDraft(shiftDraft, "same");
    appendTurnBoundaryToDraft(shiftDraft, null);
    expect(shiftDraft.turnBoundaryPositions.length).toBe(2);
    expect(
      applyTimelineItemToDraft(shiftDraft, {
        type: "subagent_roster",
        subagentId: "s-direct",
        status: "running",
      }),
    ).toBe(true);

    // 移尾时索引 0 处同时存在 runningCollab 与 optimistic，覆盖 idx < index / idx === index / idx > index
    const allPosDraft = createEmptyTimelineDraft();
    pushEntry(allPosDraft, {
      id: "optimistic-lead",
      kind: "user_message",
      item: { type: "user_message", text: "lead" },
    });
    pushEntry(allPosDraft, {
      id: "collab-lead",
      kind: "tool_call",
      item: {
        type: "tool_call",
        callId: "collab-lead",
        name: "sp",
        status: "running",
        detail: { type: "collab_agent", receiverThreadIds: ["lead-r"] },
      },
    });
    pushEntry(allPosDraft, {
      id: "mid",
      kind: "assistant_message",
      item: { type: "assistant_message", messageId: "mid", text: "m" },
    });
    pushEntry(allPosDraft, {
      id: "collab-tail",
      kind: "tool_call",
      item: {
        type: "tool_call",
        callId: "collab-tail",
        name: "sp",
        status: "running",
        detail: { type: "collab_agent", receiverThreadIds: ["tail-r"] },
      },
    });
    pushEntry(allPosDraft, {
      id: "optimistic-tail",
      kind: "user_message",
      item: { type: "user_message", text: "tail" },
    });
    moveEntryToTail(allPosDraft, 2, {
      id: "mid",
      kind: "assistant_message",
      item: { type: "assistant_message", messageId: "mid", text: "m2" },
    });
    expect(Array.from(allPosDraft.runningCollabIndices)).toEqual([1, 2]);
    expect(allPosDraft.optimisticUserIndices).toEqual([0, 3]);
    closeEndedCollabLaunchesInDraft(allPosDraft, {
      type: "subagent_roster",
      subagentId: "unmatched",
      status: "ended",
    });
    closeEndedCollabLaunchesInDraft(allPosDraft, {
      type: "subagent_roster",
      subagentId: "lead-r",
      status: "ended",
    });
    expect(Array.from(allPosDraft.runningCollabIndices)).toEqual([2]);

    // 覆盖无 order 结束、无 lastActivityOrder 已有子代理更新、既有 sub_agent 失败收口
    foldSubagentRosterIntoDraft(roster, {
      type: "subagent_roster",
      subagentId: "s-no-ord",
      status: "ended",
    });
    foldSubagentRosterIntoDraft(
      roster,
      {
        type: "subagent_roster",
        subagentId: "s-no-ord",
        status: "running",
      },
      { order: 20 },
    );
    expect(
      roster.subagents.find((s) => s.id === "s-no-ord")?.lastActivityOrder,
    ).toBe(20);
    const noOrdDraft = createCopyOnWriteDraft(
      [],
      [{ id: "bare", prompt: null, ended: false }],
      [],
    );
    foldSubagentRosterIntoDraft(noOrdDraft, {
      type: "tool_call",
      callId: "sa-bare",
      name: "wk",
      status: "failed",
      detail: { type: "sub_agent", childSessionId: "bare" },
    });
    expect(noOrdDraft.subagents[0]?.status).toBe("failed");

    expect(nextSubagentOrderFromDraft(roster, Number.NaN)).toBe(21);
    foldSubagentRosterIntoDraft(roster, {
      type: "tool_call",
      callId: "sa-empty",
      name: "wk",
      status: "completed",
      detail: { type: "sub_agent", childSessionId: "   " },
    });
    foldSubagentRosterIntoDraft(
      roster,
      {
        type: "tool_call",
        callId: "sa-ts",
        subagentId: "sub-ts",
        name: "sh",
        status: "completed",
        detail: { type: "shell", command: "pwd" },
      },
      { order: 1, timestampMs: 0 },
    );
    const tsBefore = roster.subagents;
    foldSubagentRosterIntoDraft(roster, {
      type: "tool_call",
      callId: "sa-ts2",
      subagentId: "sub-ts",
      name: "sh",
      status: "completed",
      detail: { type: "shell", command: "pwd" },
    });
    expect(roster.subagents).toBe(tsBefore);
    const cowRoster = createCopyOnWriteDraft(
      [],
      [
        {
          id: "sub-x",
          prompt: null,
          ended: true,
          live: false,
          lastActivityOrder: 5,
          endedOrder: 30,
          endedAtMs: 99,
        },
        {
          id: "sub-y",
          prompt: null,
          ended: true,
          live: false,
          lastActivityOrder: 12,
          endedOrder: 18,
        },
      ],
      [],
    );
    expect(nextSubagentOrderFromDraft(cowRoster)).toBe(31);
    foldSubagentRosterIntoDraft(
      cowRoster,
      { type: "subagent_roster", subagentId: "sub-x", status: "running" },
      { order: 6, timestampMs: 100 },
    );
    expect(nextSubagentOrderFromDraft(cowRoster)).toBe(19);
    foldSubagentRosterIntoDraft(
      cowRoster,
      { type: "subagent_roster", subagentId: "sub-x", status: "ended" },
      { order: 25, timestampMs: 200 },
    );
    expect(cowRoster.subagents[0]?.endedAtMs).toBe(200);
    const withCtx = messageStreamReducer(createInitialState(), {
      type: "EVENT_BATCH",
      events: [
        {
          event: {
            type: "usage_updated",
            usage: {
              inputTokens: 1,
              outputTokens: 2,
              contextWindowMaxTokens: 100,
              contextWindowUsedTokens: 50,
            },
          },
        },
        {
          event: {
            type: "usage_updated",
            usage: { contextWindowMaxTokens: 200 },
          },
        },
      ],
    });
    expect(withCtx.usage).toEqual({
      inputTokens: 1,
      outputTokens: 2,
      contextWindowMaxTokens: 200,
      contextWindowUsedTokens: 50,
    });

    // 隔离测试：空 runningCollabIndices / optimisticUserIndices 移尾自身、optimistic 替换 optimistic、中间插入与非 ended roster
    const emptyIdxDraft = createEmptyTimelineDraft();
    pushEntry(emptyIdxDraft, {
      id: "plain-0",
      kind: "assistant_message",
      item: { type: "assistant_message", messageId: "p0", text: "a" },
    });
    pushEntry(emptyIdxDraft, {
      id: "plain-1",
      kind: "assistant_message",
      item: { type: "assistant_message", messageId: "p1", text: "b" },
    });
    moveEntryToTail(emptyIdxDraft, 0, {
      id: "collab-new",
      kind: "tool_call",
      item: {
        type: "tool_call",
        callId: "collab-new",
        name: "sp",
        status: "running",
        detail: { type: "collab_agent", receiverThreadIds: ["rn"] },
      },
    });
    expect(Array.from(emptyIdxDraft.runningCollabIndices)).toEqual([1]);
    closeEndedCollabLaunchesInDraft(emptyIdxDraft, {
      type: "assistant_message",
      text: "not-roster",
    });
    closeEndedCollabLaunchesInDraft(emptyIdxDraft, {
      type: "subagent_roster",
      subagentId: "rn",
      status: "running",
    });
    expect(Array.from(emptyIdxDraft.runningCollabIndices)).toEqual([1]);

    const optMoveDraft = createEmptyTimelineDraft();
    pushEntry(optMoveDraft, {
      id: "plain-a",
      kind: "assistant_message",
      item: { type: "assistant_message", messageId: "pa", text: "a" },
    });
    pushEntry(optMoveDraft, {
      id: "plain-b",
      kind: "assistant_message",
      item: { type: "assistant_message", messageId: "pb", text: "b" },
    });
    moveEntryToTail(optMoveDraft, 0, {
      id: "optimistic-tail-new",
      kind: "user_message",
      item: { type: "user_message", text: "hi" },
    });
    expect(optMoveDraft.optimisticUserIndices).toEqual([1]);

    const optMidDraft = createEmptyTimelineDraft();
    pushEntry(optMidDraft, {
      id: "optimistic-0",
      kind: "user_message",
      item: { type: "user_message", text: "0" },
    });
    pushEntry(optMidDraft, {
      id: "m1",
      kind: "assistant_message",
      item: { type: "assistant_message", messageId: "m1", text: "1" },
    });
    pushEntry(optMidDraft, {
      id: "m2",
      kind: "assistant_message",
      item: { type: "assistant_message", messageId: "m2", text: "2" },
    });
    pushEntry(optMidDraft, {
      id: "optimistic-3",
      kind: "user_message",
      item: { type: "user_message", text: "3" },
    });
    replaceEntryAt(optMidDraft, 0, {
      id: "optimistic-0",
      kind: "user_message",
      item: { type: "user_message", text: "0-updated" },
    });
    expect(optMidDraft.optimisticUserIndices).toEqual([0, 3]);
    replaceEntryAt(optMidDraft, 2, {
      id: "optimistic-2",
      kind: "user_message",
      item: { type: "user_message", text: "2" },
    });
    expect(optMidDraft.optimisticUserIndices).toEqual([0, 2, 3]);

    // 隔离测试：HYDRATE hasEarlier / windowStartOffset、RESTORE_ENTRY_BODY 类型保护与 unclaimedUserEcho 认领
    const hyNoStart = messageStreamReducer(createInitialState(), {
      type: "HYDRATE",
      items: [],
      hasEarlier: true,
      windowStartOffset: null,
    });
    expect(hyNoStart.hasEarlierHistory).toBe(false);
    const hyFalseWithStart = messageStreamReducer(createInitialState(), {
      type: "HYDRATE",
      items: [],
      hasEarlier: false,
      windowStartOffset: 100,
    });
    expect(hyFalseWithStart.hasEarlierHistory).toBe(false);
    const hyWithStart = messageStreamReducer(createInitialState(), {
      type: "HYDRATE",
      items: [],
      hasEarlier: true,
      windowStartOffset: 100,
    });
    expect(hyWithStart.hasEarlierHistory).toBe(true);
    expect(hyWithStart.earliestLogOffset).toBe(100);

    const withMsg = messageStreamReducer(createInitialState(), {
      type: "HYDRATE",
      items: [
        {
          item: { type: "user_message", messageId: "u1", text: "hello" },
          turnId: "t1",
        },
        {
          item: {
            type: "tool_call",
            callId: "tc1",
            name: "read",
            status: "completed",
            detail: { type: "read", path: "a.ts" },
          },
          turnId: "t1",
        },
      ],
    });
    expect(
      messageStreamReducer(withMsg, {
        type: "RESTORE_ENTRY_BODY",
        entryId: "u1",
        item: {
          type: "tool_call",
          callId: "u1",
          name: "read",
          status: "completed",
          detail: { type: "read", path: "a.ts", content: "x" },
        },
      }),
    ).toBe(withMsg);
    expect(
      messageStreamReducer(withMsg, {
        type: "RESTORE_ENTRY_BODY",
        entryId: "tc1",
        item: { type: "user_message", text: "wrong" },
      }),
    ).toBe(withMsg);

    const echoState = messageStreamReducer(createInitialState(), {
      type: "EVENT",
      event: {
        type: "timeline",
        item: { type: "user_message", messageId: "echo-1", text: "same" },
        seq: 1,
        timestamp: 1,
      },
    });
    const wrongIdEcho = messageStreamReducer(
      { ...echoState, unclaimedUserEchoId: "other-id" },
      { type: "OPTIMISTIC_USER_MESSAGE", text: "same" },
    );
    expect(wrongIdEcho.entries).toHaveLength(2);
    const wrongTextEcho = messageStreamReducer(echoState, {
      type: "OPTIMISTIC_USER_MESSAGE",
      text: "different",
    });
    expect(wrongTextEcho.entries).toHaveLength(2);
    const claimedEcho = messageStreamReducer(echoState, {
      type: "OPTIMISTIC_USER_MESSAGE",
      text: "same",
    });
    expect(claimedEcho.entries).toHaveLength(1);
    expect(claimedEcho.unclaimedUserEchoId).toBeNull();
  });
});
