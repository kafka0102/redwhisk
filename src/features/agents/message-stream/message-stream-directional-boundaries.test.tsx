import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { readAgentTimeline } from "../agent-session-commands";
import type {
  AgentStreamEventEnvelope,
  TimelineHistoryItem,
} from "../agent-stream-types";
import { appendLaterHistoryEntries } from "./message-stream-append";
import { clearAgentMessageStreamCacheForTest } from "./message-stream-cache";
import {
  applyWindowBudgetToState,
  enforceWindowMemoryBudget,
  MAX_SESSION_WINDOW_BYTES,
  MAX_SESSION_WINDOW_ENTRIES,
} from "./message-stream-memory";
import { prependEarlierHistory } from "./message-stream-prepend";
import {
  createInitialState,
  messageStreamReducer,
} from "./message-stream-reducer";
import type {
  MessageStreamAction,
  MessageStreamEntry,
  MessageStreamState,
} from "./message-stream-types";
import { useAgentMessageStream } from "./use-agent-message-stream";
import { useLoadEarlierTimeline } from "./use-load-earlier-timeline";
import { useLoadLaterTimeline } from "./use-load-later-timeline";

const mocks = vi.hoisted(() => ({
  handler: null as ((envelope: AgentStreamEventEnvelope) => void) | null,
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: () => Promise.resolve(true),
    onFocusChanged: () => Promise.resolve(() => {}),
  }),
}));

vi.mock("./agent-stream-events", () => ({
  subscribeAgentSessionStream: vi.fn(
    (cb: (envelope: AgentStreamEventEnvelope) => void) => {
      mocks.handler = cb;
      return Promise.resolve(() => {
        if (mocks.handler === cb) {
          mocks.handler = null;
        }
      });
    },
  ),
}));

vi.mock("../agent-session-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../agent-session-commands")>();
  return {
    ...actual,
    readAgentTimeline: vi.fn(),
  };
});

const readAgentTimelineMock = vi.mocked(readAgentTimeline);

function wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider initialLocale="zh">{children}</I18nProvider>;
}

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

function makeHistoryMsg(
  messageId: string,
  text: string,
  logOffset?: number,
  turnId = "t1",
): TimelineHistoryItem {
  return {
    ...(logOffset !== undefined ? { logOffset } : {}),
    turnId,
    item: { type: "assistant_message", messageId, text },
  };
}

function makeReadyState(
  overrides: Partial<MessageStreamState> = {},
): MessageStreamState {
  return {
    ...createInitialState(),
    isInitialized: true,
    ...overrides,
  };
}

