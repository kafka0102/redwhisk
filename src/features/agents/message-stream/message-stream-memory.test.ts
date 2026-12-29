import { describe, expect, it } from "vitest";

import {
  enforceWindowMemoryBudget,
  estimateEntriesBytes,
  estimateEntryBytes,
  MAX_SESSION_WINDOW_BYTES,
  MAX_SESSION_WINDOW_ENTRIES,
  MAX_TOTAL_CACHE_BYTES,
  mergeSubagentSummariesIntoRoster,
  pruneRuntimeReasoningEntries,
  RUNTIME_COMPACT_MAX_REASONING_BYTES,
  RUNTIME_COMPACT_MAX_REASONING_COUNT,
  RUNTIME_REASONING_COMPACT_THRESHOLD_BYTES,
} from "./message-stream-memory";
import type {
  MessageStreamEntry,
  SubagentRosterEntry,
} from "./message-stream-types";

function makeAssistantEntry(
  id: string,
  text: string,
  logOffset?: number,
): MessageStreamEntry {
  return {
    id,
    kind: "assistant_message",
    item: { type: "assistant_message", messageId: id, text },
    ...(logOffset !== undefined ? { logOffset } : {}),
  };
}

function makeReasoningEntry(
  id: string,
  text: string,
  durationMs?: number,
  logOffset?: number,
): MessageStreamEntry {
  return {
    id,
    kind: "reasoning",
    item: {
      type: "reasoning",
      text,
      ...(durationMs !== undefined ? { durationMs } : {}),
    },
    ...(logOffset !== undefined ? { logOffset } : {}),
  };
}

describe("message-stream-memory 常量与估算", () => {
  it("导出与 Spec 对齐的内存与推理裁剪常量", () => {
    expect(MAX_SESSION_WINDOW_ENTRIES).toBe(300);
    expect(MAX_SESSION_WINDOW_BYTES).toBe(16 * 1024 * 1024);
    expect(MAX_TOTAL_CACHE_BYTES).toBe(32 * 1024 * 1024);
    expect(RUNTIME_REASONING_COMPACT_THRESHOLD_BYTES).toBe(10 * 1024 * 1024);
    expect(RUNTIME_COMPACT_MAX_REASONING_COUNT).toBe(5);
    expect(RUNTIME_COMPACT_MAX_REASONING_BYTES).toBe(1024 * 1024);
  });

  it("estimateEntryBytes 按 UTF-16 字符数 × 2 + 结构开销估算所有条目类型", () => {
    const user: MessageStreamEntry = {
      id: "u1",
      kind: "user_message",
      item: {
        type: "user_message",
        messageId: "u1",
        text: "hello",
        attachments: [
          { path: "/tmp/a.png", displayName: "a.png", kind: "image" },
        ],
      },
    };
    const shell: MessageStreamEntry = {
      id: "t-shell",
      kind: "tool_call",
      item: {
        type: "tool_call",
        callId: "t-shell",
        name: "bash",
        status: "completed",
        error: "warn",
        detail: { type: "shell", command: "ls", output: "abcd" },
      },
    };
    const read: MessageStreamEntry = {
      id: "t-read",
      kind: "tool_call",
      item: {
        type: "tool_call",
        callId: "t-read",
        name: "read",
        status: "completed",
        detail: { type: "read", path: "/a", content: "123456" },
      },
    };
    const edit: MessageStreamEntry = {
      id: "t-edit",
      kind: "tool_call",
      item: {
        type: "tool_call",
        callId: "t-edit",
        name: "edit",
        status: "completed",
        detail: { type: "edit", path: "/a", diff: "+line" },
      },
    };
    const write: MessageStreamEntry = {
      id: "t-write",
      kind: "tool_call",
      item: {
        type: "tool_call",
        callId: "t-write",
        name: "write",
        status: "completed",
        detail: { type: "write", path: "/a", content: "body" },
      },
    };
    const search: MessageStreamEntry = {
      id: "t-search",
      kind: "tool_call",
      item: {
        type: "tool_call",
        callId: "t-search",
        name: "search",
        status: "completed",
        detail: {
          type: "search",
          query: "foo",
          mode: "content",
          matches: ["m1", "m2"],
        },
      },
    };
    const plan: MessageStreamEntry = {
      id: "t-plan",
      kind: "tool_call",
      item: {
        type: "tool_call",
        callId: "t-plan",
        name: "plan",
        status: "completed",
        detail: { type: "plan", text: "step1" },
      },
    };
    const collab: MessageStreamEntry = {
      id: "t-collab",
      kind: "tool_call",
      item: {
        type: "tool_call",
        callId: "t-collab",
        name: "collab",
        status: "completed",
        detail: {
          type: "collab_agent",
          prompt: "do work",
          receiverThreadIds: ["sub-1"],
        },
      },
    };
    const unknown: MessageStreamEntry = {
      id: "t-unk",
      kind: "tool_call",
      item: {
        type: "tool_call",
        callId: "t-unk",
        name: "unk",
        status: "completed",
        detail: { type: "unknown", rawInput: "in", rawOutput: "out" },
      },
    };
    const subAgent: MessageStreamEntry = {
      id: "t-sub",
      kind: "tool_call",
      item: {
        type: "tool_call",
        callId: "t-sub",
        name: "sub",
        status: "completed",
        detail: { type: "sub_agent", childSessionId: "child-1" },
      },
    };
    const todo: MessageStreamEntry = {
      id: "todo-1",
      kind: "todo",
      item: { type: "todo", items: [{ text: "task", completed: false }] },
    };
    const err: MessageStreamEntry = {
      id: "err-1",
      kind: "error",
      item: { type: "error", message: "boom" },
    };
    const roster: MessageStreamEntry = {
      id: "roster-1",
      kind: "subagent_roster",
      item: { type: "subagent_roster", subagentId: "sub-1", status: "running" },
    };
    const compaction: MessageStreamEntry = {
      id: "comp-1",
      kind: "compaction",
      item: { type: "compaction", status: "completed" },
    };
    const small = makeAssistantEntry("a1", "a");
    const large = makeAssistantEntry("a2", "a".repeat(1000));

    expect(estimateEntryBytes(large) - estimateEntryBytes(small)).toBe(999 * 2);
    expect(estimateEntryBytes(user)).toBeGreaterThan(
      estimateEntryBytes(makeAssistantEntry("u", "hello")),
    );
    for (const entry of [
      shell,
      read,
      edit,
      write,
      search,
      plan,
      collab,
      unknown,
      subAgent,
      todo,
      err,
      roster,
      compaction,
    ]) {
      expect(estimateEntryBytes(entry)).toBeGreaterThan(0);
    }
    expect(estimateEntriesBytes([small, large])).toBe(
      estimateEntryBytes(small) + estimateEntryBytes(large),
    );
  });
});

