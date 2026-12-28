import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  AgentStreamEvent,
  AgentTimelineItem,
  TimelineHistoryItem,
} from "../agent-stream-types";
import * as foldModule from "./message-stream-fold";
import {
  applyWindowBudgetToState,
  maxValidLogOffset,
} from "./message-stream-memory";
import {
  createInitialState,
  messageStreamReducer,
} from "./message-stream-reducer";
import { isEmptyToolCall } from "./message-stream-tool-call-empty";
import { mergeToolCallDetail } from "./message-stream-tool-detail";
import type {
  MessageStreamEntry,
  MessageStreamState,
  SubagentRosterEntry,
} from "./message-stream-types";
import * as outputSourceModule from "./output-source";
import { normalizeMessageText } from "./user-echo-claim";

type ToolItem = Extract<AgentTimelineItem, { type: "tool_call" }>;
type QueuedEvent = { event: AgentStreamEvent; logOffset?: number };

function tool(callId: string, overrides: Partial<ToolItem> = {}): ToolItem {
  return {
    type: "tool_call",
    callId,
    name: "read",
    detail: {
      type: "read",
      path: `src/${callId}.ts`,
      content: `body-${callId}`,
    },
    status: "completed",
    ...overrides,
  };
}

function tl(
  item: AgentTimelineItem,
  seq: number,
  timestamp = seq,
  logOffset?: number,
): QueuedEvent {
  return { event: { type: "timeline", item, seq, timestamp }, logOffset };
}

function buildMixedHydrateItems(turnCount: number): TimelineHistoryItem[] {
  const items: TimelineHistoryItem[] = [
    {
      item: {
        type: "assistant_message",
        messageId: "boot",
        text: "Codex ready",
      },
      turnId: "t-0",
      logOffset: 10,
    },
    {
      item: { type: "user_message", text: "   " },
      turnId: "t-0",
      logOffset: 20,
    },
    {
      item: {
        type: "subagent_roster",
        subagentId: "pre-sub",
        status: "running",
      },
      turnId: "t-0",
      logOffset: 30,
    },
  ];
  for (let t = 1; t <= turnCount; t += 1) {
    const turnId = `t-${t}`;
    const base = t * 10_000;
    const add = (item: AgentTimelineItem, off?: number) => {
      items.push(
        off === undefined ? { item, turnId } : { item, turnId, logOffset: off },
      );
    };
    add(
      { type: "user_message", messageId: `u-${t}`, text: `question ${t}` },
      base + 1,
    );
    if (t % 7 === 0)
      add({ type: "user_message", text: `  question ${t}  ` }, base + 2);
    if (t % 11 === 0) {
      add({ type: "user_message", text: `echo-${t}` }, base + 3);
      add({ type: "user_message", text: `echo-${t}\r\n` }, base + 4);
    }
    add(
      { type: "assistant_message", messageId: `a-${t}`, text: `draft ${t}` },
      base + 10,
    );
    add({ type: "reasoning", text: `think ${t}`, durationMs: 120 }, base + 20);
    add({ type: "reasoning", text: `  think ${t}\r\n` });
    add(
      { type: "assistant_message", messageId: `a-${t}`, text: `final ${t}` },
      base + 30,
    );
    add(
      tool(`c-${t}`, {
        name: "shell",
        status: "running",
        detail: { type: "shell", command: `echo ${t}` },
      }),
      base + 40,
    );
    add(
      tool(`c-${t}`, {
        name: "tool",
        status: "completed",
        detail: { type: "shell", command: "", output: `out-${t}`, exitCode: 0 },
      }),
    );
    add(
      tool(`c-${t}`, {
        name: "read",
        status: "running",
        detail: { type: "read", path: "", content: "late-content" },
      }),
    );
    add(
      {
        type: "tool_call",
        callId: `collab-${t}`,
        name: "spawn_agent",
        status: "running",
        detail: {
          type: "collab_agent",
          prompt: `worker ${t}`,
          receiverThreadIds: [`sub-${t}`],
        },
      },
      base + 50,
    );
    add(
      {
        type: "assistant_message",
        messageId: `sub-msg-${t}`,
        subagentId: `sub-${t}`,
        text: `sub output ${t}`,
      },
      base + 55,
    );
    add(
      t % 2 === 0
        ? { type: "subagent_roster", subagentId: `sub-${t}`, status: "ended" }
        : {
            type: "tool_call",
            callId: `collab-${t}`,
            name: "spawn_agent",
            status: "completed",
            detail: { type: "collab_agent", prompt: "", receiverThreadIds: [] },
          },
      t % 2 === 0 ? base + 60 : base + 61,
    );
    add({ type: "todo", items: [{ text: `step ${t}a`, completed: false }] });
    add({ type: "todo", items: [{ text: `step ${t}b`, completed: true }] });
    if (t % 5 === 0) add({ type: "error", message: `err ${t}` });
    if (t % 6 === 0) add({ type: "compaction", status: "completed" });
    if (t % 9 === 0)
      add({ type: "assistant_message", text: `anon assistant ${t}` });
    add(
      {
        type: "tool_call",
        callId: `child-${t}`,
        name: "task_runner",
        status: t % 4 === 0 ? "failed" : t % 4 === 1 ? "canceled" : "completed",
        detail: { type: "sub_agent", childSessionId: `cs-${t}` },
      },
      base + 70,
    );
  }
  return items;
}

