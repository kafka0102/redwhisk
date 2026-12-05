import { describe, expect, it } from "vitest";
import type { AgentStreamEvent } from "../agent-stream-types";
import {
  createInitialState,
  messageStreamReducer,
} from "./message-stream-reducer";
import type { SubagentRosterEntry } from "./message-stream-types";
import { foldSubagentRoster } from "./output-source";
import {
  buildSortedSubagentItems,
  formatSubagentElapsed,
  getSubagentStatusPriority,
  resolveSubagentStatus,
  shouldShowSubagentSidePanelTab,
  sortSubagents,
  type SubagentDisplayItem,
} from "./subagent-roster";

function makeDisplayItem(
  overrides: Partial<SubagentDisplayItem> & { subagentId: string },
): SubagentDisplayItem {
  return {
    title: overrides.subagentId,
    status: "running",
    isRunning: true,
    latestSummary: null,
    lastActivityOrder: 0,
    endedOrder: null,
    startedAtMs: null,
    endedAtMs: null,
    ordinal: 1,
    ...overrides,
  };
}

function makeTimelineEvent(
  item: Extract<AgentStreamEvent, { type: "timeline" }>["item"],
  seq = 1,
  timestamp = 0,
): AgentStreamEvent {
  return {
    type: "timeline",
    item,
    seq,
    timestamp,
  };
}