describe("pruneRuntimeReasoningEntries 推理裁剪矩阵", () => {
  it("readOnly === true 时移除全部 reasoning 并置 omitted = true", () => {
    const entries = [
      makeReasoningEntry("r1", "active", undefined),
      makeAssistantEntry("a1", "answer"),
      makeReasoningEntry("r2", "done", 120),
    ];
    const result = pruneRuntimeReasoningEntries(entries, {
      readOnly: true,
      logSizeBytes: 100,
    });
    expect(result.omitted).toBe(true);
    expect(result.entries.map((e) => e.id)).toEqual(["a1"]);

    const withoutReasoning = pruneRuntimeReasoningEntries(
      [makeAssistantEntry("a1", "ok")],
      { readOnly: true, logSizeBytes: 100 },
    );
    expect(withoutReasoning.omitted).toBe(false);
    expect(withoutReasoning.entries).toHaveLength(1);
  });

  it("非只读且 logSizeBytes < 10 MiB（含缺省）时保留全部 reasoning", () => {
    const entries = Array.from({ length: 8 }, (_, idx) =>
      makeReasoningEntry(`r${idx}`, "think", 10),
    );
    const result = pruneRuntimeReasoningEntries(entries, {
      readOnly: false,
      logSizeBytes: RUNTIME_REASONING_COMPACT_THRESHOLD_BYTES - 1,
    });
    expect(result.omitted).toBe(false);
    expect(result.entries).toBe(entries);

    const omittedSize = pruneRuntimeReasoningEntries(entries, {});
    expect(omittedSize.omitted).toBe(false);
    expect(omittedSize.entries).toBe(entries);
  });

  it("非只读且 logSizeBytes >= 10 MiB 时保留全部活跃 reasoning + 最新最多 5 条已完成 reasoning", () => {
    const entries = [
      makeReasoningEntry("r-active-old", "still thinking", undefined),
      ...Array.from({ length: 7 }, (_, idx) =>
        makeReasoningEntry(`r-done-${idx}`, `done-${idx}`, 50),
      ),
      makeReasoningEntry("r-active-new", "live thinking", undefined),
    ];
    const result = pruneRuntimeReasoningEntries(entries, {
      readOnly: false,
      logSizeBytes: RUNTIME_REASONING_COMPACT_THRESHOLD_BYTES,
    });
    expect(result.omitted).toBe(true);
    expect(result.entries.map((e) => e.id)).toEqual([
      "r-active-old",
      "r-done-2",
      "r-done-3",
      "r-done-4",
      "r-done-5",
      "r-done-6",
      "r-active-new",
    ]);
  });

  it("非只读且 >= 10 MiB 时已完成 reasoning 累计估算字节超 1 MiB 会裁剪更早条目", () => {
    // 每条 300_000 个 UTF-16 字符 ≈ 600 KiB：最新 1 条保留，第 2 条超 1 MiB 被裁。
    const bigText = "x".repeat(300_000);
    const entries = [
      makeReasoningEntry("r-old", bigText, 10),
      makeReasoningEntry("r-new", bigText, 10),
      makeReasoningEntry("r-active", "running", undefined),
    ];
    const result = pruneRuntimeReasoningEntries(entries, {
      readOnly: false,
      logSizeBytes: RUNTIME_REASONING_COMPACT_THRESHOLD_BYTES + 1,
    });
    expect(result.omitted).toBe(true);
    expect(result.entries.map((e) => e.id)).toEqual(["r-new", "r-active"]);
  });

  it("非只读且 >= 10 MiB 但未超限时不置 omitted", () => {
    const entries = [
      makeReasoningEntry("r1", "ok", 10),
      makeReasoningEntry("r2", "ok", 20),
    ];
    const result = pruneRuntimeReasoningEntries(entries, {
      readOnly: false,
      logSizeBytes: RUNTIME_REASONING_COMPACT_THRESHOLD_BYTES,
    });
    expect(result.omitted).toBe(false);
    expect(result.entries).toBe(entries);
  });
});