function makeReferenceHydrate(
  items: TimelineHistoryItem[],
  expandedEntryIds: string[],
): MessageStreamState {
  const {
    foldColdCollapsibleEntries,
    isColdCollapsibleEntry,
    stripToolCallBody,
  } = foldModule;
  const { closeEndedCollabLaunches, foldSubagentRoster } = outputSourceModule;
  let entries: MessageStreamEntry[] = [];
  let subagents: SubagentRosterEntry[] = [];
  let turnId: string | null = null;
  const sid = (id: string, sub?: string) => (sub ? `${sub}:${id}` : id);
  const putAt = (
    list: MessageStreamEntry[],
    idx: number,
    val: MessageStreamEntry,
  ) => list.map((e, k) => (k === idx ? val : e));
  const withOff = (
    e: MessageStreamEntry,
    off?: number | null,
    prev?: number,
  ): MessageStreamEntry => {
    const resolved = off ?? prev;
    return resolved == null ? e : { ...e, logOffset: resolved };
  };
  const lastIdx = (
    list: MessageStreamEntry[],
    p: (e: MessageStreamEntry) => boolean,
  ) => {
    for (let i = list.length - 1; i >= 0; i -= 1) if (p(list[i])) return i;
    return -1;
  };
  const shouldSkip = (
    item: AgentTimelineItem,
    list: MessageStreamEntry[],
  ): boolean => {
    if (
      item.type === "tool_call" &&
      item.status !== "running" &&
      list.some(
        (e) =>
          e.kind === "tool_call" && e.id === sid(item.callId, item.subagentId),
      )
    )
      return false;
    if (
      (item.type === "user_message" ||
        item.type === "assistant_message" ||
        item.type === "reasoning") &&
      !item.text.trim()
    )
      return true;
    if (item.type === "todo" && item.items.length === 0) return true;
    if (item.type === "error" && !item.message.trim()) return true;
    if (item.type === "tool_call" && isEmptyToolCall(item)) return true;
    if (
      list.some((e) => e.kind === "user_message") ||
      item.type !== "assistant_message"
    )
      return false;
    const n = item.text.trim().toLowerCase();
    return (
      n === "codeance ready" ||
      n === "codex ready" ||
      n === "ready" ||
      n.startsWith("codeance started") ||
      n.startsWith("codex started")
    );
  };

  for (let i = 0; i < items.length; i += 1) {
    const h = items[i];
    const item = h.item;
    const nextTurn: string | null = h.turnId ?? turnId;
    if (h.turnId != null && (turnId === null || h.turnId !== turnId)) {
      const bid = `turn:${nextTurn ?? "unknown"}`;
      const last = entries[entries.length - 1];
      if (!(last?.kind === "turn_boundary" && last.id === bid)) {
        entries = [
          ...entries,
          {
            id: bid,
            kind: "turn_boundary",
            item: { type: "compaction", status: "completed" },
          },
        ];
      }
    }
    if (item.type !== "subagent_roster" && !shouldSkip(item, entries)) {
      if (item.type === "assistant_message") {
        const eid = item.messageId
          ? sid(item.messageId, item.subagentId)
          : `local-${entries.length}`;
        const idx = item.messageId
          ? lastIdx(
              entries,
              (e) => e.kind === "assistant_message" && e.id === eid,
            )
          : -1;
        if (idx >= 0) {
          const next = withOff(
            { id: eid, kind: "assistant_message", item },
            h.logOffset,
            entries[idx].logOffset,
          );
          entries =
            idx === entries.length - 1
              ? putAt(entries, idx, next)
              : [...entries.slice(0, idx), ...entries.slice(idx + 1), next];
        } else
          entries = [
            ...entries,
            withOff({ id: eid, kind: "assistant_message", item }, h.logOffset),
          ];
      } else if (item.type === "user_message") {
        const idx = item.messageId
          ? lastIdx(
              entries,
              (e) => e.kind === "user_message" && e.id === item.messageId,
            )
          : -1;
        if (idx >= 0 && item.messageId) {
          entries = putAt(
            entries,
            idx,
            withOff(
              { id: item.messageId, kind: "user_message", item },
              h.logOffset,
              entries[idx].logOffset,
            ),
          );
        } else {
          const last = entries[entries.length - 1];
          const dup =
            !item.messageId &&
            last?.kind === "user_message" &&
            last.item.type === "user_message" &&
            normalizeMessageText(last.item.text) ===
              normalizeMessageText(item.text);
          if (!dup)
            entries = [
              ...entries,
              withOff(
                {
                  id: item.messageId ?? `local-${entries.length}`,
                  kind: "user_message",
                  item,
                },
                h.logOffset,
              ),
            ];
        }
      } else if (item.type === "reasoning") {
        const end = entries.length - 1;
        const last = entries[end];
        if (
          last?.kind === "reasoning" &&
          last.item.type === "reasoning" &&
          (last.item.subagentId ?? undefined) === item.subagentId
        ) {
          const merged =
            item.durationMs == null &&
            last.item.durationMs != null &&
            normalizeMessageText(last.item.text) ===
              normalizeMessageText(item.text)
              ? { ...item, durationMs: last.item.durationMs }
              : item;
          entries = putAt(
            entries,
            end,
            withOff(
              { id: last.id, kind: "reasoning", item: merged },
              h.logOffset,
              last.logOffset,
            ),
          );
        } else
          entries = [
            ...entries,
            withOff(
              { id: `local-${entries.length}`, kind: "reasoning", item },
              h.logOffset,
            ),
          ];
      } else if (item.type === "tool_call") {
        const cid = sid(item.callId, item.subagentId);
        const idx = lastIdx(
          entries,
          (e) => e.kind === "tool_call" && e.id === cid,
        );
        const ex = idx >= 0 ? entries[idx] : undefined;
        if (ex?.item.type === "tool_call") {
          const keepBody =
            h.logOffset != null || !isColdCollapsibleEntry(entries, ex.id);
          const detail = mergeToolCallDetail(
            ex.item.detail,
            keepBody ? item.detail : stripToolCallBody(item.detail),
          );
          const keepName =
            ex.item.name.trim().toLowerCase() !== "tool" &&
            (!item.name.trim() || item.name.trim().toLowerCase() === "tool");
          const status =
            ex.item.status !== "running" && item.status === "running"
              ? ex.item.status
              : item.status;
          entries = putAt(
            entries,
            idx,
            withOff(
              {
                id: cid,
                kind: "tool_call",
                item: {
                  ...item,
                  name: keepName ? ex.item.name : item.name,
                  detail,
                  status,
                },
              },
              h.logOffset,
              ex.logOffset,
            ),
          );
        } else
          entries = [
            ...entries,
            withOff({ id: cid, kind: "tool_call", item }, h.logOffset),
          ];
      } else if (item.type === "todo") {
        const end = entries.length - 1;
        const last = entries[end];
        entries =
          last?.kind === "todo"
            ? putAt(entries, end, { id: last.id, kind: "todo", item })
            : [
                ...entries,
                { id: `local-${entries.length}`, kind: "todo", item },
              ];
      } else
        entries = [
          ...entries,
          withOff(
            { id: `local-${entries.length}`, kind: item.type, item },
            h.logOffset,
          ),
        ];
    }
    entries = closeEndedCollabLaunches(entries, item);
    subagents = foldSubagentRoster(subagents, item, { order: i + 1 });
    turnId = nextTurn;
  }

  const folded = foldColdCollapsibleEntries(entries, new Set(expandedEntryIds));
  const nextEntries = folded === entries ? entries : folded.slice();
  return applyWindowBudgetToState(
    {
      ...createInitialState(),
      entries: nextEntries,
      subagents,
      expandedEntryIds,
      isInitialized: true,
      hasEarlierHistory: false,
      earliestLogOffset: null,
      latestLogOffset: maxValidLogOffset(nextEntries),
    },
    "trim_head",
  );
}