describe("16 MiB 窗口预算与 applyWindowBudgetToState 边界守卫", () => {
  it("MAX_SESSION_WINDOW_BYTES 对齐为 16 MiB：10 MiB 不裁剪、超 16 MiB 裁剪并保底 1 条", () => {
    expect(MAX_SESSION_WINDOW_BYTES).toBe(16 * 1024 * 1024);

    // 2 条各 ~5 MiB（2.5M UTF-16 字符 × 2）总计 ~10 MiB：位于 16 MiB 预算内，不应裁剪
    const fiveMiBText = "a".repeat(2_500_000);
    const tenMiBEntries = [
      makeAssistantEntry("m-5a", fiveMiBText, 100),
      makeAssistantEntry("m-5b", fiveMiBText, 200),
    ];
    const withinBudget = enforceWindowMemoryBudget(tenMiBEntries, "trim_head");
    expect(withinBudget.trimmed).toBe(false);
    expect(withinBudget.entries).toHaveLength(2);
    expect(withinBudget.boundaryOffset).toBeNull();

    // 2 条各 ~10 MiB（5M UTF-16 字符 × 2）总计 ~20 MiB > 16 MiB：裁剪且保底保留 1 条
    const tenMiBText = "z".repeat(5 * 1024 * 1024);
    const overBudgetEntries = [
      makeAssistantEntry("h1", tenMiBText, 1000),
      makeAssistantEntry("h2", tenMiBText, 2000),
    ];
    const headTrim = enforceWindowMemoryBudget(overBudgetEntries, "trim_head");
    expect(headTrim.trimmed).toBe(true);
    expect(headTrim.entries.map((entry) => entry.id)).toEqual(["h2"]);
    expect(headTrim.boundaryOffset).toBe(2000);

    const tailTrim = enforceWindowMemoryBudget(overBudgetEntries, "trim_tail");
    expect(tailTrim.trimmed).toBe(true);
    expect(tailTrim.entries.map((entry) => entry.id)).toEqual(["h1"]);
    expect(tailTrim.boundaryOffset).toBe(1000);
  });

  it("applyWindowBudgetToState 在 trim_tail 分别隔离 boundaryOffset == null 与 != null（含 0 与正数）", () => {
    const entriesWithoutOffsets = Array.from(
      { length: MAX_SESSION_WINDOW_ENTRIES + 1 },
      (_, index) => makeAssistantEntry(`tail-null-${index}`, "msg"),
    );
    const trimmedNull = applyWindowBudgetToState(
      makeReadyState({
        entries: entriesWithoutOffsets,
        hasLaterHistory: true,
        latestLogOffset: 999,
      }),
      "trim_tail",
    );
    expect(trimmedNull.entries).toHaveLength(MAX_SESSION_WINDOW_ENTRIES);
    expect(trimmedNull.hasLaterHistory).toBe(false);
    expect(trimmedNull.latestLogOffset).toBeNull();

    const entriesWithPositiveOffsets = Array.from(
      { length: MAX_SESSION_WINDOW_ENTRIES + 1 },
      (_, index) =>
        makeAssistantEntry(`tail-pos-${index}`, "msg", (index + 1) * 10),
    );
    const trimmedPositive = applyWindowBudgetToState(
      makeReadyState({
        entries: entriesWithPositiveOffsets,
        hasLaterHistory: false,
        latestLogOffset: null,
      }),
      "trim_tail",
    );
    expect(trimmedPositive.entries).toHaveLength(MAX_SESSION_WINDOW_ENTRIES);
    expect(trimmedPositive.hasLaterHistory).toBe(true);
    expect(trimmedPositive.latestLogOffset).toBe(
      MAX_SESSION_WINDOW_ENTRIES * 10,
    );

    const entriesWithZeroOffset = Array.from(
      { length: MAX_SESSION_WINDOW_ENTRIES + 1 },
      (_, index) => makeAssistantEntry(`tail-zero-${index}`, "msg", 0),
    );
    const trimmedZero = applyWindowBudgetToState(
      makeReadyState({
        entries: entriesWithZeroOffset,
        hasLaterHistory: false,
        latestLogOffset: null,
      }),
      "trim_tail",
    );
    expect(trimmedZero.hasLaterHistory).toBe(true);
    expect(trimmedZero.latestLogOffset).toBe(0);
  });

  it("applyWindowBudgetToState 在 trim_head 分别隔离 boundaryOffset == null 与 != null（含 0 与正数）", () => {
    const entriesWithoutOffsets = Array.from(
      { length: MAX_SESSION_WINDOW_ENTRIES + 1 },
      (_, index) => makeAssistantEntry(`head-null-${index}`, "msg"),
    );
    const trimmedNull = applyWindowBudgetToState(
      makeReadyState({
        entries: entriesWithoutOffsets,
        hasEarlierHistory: true,
        earliestLogOffset: 999,
      }),
      "trim_head",
    );
    expect(trimmedNull.entries).toHaveLength(MAX_SESSION_WINDOW_ENTRIES);
    expect(trimmedNull.hasEarlierHistory).toBe(false);
    expect(trimmedNull.earliestLogOffset).toBeNull();

    const entriesWithPositiveOffsets = Array.from(
      { length: MAX_SESSION_WINDOW_ENTRIES + 1 },
      (_, index) =>
        makeAssistantEntry(`head-pos-${index}`, "msg", (index + 1) * 10),
    );
    const trimmedPositive = applyWindowBudgetToState(
      makeReadyState({
        entries: entriesWithPositiveOffsets,
        hasEarlierHistory: false,
        earliestLogOffset: null,
      }),
      "trim_head",
    );
    expect(trimmedPositive.entries).toHaveLength(MAX_SESSION_WINDOW_ENTRIES);
    expect(trimmedPositive.hasEarlierHistory).toBe(true);
    expect(trimmedPositive.earliestLogOffset).toBe(20);

    const entriesWithZeroOffset = Array.from(
      { length: MAX_SESSION_WINDOW_ENTRIES + 1 },
      (_, index) => makeAssistantEntry(`head-zero-${index}`, "msg", 0),
    );
    const trimmedZero = applyWindowBudgetToState(
      makeReadyState({
        entries: entriesWithZeroOffset,
        hasEarlierHistory: false,
        earliestLogOffset: null,
      }),
      "trim_head",
    );
    expect(trimmedZero.hasEarlierHistory).toBe(true);
    expect(trimmedZero.earliestLogOffset).toBe(0);
  });
});