describe("enforceWindowMemoryBudget 双向硬上限裁剪", () => {
  it("未超出 300 条且未超出 16 MiB 时原样返回", () => {
    const entries = [makeAssistantEntry("a1", "hi", 10)];
    const result = enforceWindowMemoryBudget(entries, "trim_head");
    expect(result.trimmed).toBe(false);
    expect(result.boundaryOffset).toBeNull();
    expect(result.entries).toBe(entries);
    expect(result.estimatedBytes).toBe(estimateEntriesBytes(entries));
  });

  it("trim_tail 超出 300 条时从尾部移除并返回新区间最大有效 logOffset", () => {
    const entries = Array.from({ length: 305 }, (_, i) =>
      makeAssistantEntry(`a-${i}`, "msg", (i + 1) * 100),
    );
    const result = enforceWindowMemoryBudget(entries, "trim_tail");
    expect(result.trimmed).toBe(true);
    expect(result.entries).toHaveLength(300);
    expect(result.entries[0].id).toBe("a-0");
    expect(result.entries[299].id).toBe("a-299");
    expect(result.boundaryOffset).toBe(300 * 100);
  });

  it("trim_head 超出 300 条时从头部移除并返回新区间最小有效 logOffset", () => {
    const entries = Array.from({ length: 305 }, (_, i) =>
      makeAssistantEntry(`a-${i}`, "msg", (i + 1) * 100),
    );
    const result = enforceWindowMemoryBudget(entries, "trim_head");
    expect(result.trimmed).toBe(true);
    expect(result.entries).toHaveLength(300);
    expect(result.entries[0].id).toBe("a-5");
    expect(result.entries[299].id).toBe("a-304");
    expect(result.boundaryOffset).toBe(6 * 100);
  });

  it("超出 16 MiB 时按字节裁剪且保底至少保留 1 条", () => {
    const huge = "z".repeat(5 * 1024 * 1024); // ≈ 10 MiB UTF-16
    const entries = [
      makeAssistantEntry("h1", huge, 1000),
      makeAssistantEntry("h2", huge, 2000),
    ];
    const headTrim = enforceWindowMemoryBudget(entries, "trim_head");
    expect(headTrim.trimmed).toBe(true);
    expect(headTrim.entries.map((e) => e.id)).toEqual(["h2"]);
    expect(headTrim.boundaryOffset).toBe(2000);

    const tailTrim = enforceWindowMemoryBudget(entries, "trim_tail");
    expect(tailTrim.trimmed).toBe(true);
    expect(tailTrim.entries.map((e) => e.id)).toEqual(["h1"]);
    expect(tailTrim.boundaryOffset).toBe(1000);
  });

  it("无有效 logOffset 时 boundaryOffset 返回 null", () => {
    const entries = Array.from({ length: 301 }, (_, i) =>
      makeAssistantEntry(`no-offset-${i}`, "msg"),
    );
    expect(
      enforceWindowMemoryBudget(entries, "trim_head").boundaryOffset,
    ).toBeNull();
    expect(
      enforceWindowMemoryBudget(entries, "trim_tail").boundaryOffset,
    ).toBeNull();
  });
});

