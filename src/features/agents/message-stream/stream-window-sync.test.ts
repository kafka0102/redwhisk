import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentStreamEventEnvelope } from "../agent-stream-types";
import { createHiddenStreamBuffer } from "./hidden-stream-buffer";
import {
  clearAgentMessageStreamCacheForTest,
  getCachedSessionState,
  isAgentMessageStreamSubscriptionStaleForTest,
  updateCachedSessionState,
} from "./message-stream-cache";
import { createInitialState } from "./message-stream-reducer";
import {
  startWindowStreamSession,
  type StreamWindowSessionSnapshot,
} from "./stream-window-sync";

const mocks = vi.hoisted(() => ({
  handler: null as ((envelope: AgentStreamEventEnvelope) => void) | null,
  subscribeMock: vi.fn(),
  catchupMock: vi.fn(),
}));

vi.mock("./agent-stream-events", () => ({
  subscribeAgentSessionStream: mocks.subscribeMock,
}));

vi.mock("./replay-agent-timeline", () => ({
  catchupOrReplaySession: mocks.catchupMock,
}));

function makeSnapshot(
  overrides: Partial<StreamWindowSessionSnapshot> = {},
): StreamWindowSessionSnapshot {
  return {
    projectId: 1,
    sessionId: 10,
    readOnly: false,
    viewScope: "main",
    subagentId: null,
    ...overrides,
  };
}

function runSession(
  overrides: Partial<Parameters<typeof startWindowStreamSession>[0]> = {},
) {
  return startWindowStreamSession({
    target: makeSnapshot(),
    previous: makeSnapshot(),
    previousState: { ...createInitialState(), isInitialized: true },
    dispatch: vi.fn(),
    advanceLogOffset: vi.fn(),
    getFallbackOffset: () => undefined,
    isWindowFocused: () => true,
    isActive: () => true,
    isCatchingUp: () => false,
    pushCatchupEvent: vi.fn(),
    hiddenBuffer: createHiddenStreamBuffer(),
    setFlushNow: vi.fn(),
    setReplaying: vi.fn(),
    onSyncNeeded: vi.fn(),
    onSessionBound: vi.fn(),
    formatError: String,
    ...overrides,
  });
}

describe("startWindowStreamSession 边界隔离", () => {
  beforeEach(() => {
    clearAgentMessageStreamCacheForTest();
    mocks.handler = null;
    mocks.subscribeMock.mockReset();
    mocks.catchupMock.mockReset();
    mocks.catchupMock.mockResolvedValue(true);
    mocks.subscribeMock.mockImplementation(
      (cb: (envelope: AgentStreamEventEnvelope) => void) => {
        mocks.handler = cb;
        return Promise.resolve(() => {});
      },
    );
  });

  it("仅在 targetChanged 且 previousState.isInitialized 为 true 时写入旧会话缓存", () => {
    const initialized = { ...createInitialState(), isInitialized: true };
    const uninitialized = createInitialState();

    // 同目标不写缓存
    runSession({
      target: makeSnapshot(),
      previous: makeSnapshot(),
      previousState: initialized,
    })();
    expect(getCachedSessionState(1, 10, "main", null)).toBeUndefined();

    // 任一维度变化且 previousState.isInitialized=true 时写旧缓存
    const cases: Array<Partial<StreamWindowSessionSnapshot>> = [
      { sessionId: 11 },
      { projectId: 2 },
      { viewScope: "subagent" },
      { subagentId: "sub-1" },
    ];
    for (const diff of cases) {
      clearAgentMessageStreamCacheForTest();
      const previous = makeSnapshot();
      const target = makeSnapshot(diff);
      runSession({ target, previous, previousState: initialized })();
      expect(getCachedSessionState(1, 10, "main", null)).toBeDefined();
    }

    // 目标变化但 previousState.isInitialized=false 时不写缓存
    clearAgentMessageStreamCacheForTest();
    runSession({
      target: makeSnapshot({ sessionId: 99 }),
      previous: makeSnapshot(),
      previousState: uninitialized,
    })();
    expect(getCachedSessionState(1, 10, "main", null)).toBeUndefined();
  });

  it("readOnly 迁移仅在 readOnly=true 且存在非只读缓存时删除缓存，且仅恢复已初始化缓存", () => {
    const dispatch = vi.fn();

    // readOnly=false 不删除非只读缓存
    updateCachedSessionState(
      1,
      10,
      { ...createInitialState(), isInitialized: true },
      false,
      "main",
      null,
    );
    runSession({ target: makeSnapshot({ readOnly: false }), dispatch })();
    expect(getCachedSessionState(1, 10, "main", null)).toBeDefined();
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: "RESTORE" }),
    );

    // readOnly=true 但无缓存时不抛错
    clearAgentMessageStreamCacheForTest();
    dispatch.mockClear();
    runSession({ target: makeSnapshot({ readOnly: true }), dispatch })();
    expect(dispatch).toHaveBeenCalledWith({ type: "RESET" });

    // 缓存存在但 isInitialized=false 时走 RESET 而非 RESTORE
    updateCachedSessionState(
      1,
      10,
      { ...createInitialState(), isInitialized: false },
      true,
      "main",
      null,
    );
    dispatch.mockClear();
    runSession({ target: makeSnapshot({ readOnly: true }), dispatch })();
    expect(dispatch).toHaveBeenCalledWith({ type: "RESET" });
  });

  it("实时事件严格过滤 projectId 与 sessionId，且订阅在 dispose 后返回 undefined 不抛错", async () => {
    const pushCatchupEvent = vi.fn();
    let resolveSub!: (value: (() => void) | undefined) => void;
    mocks.subscribeMock.mockImplementationOnce(
      (cb: (envelope: AgentStreamEventEnvelope) => void) => {
        mocks.handler = cb;
        return new Promise<(() => void) | undefined>((res) => {
          resolveSub = res;
        });
      },
    );

    const dispose = runSession({
      target: makeSnapshot({ projectId: 1, sessionId: 10 }),
      isCatchingUp: () => true,
      pushCatchupEvent,
    });
    await Promise.resolve();
    await Promise.resolve();

    const makeEnv = (projectId: number, sessionId: number) => ({
      projectId,
      sessionId,
      seq: 1,
      epoch: "e1",
      event: {
        type: "timeline" as const,
        seq: 1,
        timestamp: 1,
        item: { type: "assistant_message" as const, messageId: "m", text: "x" },
      },
    });
    mocks.handler?.(makeEnv(2, 10));
    mocks.handler?.(makeEnv(1, 20));
    expect(pushCatchupEvent).not.toHaveBeenCalled();

    mocks.handler?.(makeEnv(1, 10));
    expect(pushCatchupEvent).toHaveBeenCalledTimes(1);

    dispose();
    resolveSub(undefined);
    await Promise.resolve();
    await Promise.resolve();
    expect(
      isAgentMessageStreamSubscriptionStaleForTest(1, 10, "main", null),
    ).toBe(false);
  });
});
