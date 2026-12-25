import { describe, expect, it } from "vitest";

import type {
  AgentTimelineItem,
  TimelineHistoryItem,
} from "../agent-stream-types";
import {
  createInitialState,
  messageStreamReducer,
} from "./message-stream-reducer";
import type { MessageStreamState } from "./message-stream-types";

function makeToolCall(
  callId: string,
  status: "running" | "completed" | "failed",
  overrides?: Partial<{
    name: string;
    command: string;
    output: string;
    exitCode: number;
    subagentId: string;
  }>,
): AgentTimelineItem {
  return {
    type: "tool_call",
    callId,
    name: overrides?.name ?? "shell",
    status,
    subagentId: overrides?.subagentId,
    detail: {
      type: "shell",
      command: overrides?.command ?? "",
      ...(overrides?.output !== undefined ? { output: overrides.output } : {}),
      ...(overrides?.exitCode !== undefined
        ? { exitCode: overrides.exitCode }
        : {}),
    },
  };
}

function hydrateBase(
  items: TimelineHistoryItem[],
  opts?: { hasEarlier?: boolean; windowStartOffset?: number | null },
): MessageStreamState {
  return messageStreamReducer(createInitialState(), {
    type: "HYDRATE",
    items,
    hasEarlier: opts?.hasEarlier,
    windowStartOffset: opts?.windowStartOffset,
  });
}