describe("message-stream HYDRATE 线性化与 EVENT_BATCH 写时拷贝", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("850+ 条混合历史 HYDRATE 与参考实现逐字段深度等价，且不触发 O(N^2) 辅助全扫", () => {
    const items = buildMixedHydrateItems(58);
    expect(items.length).toBeGreaterThanOrEqual(850);
    const expected = makeReferenceHydrate(items, ["c-1"]);
    const closeSpy = vi.spyOn(outputSourceModule, "closeEndedCollabLaunches");
    const rosterSpy = vi.spyOn(outputSourceModule, "foldSubagentRoster");
    const isColdSpy = vi.spyOn(foldModule, "isColdCollapsibleEntry");
    const foldSpy = vi.spyOn(foldModule, "foldColdCollapsibleEntries");

    const actual = messageStreamReducer(
      { ...createInitialState(), expandedEntryIds: ["c-1"] },
      { type: "HYDRATE", items },
    );

    expect(actual).toEqual(expected);
    expect(foldSpy).toHaveBeenCalledTimes(1);
    expect(closeSpy).not.toHaveBeenCalled();
    expect(rosterSpy).not.toHaveBeenCalled();
    expect(isColdSpy).not.toHaveBeenCalled();
  });

  it("Grok 非尾 assistant_message 移尾同步更新后缀索引与 optimisticUserIndices", () => {
    const initial = { ...createInitialState(), isInitialized: true };
    const afterSetup = messageStreamReducer(initial, {
      type: "EVENT_BATCH",
      events: [
        { event: { type: "turn_started", turnId: "t-1" } },
        tl(
          { type: "assistant_message", messageId: "grok-1", text: "first" },
          1,
          100,
          10,
        ),
        tl({ type: "reasoning", text: "thinking", durationMs: 50 }, 2, 110),
        tl(
          {
            type: "tool_call",
            callId: "collab-shift",
            name: "spawn_agent",
            status: "running",
            detail: {
              type: "collab_agent",
              prompt: "helper",
              receiverThreadIds: ["sub-shift"],
            },
          },
          3,
          120,
        ),
      ],
    });
    const withOptimistic = messageStreamReducer(afterSetup, {
      type: "OPTIMISTIC_USER_MESSAGE",
      text: "follow up",
    });
    const afterBatch = messageStreamReducer(withOptimistic, {
      type: "EVENT_BATCH",
      events: [
        tl(
          { type: "assistant_message", messageId: "grok-1", text: "second" },
          4,
          130,
          20,
        ),
        tl(
          { type: "assistant_message", messageId: "grok-1", text: "third" },
          5,
          140,
        ),
        tl(
          {
            type: "tool_call",
            callId: "collab-shift",
            name: "tool",
            status: "running",
            detail: {
              type: "collab_agent",
              prompt: "helper updated",
              receiverThreadIds: [],
            },
          },
          6,
          150,
        ),
        tl(
          { type: "subagent_roster", subagentId: "sub-shift", status: "ended" },
          7,
          160,
        ),
        tl(
          { type: "user_message", messageId: "u-echo", text: "follow up" },
          8,
          170,
        ),
        tl(
          {
            type: "user_message",
            messageId: "u-echo",
            text: "follow up edited",
          },
          9,
          180,
        ),
      ],
    });

    expect(afterBatch.entries.map((e) => e.id)).toEqual([
      "turn:t-1",
      "local-2",
      "collab-shift",
      "u-echo",
      "grok-1",
    ]);
    const collab = afterBatch.entries.find((e) => e.id === "collab-shift");
    expect(collab?.item.type === "tool_call" && collab.item.status).toBe(
      "canceled",
    );
    expect(collab?.item.type === "tool_call" && collab.item.name).toBe(
      "spawn_agent",
    );
    const echo = afterBatch.entries.find((e) => e.id === "u-echo");
    expect(echo?.item.type === "user_message" && echo.item.text).toBe(
      "follow up edited",
    );
    const grok = afterBatch.entries.find((e) => e.id === "grok-1");
    expect(grok?.item.type === "assistant_message" && grok.item.text).toBe(
      "third",
    );
    expect(grok?.logOffset).toBe(20);
  });

  it("Grok 移尾跨越第 50 个 turn_boundary 时，热区/冷区判定仍严格精确", () => {
    const events: QueuedEvent[] = [];
    let seq = 1;
    for (let turn = 1; turn <= 51; turn += 1) {
      events.push({ event: { type: "turn_started", turnId: `t-${turn}` } });
      if (turn === 1) {
        events.push(
          tl(
            { type: "assistant_message", messageId: "span-msg", text: "early" },
            seq++,
          ),
        );
      }
      events.push(
        tl(
          tool(`tc-${turn}`, {
            detail: {
              type: "read",
              path: `p-${turn}.ts`,
              content: `v-${turn}`,
            },
          }),
          seq++,
          seq,
          turn * 100,
        ),
      );
    }
    events.push(
      tl(
        {
          type: "assistant_message",
          messageId: "span-msg",
          text: "moved-to-end",
        },
        seq++,
      ),
      tl(
        tool("tc-2", {
          detail: {
            type: "read",
            path: "p-2.ts",
            content: "should-be-stripped",
          },
        }),
        seq++,
      ),
      tl(
        tool("tc-3", {
          detail: { type: "read", path: "p-3.ts", content: "stays-hot" },
        }),
        seq,
      ),
    );
    const initial = { ...createInitialState(), isInitialized: true };
    const batched = messageStreamReducer(initial, {
      type: "EVENT_BATCH",
      events,
    });
    let sequential = initial;
    for (const q of events) {
      sequential = messageStreamReducer(sequential, {
        type: "EVENT",
        event: q.event,
        logOffset: q.logOffset,
      });
    }
    expect(batched).toEqual(sequential);
  });

  it("EVENT_BATCH 空批、纯元信息事件与无变更花名册复用原 entries / subagents / state 引用", () => {
    const base = messageStreamReducer(createInitialState(), {
      type: "HYDRATE",
      items: [
        {
          item: { type: "user_message", messageId: "u1", text: "hi" },
          turnId: "t-1",
        },
        {
          item: {
            type: "subagent_roster",
            subagentId: "s-1",
            status: "running",
          },
          turnId: "t-1",
        },
      ],
    });
    expect(
      messageStreamReducer(base, { type: "EVENT_BATCH", events: [] }),
    ).toBe(base);
    expect(
      messageStreamReducer(base, {
        type: "EVENT_BATCH",
        events: [
          { event: { type: "thread_started", threadId: "th-1" } },
          { event: { type: "session_title_updated", title: "Title" } },
          { event: { type: "available_commands_updated", commands: [] } },
        ],
      }),
    ).toBe(base);

    const perm = {
      id: "perm-1",
      kind: "tool" as const,
      title: "Allow?",
      actions: [],
    };
    const metaNext = messageStreamReducer(base, {
      type: "EVENT_BATCH",
      events: [
        {
          event: {
            type: "usage_updated",
            usage: { inputTokens: 10, outputTokens: 20 },
          },
        },
        {
          event: {
            type: "mode_changed",
            currentModeId: "auto",
            availableModes: [],
          },
        },
        { event: { type: "model_changed", modelId: "m-1" } },
        { event: { type: "effort_changed", effort: "high" } },
        { event: { type: "permission_requested", request: perm } },
        { event: { type: "permission_requested", request: perm } },
        {
          event: {
            type: "permission_resolved",
            requestId: "perm-1",
            resolution: "approved",
          },
        },
      ],
    });
    expect(metaNext.entries).toBe(base.entries);
    expect(metaNext.subagents).toBe(base.subagents);
    expect([metaNext.model, metaNext.mode, metaNext.effort]).toEqual([
      "m-1",
      "auto",
      "high",
    ]);

    const pureSkip = messageStreamReducer(base, {
      type: "EVENT_BATCH",
      events: [
        tl(
          { type: "subagent_roster", subagentId: "   ", status: "running" },
          1,
          0,
        ),
        tl({ type: "user_message", text: "   " }, 2, 0),
      ],
    });
    expect(pureSkip.entries).toBe(base.entries);
    expect(pureSkip.subagents).toBe(base.subagents);

    const unmatchedEnd = messageStreamReducer(base, {
      type: "EVENT_BATCH",
      events: [
        tl(
          { type: "subagent_roster", subagentId: "s-none", status: "ended" },
          3,
          0,
        ),
      ],
    });
    expect(unmatchedEnd.entries).toBe(base.entries);
    expect(unmatchedEnd.subagents).not.toBe(base.subagents);
  });

  it("HYDRATE 与 EVENT_BATCH 均严格保持冷热折叠、无 id 乐观替换、reasoning 时长更新与中断语义", () => {
    const items: TimelineHistoryItem[] = [];
    for (let t = 1; t <= 51; t += 1) {
      items.push({
        item: tool(`k-${t}`, {
          detail: { type: "read", path: `f-${t}.ts`, content: `c-${t}` },
        }),
        turnId: `t-${t}`,
      });
    }
    items.push({
      item: tool("k-1", {
        detail: { type: "read", path: "f-1.ts", content: "new-body" },
      }),
      turnId: "t-51",
    });
    const hydrated = messageStreamReducer(
      { ...createInitialState(), expandedEntryIds: ["k-1"] },
      { type: "HYDRATE", items },
    );
    const k1H = hydrated.entries.find((e) => e.id === "k-1");
    expect(
      k1H?.item.type === "tool_call" &&
        k1H.item.detail.type === "read" &&
        k1H.item.detail.content,
    ).toBe("c-1");

    const base = messageStreamReducer(
      { ...createInitialState(), expandedEntryIds: ["k-1"] },
      { type: "HYDRATE", items: items.slice(0, 51) },
    );
    const batched = messageStreamReducer(base, {
      type: "EVENT_BATCH",
      events: [
        tl(
          tool("k-1", {
            detail: { type: "read", path: "f-1.ts", content: "kept-body" },
          }),
          1,
          100,
        ),
      ],
    });
    const k1B = batched.entries.find((e) => e.id === "k-1");
    expect(
      k1B?.item.type === "tool_call" &&
        k1B.item.detail.type === "read" &&
        k1B.item.detail.content,
    ).toBe("kept-body");

    const optBase = messageStreamReducer(createInitialState(), {
      type: "OPTIMISTIC_USER_MESSAGE",
      text: "hello",
    });
    const mixed = messageStreamReducer(optBase, {
      type: "EVENT_BATCH",
      events: [
        tl({ type: "user_message", text: "hello\r\n" }, 1, 10),
        tl({ type: "reasoning", text: "first", durationMs: 300 }, 2, 20),
        tl({ type: "reasoning", text: "changed" }, 3, 30),
        tl(
          {
            type: "reasoning",
            text: "sub thought",
            subagentId: "sub-x",
            durationMs: 90,
          },
          4,
          40,
        ),
        tl(
          {
            type: "tool_call",
            callId: "sa-1",
            name: "worker",
            status: "canceled",
            detail: { type: "sub_agent", childSessionId: "child-1" },
          },
          5,
          50,
        ),
        { event: { type: "turn_failed", turnId: null, error: "boom" } },
        {
          event: {
            type: "turn_canceled",
            turnId: null,
            reason: "no_interruptible_turn",
          },
        },
      ],
    });
    expect(mixed.entries[0]?.id).toBe("optimistic-0");
    expect(
      mixed.entries[1]?.item.type === "reasoning" &&
        mixed.entries[1].item.durationMs,
    ).toBeUndefined();
    expect(
      mixed.entries[2]?.item.type === "reasoning" &&
        mixed.entries[2].item.subagentId,
    ).toBe("sub-x");
    expect(mixed.subagentInterrupted).toBe(true);
    expect([mixed.turnStatus, mixed.lastError]).toEqual(["canceled", "boom"]);
  });

  it("HYDRATE 在 4 倍样本量（900+ vs 3600+）下呈近似线性耗时", () => {
    const smallItems = buildMixedHydrateItems(58);
    const largeItems = buildMixedHydrateItems(232);
    expect(smallItems.length).toBeGreaterThanOrEqual(850);
    expect(largeItems.length).toBeGreaterThanOrEqual(3400);

    messageStreamReducer(createInitialState(), {
      type: "HYDRATE",
      items: smallItems,
    });
    const t0 = performance.now();
    messageStreamReducer(createInitialState(), {
      type: "HYDRATE",
      items: smallItems,
    });
    const smallMs = Math.max(performance.now() - t0, 0.5);

    const t1 = performance.now();
    messageStreamReducer(createInitialState(), {
      type: "HYDRATE",
      items: largeItems,
    });
    const largeMs = performance.now() - t1;

    // 4x 输入：O(N) 约 4x，O(N^2) 约 16x；取宽松上界 10 避免高负载误报
    expect(largeMs / smallMs).toBeLessThan(10);
  });
});