describe("HYDRATE hasLaterHistory 空偏移守卫隔离", () => {
  it("分别隔离 action.hasLater === true 与 latestOffset != null 复合子条件", () => {
    // 子条件 2 反转：hasLater=true 但 windowEndOffset 缺失且全部条目无有效 logOffset -> false
    const noOffsetState = messageStreamReducer(createInitialState(), {
      type: "HYDRATE",
      hasLater: true,
      windowEndOffset: null,
      items: [makeHistoryMsg("m-no-offset", "body")],
    });
    expect(noOffsetState.latestLogOffset).toBeNull();
    expect(noOffsetState.hasLaterHistory).toBe(false);

    // 子条件 1 反转：hasLater=false 但 latestOffset != null -> false
    const falseWithOffset = messageStreamReducer(createInitialState(), {
      type: "HYDRATE",
      hasLater: false,
      windowEndOffset: 500,
      items: [makeHistoryMsg("m-false", "body", 500)],
    });
    expect(falseWithOffset.latestLogOffset).toBe(500);
    expect(falseWithOffset.hasLaterHistory).toBe(false);

    // 双真（显式正偏移）-> true
    const trueWithExplicitOffset = messageStreamReducer(createInitialState(), {
      type: "HYDRATE",
      hasLater: true,
      windowEndOffset: 500,
      items: [makeHistoryMsg("m-true", "body", 400)],
    });
    expect(trueWithExplicitOffset.latestLogOffset).toBe(500);
    expect(trueWithExplicitOffset.hasLaterHistory).toBe(true);

    // 双真（显式 0 偏移，锁定 != null 而非 > 0）-> true
    const trueWithZeroOffset = messageStreamReducer(createInitialState(), {
      type: "HYDRATE",
      hasLater: true,
      windowEndOffset: 0,
      items: [makeHistoryMsg("m-zero", "body", 0)],
    });
    expect(trueWithZeroOffset.latestLogOffset).toBe(0);
    expect(trueWithZeroOffset.hasLaterHistory).toBe(true);

    // 双真（回落自条目最大 logOffset）-> true
    const trueWithDerivedOffset = messageStreamReducer(createInitialState(), {
      type: "HYDRATE",
      hasLater: true,
      items: [makeHistoryMsg("m-derived", "body", 320)],
    });
    expect(trueWithDerivedOffset.latestLogOffset).toBe(320);
    expect(trueWithDerivedOffset.hasLaterHistory).toBe(true);
  });
});