describe("mergeSubagentSummariesIntoRoster 无损合并", () => {
  it("保留既有本地 title / prompt / 实时 latestSummary 并合并新摘要", () => {
    const roster: SubagentRosterEntry[] = [
      {
        id: "sub-1",
        prompt: "Inspect repo",
        title: "Inspector",
        ended: false,
        live: true,
        status: "running",
        latestSummary: "bash: git status",
        lastActivityOrder: 10,
        startedAtMs: 1000,
      },
    ];
    const merged = mergeSubagentSummariesIntoRoster(roster, [
      {
        subagentId: "sub-1",
        status: "ended",
        latestSummary: "old summary",
        startedAtMs: 900,
        endedAtMs: 2000,
        lastActivityOrder: 5,
      },
      {
        subagentId: "sub-2",
        status: "running",
        latestSummary: "read: src/app.ts",
        startedAtMs: 1500,
        endedAtMs: null,
        lastActivityOrder: 12,
      },
    ]);

    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({
      id: "sub-1",
      prompt: "Inspect repo",
      title: "Inspector",
      ended: true,
      live: false,
      status: "ended",
      latestSummary: "bash: git status",
      startedAtMs: 1000,
      endedAtMs: 2000,
      lastActivityOrder: 10,
    });
    expect(merged[1]).toMatchObject({
      id: "sub-2",
      prompt: null,
      ended: false,
      live: true,
      status: "running",
      latestSummary: "read: src/app.ts",
      startedAtMs: 1500,
      lastActivityOrder: 12,
    });
  });

  it("空摘要列表直接返回原数组引用", () => {
    const roster: SubagentRosterEntry[] = [
      { id: "sub-1", prompt: null, ended: false },
    ];
    expect(mergeSubagentSummariesIntoRoster(roster, undefined)).toBe(roster);
    expect(mergeSubagentSummariesIntoRoster(roster, [])).toBe(roster);
  });

  it("处理空白 subagentId、新结束条目、运行中摘要更新、无摘要/无序回落", () => {
    const roster: SubagentRosterEntry[] = [
      {
        id: "sub-live",
        prompt: "p",
        ended: false,
        live: true,
        status: "running",
        latestSummary: "init",
        lastActivityOrder: 2,
      },
      {
        id: "sub-no-order",
        prompt: null,
        ended: false,
        live: true,
        status: "running",
        latestSummary: "kept-local",
      },
      {
        id: "sub-keep-order",
        prompt: null,
        ended: false,
        live: true,
        status: "running",
        latestSummary: "local-5",
        lastActivityOrder: 5,
      },
    ];
    const merged = mergeSubagentSummariesIntoRoster(roster, [
      { subagentId: "   ", status: "running" },
      { subagentId: "sub-ended-new", status: "ended", endedAtMs: 5000 },
      {
        subagentId: "sub-live",
        status: "running",
        latestSummary: "newer cmd",
        lastActivityOrder: 9,
        startedAtMs: 100,
      },
      {
        subagentId: "sub-no-order",
        status: "running",
        latestSummary: "   ",
        lastActivityOrder: 7,
      },
      {
        subagentId: "sub-keep-order",
        status: "running",
      },
    ]);
    expect(merged).toHaveLength(4);
    expect(merged.find((s) => s.id === "sub-ended-new")).toMatchObject({
      ended: true,
      live: false,
      status: "ended",
      endedAtMs: 5000,
      latestSummary: undefined,
    });
    expect(merged.find((s) => s.id === "sub-live")).toMatchObject({
      ended: false,
      live: true,
      status: "running",
      latestSummary: "newer cmd",
      lastActivityOrder: 9,
      startedAtMs: 100,
      endedAtMs: undefined,
    });
    expect(merged.find((s) => s.id === "sub-no-order")).toMatchObject({
      latestSummary: "kept-local",
      lastActivityOrder: 7,
      endedAtMs: undefined,
    });
    expect(merged.find((s) => s.id === "sub-keep-order")).toMatchObject({
      latestSummary: "local-5",
      lastActivityOrder: 5,
    });
  });

  it("既有已结束且带 endedAtMs 的条目合并新 ended 摘要时保留原 endedAtMs", () => {
    const roster: SubagentRosterEntry[] = [
      {
        id: "sub-done",
        prompt: null,
        ended: true,
        live: false,
        status: "ended",
        endedAtMs: 1234,
        latestSummary: "local",
        lastActivityOrder: 3,
      },
    ];
    const merged = mergeSubagentSummariesIntoRoster(roster, [
      {
        subagentId: "sub-done",
        status: "ended",
        endedAtMs: 9999,
        latestSummary: "updated",
        lastActivityOrder: 4,
      },
    ]);
    expect(merged[0].endedAtMs).toBe(1234);
    expect(merged[0].latestSummary).toBe("updated");
    expect(merged[0].lastActivityOrder).toBe(4);
  });

  it("既有 ended 条目遇 running 摘要仍保持 ended；空白本地摘要不覆盖新摘要", () => {
    const roster: SubagentRosterEntry[] = [
      {
        id: "sub-ended",
        prompt: null,
        ended: true,
        live: false,
        status: "ended",
        latestSummary: "   ",
        lastActivityOrder: 10,
      },
      {
        id: "sub-undef",
        prompt: null,
        ended: false,
        live: true,
        status: "running",
        lastActivityOrder: 10,
      },
    ];
    const merged = mergeSubagentSummariesIntoRoster(roster, [
      {
        subagentId: "sub-ended",
        status: "running",
        latestSummary: "from-summary",
        lastActivityOrder: 1,
      },
      {
        subagentId: "sub-undef",
        status: "running",
        latestSummary: "fresh",
        lastActivityOrder: 1,
      },
    ]);
    expect(merged[0]).toMatchObject({
      ended: true,
      live: false,
      status: "ended",
      latestSummary: "from-summary",
    });
    expect(merged[1]).toMatchObject({
      latestSummary: "fresh",
    });
  });

  it("乱序 logOffset 下 trim_tail 取最大有效偏移、trim_head 取最小有效偏移", () => {
    const entries = [
      makeAssistantEntry("a-0", "m", 300),
      ...Array.from({ length: 299 }, (_, i) =>
        makeAssistantEntry(`a-${i + 1}`, "m", 100 + i),
      ),
      makeAssistantEntry("a-300", "m", 500),
    ];
    const tailTrim = enforceWindowMemoryBudget(entries, "trim_tail");
    expect(tailTrim.boundaryOffset).toBe(398);

    const entriesHead = [
      makeAssistantEntry("h-0", "m", 10),
      makeAssistantEntry("h-1", "m", 400),
      makeAssistantEntry("h-2", "m", 50),
      ...Array.from({ length: 298 }, (_, i) =>
        makeAssistantEntry(`h-${i + 3}`, "m", 200 + i),
      ),
    ];
    const headTrim = enforceWindowMemoryBudget(entriesHead, "trim_head");
    expect(headTrim.boundaryOffset).toBe(50);

    // 乱序且末项更小、以及全负偏移均需正确取 maxValidLogOffset
    const unorderedTail = [
      makeAssistantEntry("u-0", "m", 500),
      ...Array.from({ length: 299 }, (_, i) =>
        makeAssistantEntry(`u-${i + 1}`, "m", 100),
      ),
      makeAssistantEntry("u-300", "m", 999),
    ];
    expect(
      enforceWindowMemoryBudget(unorderedTail, "trim_tail").boundaryOffset,
    ).toBe(500);

    const negativeOffsets = Array.from({ length: 301 }, (_, i) =>
      makeAssistantEntry(`n-${i}`, "m", -10 - i),
    );
    expect(
      enforceWindowMemoryBudget(negativeOffsets, "trim_tail").boundaryOffset,
    ).toBe(-10);
  });
});