describe("subagent-roster", () => {
  describe("getSubagentStatusPriority", () => {
    it("maps running to 0, waiting/queued to 1, and terminal statuses to 2", () => {
      expect(getSubagentStatusPriority("running")).toBe(0);
      expect(getSubagentStatusPriority("waiting")).toBe(1);
      expect(getSubagentStatusPriority("queued")).toBe(1);
      expect(getSubagentStatusPriority("completed")).toBe(2);
      expect(getSubagentStatusPriority("failed")).toBe(2);
      expect(getSubagentStatusPriority("stopped")).toBe(2);
      expect(getSubagentStatusPriority("ended")).toBe(2);
    });
  });

  describe("resolveSubagentStatus", () => {
    it("prioritizes explicit ended and preserves failed/stopped/completed", () => {
      expect(
        resolveSubagentStatus(
          { id: "a", prompt: null, ended: true, live: true, status: "failed" },
          true,
        ),
      ).toBe("failed");
      expect(
        resolveSubagentStatus(
          { id: "b", prompt: null, ended: true, status: "stopped" },
          true,
        ),
      ).toBe("stopped");
      expect(
        resolveSubagentStatus(
          { id: "c", prompt: null, ended: true, status: "completed" },
          true,
        ),
      ).toBe("completed");
      expect(
        resolveSubagentStatus(
          { id: "d", prompt: null, ended: true, status: "running" },
          true,
        ),
      ).toBe("ended");
      expect(
        resolveSubagentStatus({ id: "e", prompt: null, ended: true }, true),
      ).toBe("ended");
    });

    it("preserves waiting/queued, otherwise uses live or turnRunning", () => {
      expect(
        resolveSubagentStatus(
          {
            id: "w",
            prompt: null,
            ended: false,
            live: true,
            status: "waiting",
          },
          true,
        ),
      ).toBe("waiting");
      expect(
        resolveSubagentStatus(
          { id: "q", prompt: null, ended: false, status: "queued" },
          false,
        ),
      ).toBe("queued");
      expect(
        resolveSubagentStatus(
          { id: "live", prompt: null, ended: false, live: true },
          false,
        ),
      ).toBe("running");
      expect(
        resolveSubagentStatus(
          { id: "turn", prompt: null, ended: false, live: false },
          true,
        ),
      ).toBe("running");
      expect(
        resolveSubagentStatus(
          { id: "idle", prompt: null, ended: false, live: false },
          false,
        ),
      ).toBe("ended");
    });
  });

  describe("sortSubagents", () => {
    it("sorts running -> waiting/queued -> ended tiers by descending order without mutating input", () => {
      const items: SubagentDisplayItem[] = [
        makeDisplayItem({
          subagentId: "s-ended-fallback",
          status: "ended",
          isRunning: false,
          lastActivityOrder: 11,
          endedOrder: null,
          ordinal: 1,
        }),
        makeDisplayItem({
          subagentId: "s-waiting",
          status: "waiting",
          isRunning: false,
          lastActivityOrder: 5,
          ordinal: 2,
        }),
        makeDisplayItem({
          subagentId: "s-failed",
          status: "failed",
          isRunning: false,
          lastActivityOrder: 1,
          endedOrder: 20,
          ordinal: 3,
        }),
        makeDisplayItem({
          subagentId: "s-run-old",
          status: "running",
          isRunning: true,
          lastActivityOrder: 2,
          ordinal: 4,
        }),
        makeDisplayItem({
          subagentId: "s-queued",
          status: "queued",
          isRunning: false,
          lastActivityOrder: 9,
          ordinal: 5,
        }),
        makeDisplayItem({
          subagentId: "s-run-new",
          status: "running",
          isRunning: true,
          lastActivityOrder: 8,
          ordinal: 6,
        }),
        makeDisplayItem({
          subagentId: "s-completed",
          status: "completed",
          isRunning: false,
          lastActivityOrder: 30,
          endedOrder: 15,
          ordinal: 7,
        }),
        makeDisplayItem({
          subagentId: "s-stopped",
          status: "stopped",
          isRunning: false,
          endedOrder: 12,
          ordinal: 8,
        }),
      ];
      const snapshot = items.map((item) => item.subagentId);

      const sorted = sortSubagents(items);

      expect(items.map((item) => item.subagentId)).toEqual(snapshot);
      expect(sorted.map((item) => item.subagentId)).toEqual([
        "s-run-new",
        "s-run-old",
        "s-queued",
        "s-waiting",
        "s-failed",
        "s-completed",
        "s-stopped",
        "s-ended-fallback",
      ]);
    });

    it("keeps relative order on ties and sinks an item smoothly to top of ended section", () => {
      const a = makeDisplayItem({
        subagentId: "a",
        status: "running",
        isRunning: true,
        lastActivityOrder: 5,
        ordinal: 1,
      });
      const b = makeDisplayItem({
        subagentId: "b",
        status: "running",
        isRunning: true,
        lastActivityOrder: 5,
        ordinal: 2,
      });
      const c = makeDisplayItem({
        subagentId: "c",
        status: "ended",
        isRunning: false,
        lastActivityOrder: 4,
        endedOrder: 6,
        ordinal: 3,
      });

      expect(sortSubagents([a, b, c]).map((x) => x.subagentId)).toEqual([
        "a",
        "b",
        "c",
      ]);

      const afterEnd = sortSubagents([
        { ...a, status: "ended", isRunning: false, endedOrder: 7 },
        b,
        c,
      ]);
      expect(afterEnd.map((x) => x.subagentId)).toEqual(["b", "a", "c"]);
    });
  });

  describe("shouldShowSubagentSidePanelTab", () => {
    it("returns false for empty array and true when non-empty", () => {
      expect(shouldShowSubagentSidePanelTab([])).toBe(false);
      expect(
        shouldShowSubagentSidePanelTab([makeDisplayItem({ subagentId: "a" })]),
      ).toBe(true);
    });
  });

  describe("formatSubagentElapsed", () => {
    it("returns null for missing, non-positive, NaN, or inverted timestamps", () => {
      expect(formatSubagentElapsed(null, null, 10_000)).toBeNull();
      expect(formatSubagentElapsed(undefined, null, 10_000)).toBeNull();
      expect(formatSubagentElapsed(0, null, 10_000)).toBeNull();
      expect(formatSubagentElapsed(-100, null, 10_000)).toBeNull();
      expect(formatSubagentElapsed(Number.NaN, null, 10_000)).toBeNull();
      expect(formatSubagentElapsed(5_000, 0, 10_000)).toBeNull();
      expect(formatSubagentElapsed(5_000, -1, 10_000)).toBeNull();
      expect(formatSubagentElapsed(5_000, 4_000, 10_000)).toBeNull();
      expect(formatSubagentElapsed(5_000, null, 4_000)).toBeNull();
    });

    it("formats <1s, seconds, minutes+seconds, and hours+minutes boundaries", () => {
      expect(formatSubagentElapsed(1_000, null, 1_500)).toBe("<1s");
      expect(formatSubagentElapsed(1_000, 1_000, 2_000)).toBe("<1s");
      expect(formatSubagentElapsed(1_000, 13_000, 20_000)).toBe("12s");
      expect(formatSubagentElapsed(1_000, 126_000, 200_000)).toBe("2m 05s");
      expect(formatSubagentElapsed(1_000, 136_000, 200_000)).toBe("2m 15s");
      expect(formatSubagentElapsed(1_000, 3_901_000, 4_000_000)).toBe("1h 05m");
    });
  });

  describe("buildSortedSubagentItems", () => {
    it("uses title or prompt first line, deduplicates duplicate names, falls back when empty, and respects turnRunning", () => {
      const roster: SubagentRosterEntry[] = [
        {
          id: "a",
          title: "任务",
          prompt: "忽略",
          live: true,
          ended: false,
          lastActivityOrder: 3,
          startedAtMs: 1000,
          latestSummary: "进行中",
        },
        {
          id: "b",
          prompt: "\n  任务 \n第二行细节",
          live: false,
          ended: false,
          lastActivityOrder: 4,
        },
        {
          id: "c",
          title: "   ",
          prompt: "",
          live: false,
          ended: true,
          endedOrder: 1,
          endedAtMs: 5000,
        },
        {
          id: "d",
          title: "任务",
          prompt: null,
          live: false,
          ended: false,
          lastActivityOrder: 2,
        },
      ];

      const whenIdle = buildSortedSubagentItems(
        roster,
        false,
        (ordinal) => `子代理 ${ordinal}`,
      );
      expect(
        whenIdle.map((item) => ({
          id: item.subagentId,
          title: item.title,
          status: item.status,
          isRunning: item.isRunning,
          ordinal: item.ordinal,
        })),
      ).toEqual([
        {
          id: "a",
          title: "任务",
          status: "running",
          isRunning: true,
          ordinal: 1,
        },
        {
          id: "b",
          title: "任务 2",
          status: "ended",
          isRunning: false,
          ordinal: 2,
        },
        {
          id: "d",
          title: "任务 3",
          status: "ended",
          isRunning: false,
          ordinal: 4,
        },
        {
          id: "c",
          title: "子代理 3",
          status: "ended",
          isRunning: false,
          ordinal: 3,
        },
      ]);
      expect(whenIdle[0]).toMatchObject({
        latestSummary: "进行中",
        startedAtMs: 1000,
        endedAtMs: null,
      });

      const whenTurnRunning = buildSortedSubagentItems(
        roster,
        true,
        (ordinal) => `子代理 ${ordinal}`,
      );
      expect(whenTurnRunning.map((item) => item.subagentId)).toEqual([
        "b",
        "a",
        "d",
        "c",
      ]);
      expect(whenTurnRunning.slice(0, 3).every((item) => item.isRunning)).toBe(
        true,
      );
    });
  });

  describe("foldSubagentRoster", () => {
    it("preserves backward compatibility when context is omitted", () => {
      const next = foldSubagentRoster([], {
        type: "tool_call",
        callId: "c1",
        name: "collab",
        status: "running",
        detail: {
          type: "collab_agent",
          prompt: "检查测试",
          receiverThreadIds: ["thr_1"],
        },
      });
      expect(next).toEqual([
        {
          id: "thr_1",
          prompt: "检查测试",
          ended: false,
          live: false,
        },
      ]);
      expect(next[0].lastActivityOrder).toBeUndefined();
      expect(next[0].startedAtMs).toBeUndefined();
    });

    it("handles sub_agent only when childSessionId is non-empty", () => {
      const skipped = foldSubagentRoster(
        [],
        {
          type: "tool_call",
          callId: "sa-empty",
          name: "Explore",
          status: "running",
          detail: { type: "sub_agent" },
        },
        { order: 1, timestampMs: 1000 },
      );
      expect(skipped).toEqual([]);

      const blankSkipped = foldSubagentRoster(
        [],
        {
          type: "tool_call",
          callId: "sa-blank",
          name: "Explore",
          status: "running",
          detail: { type: "sub_agent", childSessionId: "   " },
        },
        { order: 2, timestampMs: 1000 },
      );
      expect(blankSkipped).toEqual([]);

      const recorded = foldSubagentRoster(
        [],
        {
          type: "tool_call",
          callId: "sa-1",
          name: "Code Reviewer",
          status: "completed",
          detail: { type: "sub_agent", childSessionId: "child-1" },
        },
        { order: 3, timestampMs: 1500 },
      );
      expect(recorded).toEqual([
        {
          id: "child-1",
          prompt: null,
          ended: false,
          live: false,
          title: "Code Reviewer",
          lastActivityOrder: 3,
          startedAtMs: 1500,
        },
      ]);
    });

    it("handles collab_agent terminal statuses without overriding already ended entries", () => {
      let roster = foldSubagentRoster(
        [],
        {
          type: "tool_call",
          callId: "c1",
          name: "collab",
          status: "failed",
          detail: {
            type: "collab_agent",
            prompt: "Run task",
            receiverThreadIds: ["t1", "t2"],
          },
        },
        { order: 1, timestampMs: 1000 },
      );
      expect(roster[0]).toMatchObject({
        id: "t1",
        ended: true,
        status: "failed",
        endedOrder: 1,
        endedAtMs: 1000,
      });

      roster = foldSubagentRoster(
        roster,
        {
          type: "tool_call",
          callId: "c2",
          name: "collab",
          status: "canceled",
          detail: {
            type: "collab_agent",
            prompt: "Cancel task",
            receiverThreadIds: ["t1", "t3"],
          },
        },
        { order: 2, timestampMs: 2000 },
      );
      expect(roster.find((e) => e.id === "t1")).toMatchObject({
        ended: true,
        status: "failed",
        endedOrder: 1,
      });
      expect(roster.find((e) => e.id === "t3")).toMatchObject({
        ended: true,
        status: "stopped",
        endedOrder: 2,
        endedAtMs: 2000,
      });
    });

    it("handles sub_agent terminal statuses without overriding already ended entries", () => {
      let roster = foldSubagentRoster(
        [],
        {
          type: "tool_call",
          callId: "sa-fail",
          name: "Reviewer",
          status: "failed",
          detail: { type: "sub_agent", childSessionId: "child-fail" },
        },
        { order: 1, timestampMs: 1000 },
      );
      expect(roster.find((e) => e.id === "child-fail")).toMatchObject({
        ended: true,
        status: "failed",
        endedOrder: 1,
        endedAtMs: 1000,
      });

      roster = foldSubagentRoster(
        roster,
        {
          type: "tool_call",
          callId: "sa-cancel",
          name: "Tester",
          status: "canceled",
          detail: { type: "sub_agent", childSessionId: "child-cancel" },
        },
        { order: 2, timestampMs: 2000 },
      );
      expect(roster.find((e) => e.id === "child-cancel")).toMatchObject({
        ended: true,
        status: "stopped",
        endedOrder: 2,
        endedAtMs: 2000,
      });

      roster = foldSubagentRoster(
        roster,
        {
          type: "tool_call",
          callId: "sa-run",
          name: "Builder",
          status: "running",
          detail: { type: "sub_agent", childSessionId: "child-run" },
        },
        { order: 3, timestampMs: 3000 },
      );
      expect(roster.find((e) => e.id === "child-run")).toMatchObject({
        ended: false,
        startedAtMs: 3000,
      });

      roster = foldSubagentRoster(
        roster,
        {
          type: "tool_call",
          callId: "sa-run-fail",
          name: "Builder",
          status: "failed",
          detail: { type: "sub_agent", childSessionId: "child-run" },
        },
        { order: 4, timestampMs: 4000 },
      );
      expect(roster.find((e) => e.id === "child-run")).toMatchObject({
        ended: true,
        status: "failed",
        endedOrder: 4,
        endedAtMs: 4000,
        startedAtMs: 3000,
      });

      roster = foldSubagentRoster(
        roster,
        {
          type: "tool_call",
          callId: "sa-repeat",
          name: "Reviewer",
          status: "canceled",
          detail: { type: "sub_agent", childSessionId: "child-fail" },
        },
        { order: 5, timestampMs: 5000 },
      );
      expect(roster.find((e) => e.id === "child-fail")).toMatchObject({
        ended: true,
        status: "failed",
        endedOrder: 1,
        endedAtMs: 1000,
      });

      roster = foldSubagentRoster(
        roster,
        {
          type: "subagent_roster",
          subagentId: "child-roster-ended",
          status: "ended",
        },
        { order: 6, timestampMs: 6000 },
      );
      roster = foldSubagentRoster(
        roster,
        {
          type: "tool_call",
          callId: "sa-after-ended",
          name: "Auditor",
          status: "failed",
          detail: { type: "sub_agent", childSessionId: "child-roster-ended" },
        },
        { order: 7, timestampMs: 7000 },
      );
      expect(roster.find((e) => e.id === "child-roster-ended")).toMatchObject({
        ended: true,
        status: "ended",
        endedOrder: 6,
        endedAtMs: 6000,
      });
    });

    it("transitions subagent_roster running/ended and clears ended metadata on resume", () => {
      let roster = foldSubagentRoster(
        [],
        { type: "subagent_roster", subagentId: "s1", status: "running" },
        { order: 1, timestampMs: 1000 },
      );
      expect(roster[0]).toMatchObject({
        id: "s1",
        live: true,
        ended: false,
        status: "running",
        lastActivityOrder: 1,
        startedAtMs: 1000,
      });

      roster = foldSubagentRoster(
        roster,
        { type: "subagent_roster", subagentId: "s1", status: "ended" },
        { order: 4, timestampMs: 3500 },
      );
      expect(roster[0]).toMatchObject({
        id: "s1",
        live: false,
        ended: true,
        status: "ended",
        lastActivityOrder: 4,
        endedOrder: 4,
        startedAtMs: 1000,
        endedAtMs: 3500,
      });

      roster = foldSubagentRoster(
        roster,
        { type: "subagent_roster", subagentId: "s1", status: "running" },
        { order: 5, timestampMs: 4000 },
      );
      expect(roster[0]).toMatchObject({
        id: "s1",
        live: true,
        ended: false,
        status: "running",
        lastActivityOrder: 5,
        startedAtMs: 1000,
      });
      expect(roster[0].endedOrder).toBeUndefined();
      expect(roster[0].endedAtMs).toBeUndefined();
    });

    it("updates lastActivityOrder, latestSummary, and first startedAtMs for subagent stream items", () => {
      let roster = foldSubagentRoster(
        [],
        {
          type: "reasoning",
          text: "\n分析依赖关系\n第二行",
          subagentId: "s1",
        },
        { order: 1, timestampMs: 1000 },
      );
      expect(roster[0]).toMatchObject({
        latestSummary: "分析依赖关系",
        lastActivityOrder: 1,
        startedAtMs: 1000,
      });

      roster = foldSubagentRoster(
        roster,
        {
          type: "tool_call",
          callId: "tc1",
          name: "read_file",
          status: "completed",
          detail: { type: "read", path: "src/app.tsx" },
          subagentId: "s1",
        },
        { order: 2, timestampMs: 1200 },
      );
      expect(roster[0]).toMatchObject({
        latestSummary: "read_file: src/app.tsx",
        lastActivityOrder: 2,
        startedAtMs: 1000,
      });

      roster = foldSubagentRoster(
        roster,
        {
          type: "assistant_message",
          text: "已完成检查",
          messageId: "m1",
          subagentId: "s1",
        },
        { order: 3, timestampMs: 1800 },
      );
      expect(roster[0]).toMatchObject({
        latestSummary: "已完成检查",
        lastActivityOrder: 3,
        startedAtMs: 1000,
      });

      roster = foldSubagentRoster(
        roster,
        { type: "compaction", status: "completed", subagentId: "s1" },
        { order: 4, timestampMs: 2000 },
      );
      expect(roster[0]).toMatchObject({
        latestSummary: "已完成检查",
        lastActivityOrder: 4,
        startedAtMs: 1000,
      });
    });

    it("updates latestSummary for subagent tool_call shell and search details", () => {
      let roster = foldSubagentRoster(
        [],
        {
          type: "tool_call",
          callId: "tc-shell",
          name: "bash",
          status: "running",
          detail: {
            type: "shell",
            command: "\n  pnpm test --run  \n  echo done",
          },
          subagentId: "s1",
        },
        { order: 1, timestampMs: 1000 },
      );
      expect(roster[0]).toMatchObject({
        latestSummary: "bash: pnpm test --run",
        lastActivityOrder: 1,
      });

      roster = foldSubagentRoster(
        roster,
        {
          type: "tool_call",
          callId: "tc-search",
          name: "grep",
          status: "completed",
          detail: {
            type: "search",
            query: "  foldSubagentRoster  ",
            mode: "content",
            matches: [],
          },
          subagentId: "s1",
        },
        { order: 2, timestampMs: 1500 },
      );
      expect(roster[0]).toMatchObject({
        latestSummary: "grep: foldSubagentRoster",
        lastActivityOrder: 2,
      });
    });
  });

  describe("messageStreamReducer integration", () => {
    it("hydrates and applies live timeline events with monotonic order and timestamp", () => {
      let state = messageStreamReducer(createInitialState(), {
        type: "HYDRATE",
        items: [
          {
            type: "tool_call",
            callId: "sa-1",
            name: "Reviewer",
            status: "running",
            detail: { type: "sub_agent", childSessionId: "child-a" },
          },
          {
            type: "tool_call",
            callId: "sa-2",
            name: "Tester",
            status: "running",
            detail: { type: "sub_agent", childSessionId: "child-b" },
          },
          {
            type: "assistant_message",
            text: "正在审阅代码",
            messageId: "m-a",
            subagentId: "child-a",
          },
          { type: "subagent_roster", subagentId: "child-a", status: "running" },
          { type: "subagent_roster", subagentId: "child-b", status: "running" },
        ],
      });

      state = messageStreamReducer(state, {
        type: "EVENT",
        event: makeTimelineEvent(
          {
            type: "assistant_message",
            text: "测试全部通过",
            messageId: "m-b",
            subagentId: "child-b",
          },
          1,
          5_000,
        ),
      });

      const beforeEnd = buildSortedSubagentItems(
        state.subagents,
        false,
        (n) => `Subagent ${n}`,
      );
      expect(beforeEnd.map((x) => x.subagentId)).toEqual([
        "child-b",
        "child-a",
      ]);
      expect(beforeEnd[0]).toMatchObject({
        title: "Tester",
        latestSummary: "测试全部通过",
        startedAtMs: 5_000,
        status: "running",
      });

      state = messageStreamReducer(state, {
        type: "EVENT",
        event: makeTimelineEvent(
          { type: "subagent_roster", subagentId: "child-b", status: "ended" },
          1,
          9_500,
        ),
      });

      const afterEnd = buildSortedSubagentItems(
        state.subagents,
        false,
        (n) => `Subagent ${n}`,
      );
      expect(afterEnd.map((x) => x.subagentId)).toEqual(["child-a", "child-b"]);
      expect(afterEnd[1]).toMatchObject({
        status: "ended",
        isRunning: false,
        endedAtMs: 9_500,
      });
      expect(
        formatSubagentElapsed(
          afterEnd[1].startedAtMs,
          afterEnd[1].endedAtMs,
          12_000,
        ),
      ).toBe("4s");
    });

    it("assigns monotonic order from HYDRATE index + 1 and sorts later history entries first", () => {
      const state = messageStreamReducer(createInitialState(), {
        type: "HYDRATE",
        items: [
          {
            type: "tool_call",
            callId: "sa-1",
            name: "First",
            status: "running",
            detail: { type: "sub_agent", childSessionId: "child-1" },
          },
          {
            type: "tool_call",
            callId: "sa-2",
            name: "Second",
            status: "running",
            detail: { type: "sub_agent", childSessionId: "child-2" },
          },
          { type: "subagent_roster", subagentId: "child-1", status: "ended" },
          { type: "subagent_roster", subagentId: "child-2", status: "ended" },
          {
            type: "tool_call",
            callId: "sa-3",
            name: "Third",
            status: "running",
            detail: { type: "sub_agent", childSessionId: "child-3" },
          },
          {
            type: "tool_call",
            callId: "sa-4",
            name: "Fourth",
            status: "running",
            detail: { type: "sub_agent", childSessionId: "child-4" },
          },
          { type: "subagent_roster", subagentId: "child-3", status: "running" },
          { type: "subagent_roster", subagentId: "child-4", status: "running" },
        ],
      });

      expect(state.subagents.find((e) => e.id === "child-1")).toMatchObject({
        lastActivityOrder: 3,
        endedOrder: 3,
      });
      expect(state.subagents.find((e) => e.id === "child-2")).toMatchObject({
        lastActivityOrder: 4,
        endedOrder: 4,
      });
      expect(state.subagents.find((e) => e.id === "child-3")).toMatchObject({
        lastActivityOrder: 7,
      });
      expect(state.subagents.find((e) => e.id === "child-4")).toMatchObject({
        lastActivityOrder: 8,
      });

      const sorted = buildSortedSubagentItems(
        state.subagents,
        false,
        (n) => `Subagent ${n}`,
      );
      expect(sorted.map((item) => item.subagentId)).toEqual([
        "child-4",
        "child-3",
        "child-2",
        "child-1",
      ]);
    });

    it("keeps live timeline order monotonic via nextSubagentOrder when event.seq is lower than hydrated order", () => {
      let state = messageStreamReducer(createInitialState(), {
        type: "HYDRATE",
        items: [
          {
            type: "tool_call",
            callId: "sa-a",
            name: "Reviewer",
            status: "running",
            detail: { type: "sub_agent", childSessionId: "child-a" },
          },
          {
            type: "tool_call",
            callId: "sa-b",
            name: "Tester",
            status: "running",
            detail: { type: "sub_agent", childSessionId: "child-b" },
          },
          { type: "subagent_roster", subagentId: "child-b", status: "running" },
          { type: "subagent_roster", subagentId: "child-a", status: "running" },
          {
            type: "assistant_message",
            text: "历史产出",
            messageId: "m-a",
            subagentId: "child-a",
          },
        ],
      });

      const hydratedChildA = state.subagents.find((e) => e.id === "child-a");
      expect(hydratedChildA?.lastActivityOrder).toBeGreaterThanOrEqual(5);

      state = messageStreamReducer(state, {
        type: "EVENT",
        event: makeTimelineEvent(
          {
            type: "assistant_message",
            text: "低 seq 实时产出",
            messageId: "m-b",
            subagentId: "child-b",
          },
          1,
          5_000,
        ),
      });

      const liveChildA = state.subagents.find((e) => e.id === "child-a");
      const liveChildB = state.subagents.find((e) => e.id === "child-b");
      expect(liveChildB?.lastActivityOrder).toBeGreaterThan(
        liveChildA?.lastActivityOrder ?? 0,
      );

      const sorted = buildSortedSubagentItems(
        state.subagents,
        false,
        (n) => `Subagent ${n}`,
      );
      expect(sorted.map((item) => item.subagentId)).toEqual([
        "child-b",
        "child-a",
      ]);
    });

    it("assigns monotonic endedOrder via nextSubagentOrder when turn_canceled(no_interruptible_turn) closes live subagents", () => {
      let state = messageStreamReducer(createInitialState(), {
        type: "HYDRATE",
        items: [
          {
            type: "subagent_roster",
            subagentId: "child-live",
            status: "running",
          },
          {
            type: "subagent_roster",
            subagentId: "child-done",
            status: "running",
          },
          {
            type: "subagent_roster",
            subagentId: "child-done",
            status: "ended",
          },
        ],
      });

      const beforeCancelLive = state.subagents.find(
        (e) => e.id === "child-live",
      );
      const beforeCancelDone = state.subagents.find(
        (e) => e.id === "child-done",
      );
      expect(beforeCancelLive?.lastActivityOrder).toBeLessThanOrEqual(
        beforeCancelDone?.endedOrder ?? 0,
      );

      state = messageStreamReducer(state, {
        type: "EVENT",
        event: {
          type: "turn_canceled",
          turnId: null,
          reason: "no_interruptible_turn",
        },
      });

      const afterCancelLive = state.subagents.find(
        (e) => e.id === "child-live",
      );
      const afterCancelDone = state.subagents.find(
        (e) => e.id === "child-done",
      );
      expect(afterCancelLive?.endedOrder).toBeGreaterThan(
        afterCancelDone?.endedOrder ?? 0,
      );

      const sorted = buildSortedSubagentItems(
        state.subagents,
        false,
        (n) => `Subagent ${n}`,
      );
      expect(sorted.map((item) => item.subagentId)).toEqual([
        "child-live",
        "child-done",
      ]);
    });
  });
});