describe("message-stream-prepend", () => {
  it("按顺序前置历史条目并为无 id 条目生成不冲突的 history-* id", () => {
    const initial = hydrateBase(
      [
        {
          turnId: "turn-2",
          logOffset: 500,
          item: { type: "reasoning", text: "当前思考" },
        },
        {
          turnId: "turn-2",
          logOffset: 600,
          item: { type: "assistant_message", text: "当前回复" },
        },
      ],
      { hasEarlier: true, windowStartOffset: 500 },
    );
    const localIds = new Set(initial.entries.map((entry) => entry.id));

    const next = messageStreamReducer(initial, {
      type: "PREPEND_HISTORY",
      hasEarlier: true,
      windowStartOffset: 200,
      items: [
        {
          turnId: "turn-1",
          logOffset: 100,
          item: { type: "user_message", text: "最初的问题" },
        },
        {
          turnId: "turn-1",
          logOffset: 200,
          item: { type: "reasoning", text: "早期思考" },
        },
        {
          turnId: "turn-1",
          logOffset: 200,
          item: { type: "assistant_message", text: "早期回复" },
        },
        {
          turnId: "turn-1",
          logOffset: 300,
          item: { type: "compaction", status: "completed" },
        },
      ],
    });

    expect(next.hasEarlierHistory).toBe(true);
    expect(next.earliestLogOffset).toBe(200);
    expect(next.isLoadingEarlier).toBe(false);
    expect(next.loadEarlierError).toBeNull();
    const ids = next.entries.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of localIds) {
      expect(ids).toContain(id);
    }
    const nonBoundary = next.entries.filter(
      (entry) => entry.kind !== "turn_boundary",
    );
    expect(nonBoundary.map((entry) => entry.id)).toEqual([
      "history-100",
      "history-200",
      "history-200-2",
      "history-300",
      ...initial.entries
        .filter((entry) => entry.kind !== "turn_boundary")
        .map((entry) => entry.id),
    ]);
  });

  it("跨页边界同 callId（前页 running + 当前页 completed）去重合并、补缺且不降级终态", () => {
    const initial = hydrateBase(
      [
        {
          turnId: "turn-1",
          logOffset: 463,
          item: makeToolCall("call-boundary", "completed", {
            name: "tool",
            command: "",
            output: "done",
            exitCode: 0,
          }),
        },
      ],
      { hasEarlier: true, windowStartOffset: 463 },
    );

    const next = messageStreamReducer(initial, {
      type: "PREPEND_HISTORY",
      hasEarlier: false,
      windowStartOffset: null,
      items: [
        {
          turnId: "turn-1",
          logOffset: 400,
          item: makeToolCall("call-early", "completed", {
            command: "echo early",
          }),
        },
        {
          turnId: "turn-1",
          logOffset: 461,
          item: makeToolCall("call-boundary", "running", {
            name: "shell",
            command: "cargo test",
            output: "stale-partial",
          }),
        },
      ],
    });

    const toolEntries = next.entries.filter(
      (entry) => entry.kind === "tool_call",
    );
    expect(toolEntries.map((entry) => entry.id)).toEqual([
      "call-early",
      "call-boundary",
    ]);
    const boundary = toolEntries[1];
    expect(boundary.logOffset).toBe(463);
    expect(boundary.item.type).toBe("tool_call");
    if (boundary.item.type === "tool_call") {
      expect(boundary.item.status).toBe("completed");
      expect(boundary.item.name).toBe("shell");
      expect(boundary.item.detail).toEqual({
        type: "shell",
        command: "cargo test",
        output: "done",
        exitCode: 0,
      });
    }
    expect(next.hasEarlierHistory).toBe(false);
    expect(next.earliestLogOffset).toBeNull();
  });

  it("跨页同 messageId 去重保留较新条目并合并页尾重复 turn_boundary", () => {
    const initial = hydrateBase(
      [
        {
          turnId: "turn-1",
          logOffset: 500,
          item: {
            type: "assistant_message",
            messageId: "msg-1",
            text: "最新完整正文",
          },
        },
        {
          turnId: "turn-1",
          logOffset: 520,
          item: {
            type: "user_message",
            messageId: "user-1",
            text: "最新用户消息",
          },
        },
      ],
      { hasEarlier: true, windowStartOffset: 500 },
    );

    const next = messageStreamReducer(initial, {
      type: "PREPEND_HISTORY",
      hasEarlier: false,
      windowStartOffset: null,
      items: [
        {
          turnId: "turn-1",
          logOffset: 100,
          item: {
            type: "assistant_message",
            messageId: "msg-1",
            text: "旧半截",
          },
        },
        {
          turnId: "turn-1",
          logOffset: 120,
          item: {
            type: "assistant_message",
            messageId: "msg-0",
            text: "早期独立正文",
          },
        },
        {
          turnId: "turn-1",
          logOffset: 140,
          item: {
            type: "user_message",
            messageId: "user-1",
            text: "旧用户消息",
          },
        },
        {
          turnId: "turn-1",
          logOffset: 160,
          item: { type: "compaction", status: "completed" },
        },
      ],
    });

    const boundaries = next.entries.filter(
      (entry) => entry.kind === "turn_boundary",
    );
    expect(boundaries).toHaveLength(1);
    const assistants = next.entries.filter(
      (entry) => entry.kind === "assistant_message",
    );
    expect(assistants).toHaveLength(2);
    expect(assistants[0].id).toBe("msg-0");
    expect(assistants[1].id).toBe("msg-1");
    if (assistants[1].item.type === "assistant_message") {
      expect(assistants[1].item.text).toBe("最新完整正文");
    }
    const users = next.entries.filter((entry) => entry.kind === "user_message");
    expect(users).toHaveLength(1);
    if (users[0].item.type === "user_message") {
      expect(users[0].item.text).toBe("最新用户消息");
    }
  });

  it("忽略历史页中的 subagent_roster 且仅非破坏补全缺失 prompt", () => {
    const initial = hydrateBase(
      [
        {
          turnId: "turn-1",
          logOffset: 500,
          item: {
            type: "subagent_roster",
            subagentId: "sub-1",
            status: "ended",
          },
        },
      ],
      { hasEarlier: true, windowStartOffset: 500 },
    );

    const next = messageStreamReducer(initial, {
      type: "PREPEND_HISTORY",
      hasEarlier: false,
      windowStartOffset: null,
      items: [
        {
          turnId: "turn-1",
          logOffset: 100,
          item: {
            type: "subagent_roster",
            subagentId: "sub-1",
            status: "running",
          },
        },
        {
          turnId: "turn-1",
          logOffset: 150,
          item: {
            type: "tool_call",
            callId: "collab-1",
            name: "collab",
            status: "completed",
            detail: {
              type: "collab_agent",
              senderThreadId: "root",
              receiverThreadIds: ["sub-1"],
              prompt: "分析日志",
            },
          },
        },
        {
          turnId: "turn-1",
          logOffset: 180,
          item: {
            type: "tool_call",
            callId: "sub-launch",
            name: "agent",
            status: "completed",
            detail: {
              type: "sub_agent",
              childSessionId: "sub-2",
            },
          },
        },
      ],
    });

    expect(next.subagents).toHaveLength(1);
    expect(next.subagents[0]).toMatchObject({
      id: "sub-1",
      ended: true,
      status: "ended",
      prompt: "分析日志",
    });
  });

  it("处理 LOAD_EARLIER_START / LOAD_EARLIER_FAILED 并确保 RESTORE 保留分页游标但复位瞬态", () => {
    const seeded = hydrateBase(
      [
        {
          logOffset: 300,
          item: { type: "assistant_message", messageId: "m1", text: "hi" },
        },
      ],
      { hasEarlier: true, windowStartOffset: 300 },
    );
    const loading = messageStreamReducer(seeded, {
      type: "LOAD_EARLIER_START",
    });
    expect(loading.isLoadingEarlier).toBe(true);
    expect(loading.loadEarlierError).toBeNull();

    const failed = messageStreamReducer(loading, {
      type: "LOAD_EARLIER_FAILED",
      error: "读取失败",
    });
    expect(failed.isLoadingEarlier).toBe(false);
    expect(failed.loadEarlierError).toBe("读取失败");

    const restored = messageStreamReducer(createInitialState(), {
      type: "RESTORE",
      state: { ...failed, isLoadingEarlier: true, loadEarlierError: "残留" },
    });
    expect(restored.hasEarlierHistory).toBe(true);
    expect(restored.earliestLogOffset).toBe(300);
    expect(restored.isLoadingEarlier).toBe(false);
    expect(restored.loadEarlierError).toBeNull();
  });

  it("忽略空条目并合并同一历史页内重复的 callId 与 messageId", () => {
    const initial = hydrateBase(
      [
        {
          logOffset: 900,
          item: { type: "assistant_message", messageId: "m-cur", text: "cur" },
        },
      ],
      { hasEarlier: true, windowStartOffset: 900 },
    );
    const next = messageStreamReducer(initial, {
      type: "PREPEND_HISTORY",
      hasEarlier: false,
      windowStartOffset: null,
      items: [
        { item: { type: "assistant_message", text: "   " } },
        { item: { type: "reasoning", text: "" } },
        { item: { type: "user_message", text: "" } },
        { item: { type: "error", message: "  " } },
        { item: { type: "todo", items: [] } },
        {
          logOffset: 100,
          item: makeToolCall("dup-call", "running", { command: "echo hi" }),
        },
        {
          item: makeToolCall("dup-call", "completed", { exitCode: 0 }),
        },
        {
          logOffset: 140,
          item: makeToolCall("dup-call-2", "running", { command: "echo two" }),
        },
        {
          logOffset: 150,
          item: makeToolCall("dup-call-2", "completed", { exitCode: 0 }),
        },
        {
          item: makeToolCall("no-offset-tool", "completed", {
            command: "echo no-off",
          }),
        },
        {
          logOffset: 200,
          item: {
            type: "assistant_message",
            messageId: "dup-msg",
            text: "part1",
          },
        },
        {
          item: {
            type: "assistant_message",
            messageId: "dup-msg",
            text: "part2",
          },
        },
        {
          item: {
            type: "assistant_message",
            messageId: "no-offset-msg",
            text: "no-off",
          },
        },
        {
          item: { type: "compaction", status: "completed" },
        },
        {
          item: { type: "compaction", status: "completed" },
        },
      ],
    });
    const tools = next.entries.filter((e) => e.kind === "tool_call");
    expect(tools).toHaveLength(3);
    expect(tools[0].logOffset).toBe(100);
    expect(tools[1].logOffset).toBe(150);
    expect(tools[2].logOffset).toBeUndefined();
    if (tools[0].item.type === "tool_call") {
      expect(tools[0].item.status).toBe("completed");
      expect(tools[0].item.detail).toEqual({
        type: "shell",
        command: "echo hi",
        exitCode: 0,
      });
    }
    const dupMsgs = next.entries.filter((e) => e.id === "dup-msg");
    expect(dupMsgs).toHaveLength(1);
    if (dupMsgs[0].item.type === "assistant_message") {
      expect(dupMsgs[0].item.text).toBe("part2");
    }
    const compactions = next.entries.filter((e) => e.kind === "compaction");
    expect(compactions).toHaveLength(2);
    expect(new Set(compactions.map((e) => e.id)).size).toBe(2);
  });

  it("HYDRATE 在缺失 windowStartOffset 时强制 hasEarlierHistory 为 false", () => {
    const state = hydrateBase(
      [{ logOffset: 10, item: { type: "user_message", text: "hi" } }],
      { hasEarlier: true, windowStartOffset: null },
    );
    expect(state.hasEarlierHistory).toBe(false);
    expect(state.earliestLogOffset).toBeNull();
  });

  it("多 Turn 跨页合并时消除重复的 turn_boundary（turn-1 + turn-2 与 turn-2）", () => {
    const initial = hydrateBase(
      [
        {
          turnId: "turn-2",
          logOffset: 500,
          item: makeToolCall("tool-2", "completed", { command: "echo 2" }),
        },
      ],
      { hasEarlier: true, windowStartOffset: 500 },
    );
    const next = messageStreamReducer(initial, {
      type: "PREPEND_HISTORY",
      hasEarlier: false,
      windowStartOffset: null,
      items: [
        {
          turnId: "turn-1",
          logOffset: 100,
          item: { type: "user_message", messageId: "u-1", text: "msg-0" },
        },
        {
          turnId: "turn-2",
          logOffset: 200,
          item: makeToolCall("tool-1", "completed", { command: "echo 1" }),
        },
      ],
    });
    const boundaries = next.entries
      .filter((entry) => entry.kind === "turn_boundary")
      .map((entry) => entry.id);
    expect(boundaries).toEqual(["turn:turn-1", "turn:turn-2"]);
  });

  it("enrichExistingToolCall 覆盖空白/tool/具体名称与无变更引用保持", () => {
    const initial = hydrateBase(
      [
        {
          logOffset: 500,
          item: makeToolCall("c-blank", "completed", {
            name: "   ",
            command: "echo a",
            output: "out-a",
            exitCode: 0,
          }),
        },
        {
          logOffset: 510,
          item: makeToolCall("c-specific", "completed", {
            name: "edit",
            command: "echo b",
            output: "out-b",
            exitCode: 0,
          }),
        },
        {
          logOffset: 520,
          item: makeToolCall("c-tool-empty-old", "completed", {
            name: "tool",
            command: "echo c",
            output: "out-c",
            exitCode: 0,
          }),
        },
        {
          logOffset: 530,
          item: makeToolCall("c-same", "completed", {
            name: "shell",
            command: "echo d",
            output: "out-d",
            exitCode: 0,
          }),
        },
        {
          logOffset: 540,
          item: makeToolCall("c-detail-only", "completed", {
            name: "shell",
            command: "",
            output: "out-e",
            exitCode: 0,
          }),
        },
      ],
      { hasEarlier: true, windowStartOffset: 500 },
    );
    const sameRefBefore = initial.entries.find((e) => e.id === "c-same");

    const next = messageStreamReducer(initial, {
      type: "PREPEND_HISTORY",
      hasEarlier: false,
      windowStartOffset: 200,
      items: [
        {
          logOffset: 100,
          item: makeToolCall("c-blank", "running", {
            name: "shell",
            command: "echo a",
          }),
        },
        {
          logOffset: 110,
          item: makeToolCall("c-specific", "running", {
            name: "shell",
            command: "echo b",
          }),
        },
        {
          logOffset: 120,
          item: makeToolCall("c-tool-empty-old", "running", {
            name: "   ",
            command: "echo c",
          }),
        },
        {
          logOffset: 130,
          item: makeToolCall("c-same", "running", {
            name: "shell",
            command: "echo d",
          }),
        },
        {
          logOffset: 140,
          item: makeToolCall("c-detail-only", "running", {
            name: "shell",
            command: "echo e",
          }),
        },
      ],
    });

    expect(next.hasEarlierHistory).toBe(false);
    expect(next.earliestLogOffset).toBeNull();
    const byId = new Map(next.entries.map((e) => [e.id, e]));
    expect(byId.get("c-blank")?.item).toMatchObject({ name: "shell" });
    expect(byId.get("c-specific")?.item).toMatchObject({ name: "edit" });
    expect(byId.get("c-tool-empty-old")?.item).toMatchObject({ name: "tool" });
    expect(byId.get("c-same")).toBe(sameRefBefore);
    expect(byId.get("c-detail-only")?.item).toMatchObject({
      name: "shell",
      detail: {
        type: "shell",
        command: "echo e",
        output: "out-e",
        exitCode: 0,
      },
    });
  });

  it("mergeSubagentMetadataOnly 忽略未知 id、空白 prompt 且不覆写已有 prompt", () => {
    const initial = messageStreamReducer(createInitialState(), {
      type: "HYDRATE",
      items: [
        {
          logOffset: 500,
          item: {
            type: "subagent_roster",
            subagentId: "sub-existing",
            status: "ended",
          },
        },
        {
          logOffset: 505,
          item: {
            type: "tool_call",
            callId: "collab-existing",
            name: "collab",
            status: "completed",
            detail: {
              type: "collab_agent",
              senderThreadId: "root",
              receiverThreadIds: ["sub-existing"],
              prompt: "已有提示",
            },
          },
        },
        {
          logOffset: 510,
          item: {
            type: "subagent_roster",
            subagentId: "sub-empty-prompt",
            status: "ended",
          },
        },
      ],
      hasEarlier: false,
      windowStartOffset: 200,
    });
    expect(initial.hasEarlierHistory).toBe(false);
    expect(initial.earliestLogOffset).toBeNull();

    const next = messageStreamReducer(initial, {
      type: "PREPEND_HISTORY",
      hasEarlier: true,
      windowStartOffset: null,
      items: [
        {
          logOffset: 100,
          item: {
            type: "tool_call",
            callId: "collab-unknown-and-keep",
            name: "collab",
            status: "completed",
            detail: {
              type: "collab_agent",
              senderThreadId: "root",
              receiverThreadIds: ["sub-missing", "sub-existing", "  "],
              prompt: "新提示不应覆盖",
            },
          },
        },
        {
          logOffset: 110,
          item: {
            type: "tool_call",
            callId: "collab-blank-prompt",
            name: "collab",
            status: "completed",
            detail: {
              type: "collab_agent",
              senderThreadId: "root",
              receiverThreadIds: ["sub-empty-prompt"],
              prompt: "   ",
            },
          },
        },
      ],
    });
    expect(next.hasEarlierHistory).toBe(false);
    expect(next.earliestLogOffset).toBeNull();
    const withUndefinedOffset = messageStreamReducer(initial, {
      type: "PREPEND_HISTORY",
      hasEarlier: true,
      windowStartOffset: undefined,
      items: [],
    });
    expect(withUndefinedOffset.hasEarlierHistory).toBe(false);
    expect(withUndefinedOffset.earliestLogOffset).toBeNull();
    expect(next.subagents.map((s) => ({ id: s.id, prompt: s.prompt }))).toEqual(
      [
        { id: "sub-existing", prompt: "已有提示" },
        { id: "sub-empty-prompt", prompt: null },
      ],
    );
  });

  it("无 turnId 历史项不插入 turn:unknown 边界，连续不同 turnId 各自保留边界", () => {
    const initial = hydrateBase(
      [
        {
          logOffset: 500,
          item: { type: "assistant_message", messageId: "m-end", text: "end" },
        },
      ],
      { hasEarlier: true, windowStartOffset: 500 },
    );
    const next = messageStreamReducer(initial, {
      type: "PREPEND_HISTORY",
      hasEarlier: false,
      windowStartOffset: null,
      items: [
        {
          turnId: "t-a",
          logOffset: 105,
          item: { type: "assistant_message", text: "   " },
        },
        {
          turnId: "t-a",
          logOffset: 106,
          item: { type: "assistant_message", text: "   " },
        },
        {
          turnId: "t-b",
          logOffset: 120,
          item: { type: "user_message", messageId: "ub", text: "B" },
        },
        {
          logOffset: 125,
          item: { type: "user_message", messageId: "uc", text: "C无turn" },
        },
      ],
    });
    expect(
      next.entries.filter((e) => e.kind === "turn_boundary").map((e) => e.id),
    ).toEqual(["turn:t-b"]);

    // 明确验证 appendTurnBoundary：连续不同 turnId 不被误判为同边界去重；无 turnId 首项后紧接有 turnId 项仅有一个边界
    const twoTurns = messageStreamReducer(initial, {
      type: "PREPEND_HISTORY",
      hasEarlier: false,
      windowStartOffset: null,
      items: [
        {
          logOffset: 90,
          item: { type: "user_message", text: "无 turnId 首项" },
        },
        {
          turnId: "t-1",
          logOffset: 100,
          item: { type: "user_message", messageId: "u1", text: "1" },
        },
        {
          turnId: "t-2",
          logOffset: 110,
          item: { type: "user_message", messageId: "u2", text: "2" },
        },
      ],
    });
    expect(
      twoTurns.entries
        .filter((e) => e.kind === "turn_boundary")
        .map((e) => e.id),
    ).toEqual(["turn:t-1", "turn:t-2"]);
    expect(twoTurns.entries[0]?.kind).toBe("user_message");
  });

  it("appendTurnBoundary 在相邻两个不同 turnId 之间保留双方边界并覆盖无 turnId 与裸 item", async () => {
    const { appendTurnBoundary, asHistoryItem } =
      await import("./message-stream-prepend");
    const afterFirst = appendTurnBoundary([], "turn-1");
    const afterSame = appendTurnBoundary(afterFirst, "turn-1");
    const afterSecond = appendTurnBoundary(afterSame, "turn-2");
    expect(afterFirst).toHaveLength(1);
    expect(afterSame).toBe(afterFirst);
    expect(afterSecond.map((entry) => entry.id)).toEqual([
      "turn:turn-1",
      "turn:turn-2",
    ]);
    expect(appendTurnBoundary([], null)[0]?.id).toBe("turn:unknown");
    expect(asHistoryItem({ type: "compaction", status: "completed" })).toEqual({
      item: { type: "compaction", status: "completed" },
    });
  });

  it("mergeSubagentMetadataOnly 不会用空白 prompt 覆写未设 prompt 的子代理（保留 null）", () => {
    const initial = messageStreamReducer(createInitialState(), {
      type: "HYDRATE",
      items: [
        {
          logOffset: 100,
          item: {
            type: "subagent_roster",
            subagentId: "sub-null",
            status: "ended",
          },
        },
      ],
      hasEarlier: true,
      windowStartOffset: 100,
    });
    const next = messageStreamReducer(initial, {
      type: "PREPEND_HISTORY",
      hasEarlier: false,
      windowStartOffset: null,
      items: [
        {
          logOffset: 50,
          item: {
            type: "tool_call",
            callId: "c-blank-p",
            name: "collab",
            status: "completed",
            detail: {
              type: "collab_agent",
              senderThreadId: "root",
              receiverThreadIds: ["sub-null"],
              prompt: "   ",
            },
          },
        },
      ],
    });
    expect(next.subagents[0]?.prompt).toBeNull();
  });
});