describe("PREPEND_HISTORY 与 APPEND_HISTORY 纯函数方向边界隔离", () => {
  it("prependEarlierHistory 未触发 trim_tail 时保留原 hasLaterHistory（false->false 与 true->true），触发 trim_tail 按 boundaryOffset 置位", () => {
    const baseFalse = makeReadyState({
      entries: [makeAssistantEntry("m2", "new", 500)],
      hasEarlierHistory: true,
      earliestLogOffset: 500,
      hasLaterHistory: false,
      latestLogOffset: 500,
    });
    const keptFalse = prependEarlierHistory(baseFalse, {
      type: "PREPEND_HISTORY",
      items: [makeHistoryMsg("m1", "old", 100)],
      hasEarlier: false,
      windowStartOffset: null,
    });
    expect(keptFalse.hasLaterHistory).toBe(false);
    expect(keptFalse.latestLogOffset).toBe(500);

    const baseTrue = makeReadyState({
      entries: [makeAssistantEntry("m2", "mid", 500)],
      hasEarlierHistory: true,
      earliestLogOffset: 500,
      hasLaterHistory: true,
      latestLogOffset: 500,
    });
    const keptTrue = prependEarlierHistory(baseTrue, {
      type: "PREPEND_HISTORY",
      items: [makeHistoryMsg("m1", "old", 100)],
      hasEarlier: false,
      windowStartOffset: null,
    });
    expect(keptTrue.hasLaterHistory).toBe(true);
    expect(keptTrue.latestLogOffset).toBe(500);

    // 超 300 条触发 trim_tail（有效偏移）-> hasLaterHistory 置 true
    const baseForTrim = makeReadyState({
      entries: Array.from({ length: 180 }, (_, index) =>
        makeAssistantEntry(`cur-${index}`, "cur", 20000 + index * 10),
      ),
      hasEarlierHistory: true,
      earliestLogOffset: 20000,
      hasLaterHistory: false,
      latestLogOffset: 21790,
    });
    const trimmedWithOffset = prependEarlierHistory(baseForTrim, {
      type: "PREPEND_HISTORY",
      items: Array.from({ length: 150 }, (_, index) =>
        makeHistoryMsg(`old-${index}`, "old", 1000 + index * 10),
      ),
      hasEarlier: true,
      windowStartOffset: 1000,
    });
    expect(trimmedWithOffset.entries).toHaveLength(MAX_SESSION_WINDOW_ENTRIES);
    expect(trimmedWithOffset.hasLaterHistory).toBe(true);
    expect(trimmedWithOffset.latestLogOffset).not.toBeNull();
    expect(trimmedWithOffset.latestLogOffset).toBeLessThan(21790);

    // 超 300 条触发 trim_tail（全部无有效偏移）-> hasLaterHistory 置 false、latestLogOffset 为 null
    const baseNoOffset = makeReadyState({
      entries: Array.from({ length: 180 }, (_, index) =>
        makeAssistantEntry(`cur-no-${index}`, "cur"),
      ),
      hasEarlierHistory: true,
      earliestLogOffset: 20000,
      hasLaterHistory: true,
      latestLogOffset: 21790,
    });
    const trimmedWithoutOffset = prependEarlierHistory(baseNoOffset, {
      type: "PREPEND_HISTORY",
      items: Array.from({ length: 150 }, (_, index) =>
        makeHistoryMsg(`old-no-${index}`, "old"),
      ),
      hasEarlier: false,
      windowStartOffset: null,
    });
    expect(trimmedWithoutOffset.entries).toHaveLength(
      MAX_SESSION_WINDOW_ENTRIES,
    );
    expect(trimmedWithoutOffset.hasLaterHistory).toBe(false);
    expect(trimmedWithoutOffset.latestLogOffset).toBeNull();
  });

  it("appendLaterHistoryEntries 未触发 trim_head 时保留原 hasEarlierHistory/earliestLogOffset（false/null 与 true/120），触发 trim_head 按 boundaryOffset 置位", () => {
    const baseFalse = makeReadyState({
      entries: [makeAssistantEntry("m1", "head", 100)],
      hasEarlierHistory: false,
      earliestLogOffset: null,
      hasLaterHistory: true,
      latestLogOffset: 100,
    });
    const keptFalseEmpty = appendLaterHistoryEntries(baseFalse, {
      type: "APPEND_HISTORY",
      items: [],
      hasLater: false,
      windowEndOffset: null,
    });
    expect(keptFalseEmpty.hasEarlierHistory).toBe(false);
    expect(keptFalseEmpty.earliestLogOffset).toBeNull();

    const keptFalseNonEmpty = appendLaterHistoryEntries(baseFalse, {
      type: "APPEND_HISTORY",
      items: [makeHistoryMsg("m2", "tail", 200)],
      hasLater: false,
      windowEndOffset: 200,
    });
    expect(keptFalseNonEmpty.hasEarlierHistory).toBe(false);
    expect(keptFalseNonEmpty.earliestLogOffset).toBeNull();

    const baseTrue = makeReadyState({
      entries: [makeAssistantEntry("m2", "mid", 200)],
      hasEarlierHistory: true,
      earliestLogOffset: 120,
      hasLaterHistory: true,
      latestLogOffset: 200,
    });
    const keptTrue = appendLaterHistoryEntries(baseTrue, {
      type: "APPEND_HISTORY",
      items: [makeHistoryMsg("m3", "tail", 300)],
      hasLater: false,
      windowEndOffset: 300,
    });
    expect(keptTrue.hasEarlierHistory).toBe(true);
    expect(keptTrue.earliestLogOffset).toBe(120);

    // 超 300 条触发 trim_head（有效偏移）-> hasEarlierHistory 置 true 并更新 earliestLogOffset
    const trimmedWithOffset = appendLaterHistoryEntries(baseFalse, {
      type: "APPEND_HISTORY",
      items: Array.from({ length: 305 }, (_, index) =>
        makeHistoryMsg(`later-${index}`, "later", 1000 + index * 10),
      ),
      hasLater: false,
      windowEndOffset: 4040,
    });
    expect(trimmedWithOffset.entries).toHaveLength(MAX_SESSION_WINDOW_ENTRIES);
    expect(trimmedWithOffset.hasEarlierHistory).toBe(true);
    expect(trimmedWithOffset.earliestLogOffset).not.toBeNull();
    expect(trimmedWithOffset.earliestLogOffset).toBeGreaterThanOrEqual(1000);

    // 超 300 条触发 trim_head（全部无有效偏移）-> hasEarlierHistory 置 false、earliestLogOffset 为 null
    const baseNoOffset = makeReadyState({
      entries: [makeAssistantEntry("m-no", "head")],
      hasEarlierHistory: true,
      earliestLogOffset: 120,
      hasLaterHistory: true,
      latestLogOffset: 200,
    });
    const trimmedWithoutOffset = appendLaterHistoryEntries(baseNoOffset, {
      type: "APPEND_HISTORY",
      items: Array.from({ length: 305 }, (_, index) =>
        makeHistoryMsg(`later-no-${index}`, "later"),
      ),
      hasLater: false,
      windowEndOffset: null,
    });
    expect(trimmedWithoutOffset.entries).toHaveLength(
      MAX_SESSION_WINDOW_ENTRIES,
    );
    expect(trimmedWithoutOffset.hasEarlierHistory).toBe(false);
    expect(trimmedWithoutOffset.earliestLogOffset).toBeNull();
  });
});

describe("Hook 与 useAgentMessageStream 双向边界防乒乓 / 防僵尸按钮隔离", () => {
  beforeEach(() => {
    clearAgentMessageStreamCacheForTest();
    mocks.handler = null;
    readAgentTimelineMock.mockReset();
  });

  afterEach(() => {
    clearAgentMessageStreamCacheForTest();
  });

  it("useLoadEarlierTimeline 不向 PREPEND_HISTORY 透传后端单页 hasLater", async () => {
    const dispatched: MessageStreamAction[] = [];
    const stateRef = {
      current: makeReadyState({
        hasEarlierHistory: true,
        earliestLogOffset: 500,
        hasLaterHistory: false,
        latestLogOffset: 800,
      }),
    };
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [makeHistoryMsg("m-old", "old", 100)],
      effort: null,
      model: null,
      hasEarlier: false,
      windowStartOffset: 100,
      hasLater: true,
      windowEndOffset: 499,
      logSizeBytes: 1024,
      reasoningOmitted: false,
    });

    const { result } = renderHook(
      () =>
        useLoadEarlierTimeline({
          projectId: 1,
          sessionId: 101,
          stateRef,
          dispatch: (action) => dispatched.push(action),
          advanceLogOffset: vi.fn(),
          getFallbackOffset: () => undefined,
        }),
      { wrapper },
    );

    await act(async () => {
      result.current();
      await Promise.resolve();
    });

    expect(dispatched).toHaveLength(2);
    expect(dispatched[1].type).toBe("PREPEND_HISTORY");
    expect("hasLater" in dispatched[1]).toBe(false);
    expect(messageStreamReducer(stateRef.current, dispatched[1])).toMatchObject(
      {
        hasEarlierHistory: false,
        earliestLogOffset: null,
        hasLaterHistory: false,
        latestLogOffset: 800,
      },
    );
  });

  it("useLoadLaterTimeline 在非空页与空页均不向 APPEND_HISTORY 透传后端单页 hasEarlier 与 windowStartOffset", async () => {
    const dispatched: MessageStreamAction[] = [];
    const stateRef = {
      current: makeReadyState({
        hasEarlierHistory: false,
        earliestLogOffset: null,
        hasLaterHistory: true,
        latestLogOffset: 500,
      }),
    };
    readAgentTimelineMock
      .mockResolvedValueOnce({
        items: [makeHistoryMsg("m-new", "newer", 700)],
        effort: null,
        model: null,
        hasEarlier: true,
        windowStartOffset: 500,
        hasLater: true,
        windowEndOffset: 750,
        logSizeBytes: 2048,
      })
      .mockResolvedValueOnce({
        items: [],
        effort: null,
        model: null,
        hasEarlier: true,
        windowStartOffset: null,
        hasLater: false,
        windowEndOffset: null,
        logSizeBytes: 2048,
      });

    const { result } = renderHook(
      () =>
        useLoadLaterTimeline({
          projectId: 1,
          sessionId: 102,
          stateRef,
          dispatch: (action) => dispatched.push(action),
          advanceLogOffset: vi.fn(),
          getFallbackOffset: () => undefined,
        }),
      { wrapper },
    );

    // 1) 非空页带 hasEarlier=true & windowStartOffset=500
    await act(async () => {
      result.current.loadLater();
      await Promise.resolve();
    });
    const nonEmptyAppend = dispatched[1];
    expect(nonEmptyAppend.type).toBe("APPEND_HISTORY");
    expect("hasEarlier" in nonEmptyAppend).toBe(false);
    expect("windowStartOffset" in nonEmptyAppend).toBe(false);
    expect(
      messageStreamReducer(stateRef.current, nonEmptyAppend),
    ).toMatchObject({
      hasEarlierHistory: false,
      earliestLogOffset: null,
      hasLaterHistory: true,
      latestLogOffset: 750,
    });

    // 2) 空页 items: [] 带 hasEarlier=true & windowStartOffset=null
    stateRef.current = makeReadyState({
      hasEarlierHistory: true,
      earliestLogOffset: 120,
      hasLaterHistory: true,
      latestLogOffset: 750,
    });
    await act(async () => {
      result.current.loadLater();
      await Promise.resolve();
    });
    const emptyAppend = dispatched[3];
    expect(emptyAppend.type).toBe("APPEND_HISTORY");
    expect("hasEarlier" in emptyAppend).toBe(false);
    expect("windowStartOffset" in emptyAppend).toBe(false);
    expect(messageStreamReducer(stateRef.current, emptyAppend)).toMatchObject({
      hasEarlierHistory: true,
      earliestLogOffset: 120,
      hasLaterHistory: false,
    });
  });

  it("useAgentMessageStream 闭环：Open -> loadEarlier 到顶无底部条且实时事件不被阻塞", async () => {
    readAgentTimelineMock
      .mockResolvedValueOnce({
        items: [makeHistoryMsg("m-2", "latest", 500)],
        effort: null,
        model: null,
        hasEarlier: true,
        windowStartOffset: 500,
        hasLater: false,
        windowEndOffset: 550,
        logSizeBytes: 600,
      })
      .mockResolvedValueOnce({
        items: [makeHistoryMsg("m-1", "earliest", 100)],
        effort: null,
        model: null,
        hasEarlier: false,
        windowStartOffset: 100,
        // 真实后端 Before 单页返回 hasLater: true，但整窗已包含尾部
        hasLater: true,
        windowEndOffset: 499,
        logSizeBytes: 600,
      });

    const { result } = renderHook(
      () =>
        useAgentMessageStream({
          projectId: 1,
          sessionId: 201,
          viewScope: "main",
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.state.isInitialized).toBe(true);
    });
    expect(result.current.state.hasEarlierHistory).toBe(true);
    expect(result.current.state.hasLaterHistory).toBe(false);

    await act(async () => {
      result.current.loadEarlier();
      await Promise.resolve();
    });

    expect(result.current.state.hasEarlierHistory).toBe(false);
    expect(result.current.state.earliestLogOffset).toBeNull();
    expect(result.current.state.hasLaterHistory).toBe(false);
    expect(result.current.state.latestLogOffset).toBe(550);
    expect(
      result.current.state.entries
        .filter((entry) => entry.kind !== "turn_boundary")
        .map((entry) => entry.id),
    ).toEqual(["m-1", "m-2"]);

    // 未被错误锁进历史窗口：实时事件仍可正常进入尾部
    act(() => {
      mocks.handler?.({
        projectId: 1,
        sessionId: 201,
        seq: 1,
        epoch: "e1",
        logOffset: 700,
        event: {
          type: "timeline",
          seq: 1,
          timestamp: 1000,
          item: {
            type: "assistant_message",
            messageId: "m-live",
            text: "live-after-load-earlier",
          },
        },
      });
    });
    await waitFor(() => {
      expect(
        result.current.state.entries.some((entry) => entry.id === "m-live"),
      ).toBe(true);
    });
  });

  it("useAgentMessageStream 闭环：已到顶态触发 loadLater（新条目与空页均带 hasEarlier: true）不复活顶部僵尸按钮", async () => {
    readAgentTimelineMock
      .mockResolvedValueOnce({
        items: [makeHistoryMsg("m-mid", "middle", 500)],
        effort: null,
        model: null,
        hasEarlier: true,
        windowStartOffset: 500,
        hasLater: true,
        windowEndOffset: 550,
        logSizeBytes: 1200,
      })
      .mockResolvedValueOnce({
        items: [makeHistoryMsg("m-top", "top", 100)],
        effort: null,
        model: null,
        hasEarlier: false,
        windowStartOffset: 100,
        hasLater: true,
        windowEndOffset: 499,
        logSizeBytes: 1200,
      })
      .mockResolvedValueOnce({
        items: [makeHistoryMsg("m-next", "next", 700)],
        effort: null,
        model: null,
        // 真实后端 After 单页返回 hasEarlier: true & windowStartOffset: 550
        hasEarlier: true,
        windowStartOffset: 550,
        hasLater: true,
        windowEndOffset: 750,
        logSizeBytes: 1200,
      })
      .mockResolvedValueOnce({
        items: [],
        effort: null,
        model: null,
        // 空页仍返回 hasEarlier: true & windowStartOffset: null
        hasEarlier: true,
        windowStartOffset: null,
        hasLater: false,
        windowEndOffset: null,
        logSizeBytes: 1200,
      });

    const { result } = renderHook(
      () =>
        useAgentMessageStream({
          projectId: 1,
          sessionId: 202,
          viewScope: "main",
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.state.isInitialized).toBe(true);
    });

    // 1) 向上翻页到达顶部，同时保持 hasLaterHistory === true
    await act(async () => {
      result.current.loadEarlier();
      await Promise.resolve();
    });
    expect(result.current.state.hasEarlierHistory).toBe(false);
    expect(result.current.state.earliestLogOffset).toBeNull();
    expect(result.current.state.hasLaterHistory).toBe(true);

    // 2) 向下翻页拉回新条目（带 hasEarlier: true & windowStartOffset: 550）：不复活顶部按钮，不篡改 earliestLogOffset
    await act(async () => {
      result.current.loadLater();
      await Promise.resolve();
    });
    expect(result.current.state.hasEarlierHistory).toBe(false);
    expect(result.current.state.earliestLogOffset).toBeNull();
    expect(result.current.state.hasLaterHistory).toBe(true);
    expect(result.current.state.latestLogOffset).toBe(750);

    // 3) 再次向下翻页返空页（带 hasEarlier: true & windowStartOffset: null）：不复活顶部僵尸按钮
    await act(async () => {
      result.current.loadLater();
      await Promise.resolve();
    });
    expect(result.current.state.hasEarlierHistory).toBe(false);
    expect(result.current.state.earliestLogOffset).toBeNull();
    expect(result.current.state.hasLaterHistory).toBe(false);
    expect(
      result.current.state.entries
        .filter((entry) => entry.kind !== "turn_boundary")
        .map((entry) => entry.id),
    ).toEqual(["m-top", "m-mid", "m-next"]);
  });
});
