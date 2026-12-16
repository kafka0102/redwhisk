import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentStreamEventEnvelope } from "../agent-stream-types";
import {
  AGENT_SESSION_STREAM_EVENT,
  subscribeAgentSessionStream,
} from "./agent-stream-events";

const listenMock = vi.fn();

vi.mock("@tauri-apps/api/event", () => ({
  listen: (...args: unknown[]) => listenMock(...args),
}));

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeEnvelope(sessionId: number): AgentStreamEventEnvelope {
  return {
    projectId: 1,
    sessionId,
    seq: 1,
    epoch: "epoch-1",
    event: {
      type: "thread_started",
      threadId: `s-${sessionId}`,
    },
  };
}

describe("subscribeAgentSessionStream", () => {
  beforeEach(() => {
    listenMock.mockReset();
  });

  it("多 session 并发订阅仅调用 1 次底层 listen，并按 sessionId 精准路由", async () => {
    const unlisten = vi.fn();
    const capture: {
      callback: ((event: { payload: AgentStreamEventEnvelope }) => void) | null;
    } = { callback: null };
    listenMock.mockImplementationOnce(
      (
        _name: string,
        cb: (event: { payload: AgentStreamEventEnvelope }) => void,
      ) => {
        capture.callback = cb;
        return Promise.resolve(unlisten);
      },
    );

    const handlerA = vi.fn();
    const handlerB = vi.fn();
    const wildcardHandler = vi.fn();

    const [unsubA, unsubB, unsubWildcard] = await Promise.all([
      subscribeAgentSessionStream(handlerA, { sessionId: 10 }),
      subscribeAgentSessionStream(handlerB, { sessionId: 20 }),
      subscribeAgentSessionStream(wildcardHandler),
    ]);

    expect(listenMock).toHaveBeenCalledTimes(1);
    expect(listenMock).toHaveBeenCalledWith(
      AGENT_SESSION_STREAM_EVENT,
      expect.any(Function),
    );

    const env10 = makeEnvelope(10);
    capture.callback?.({ payload: env10 });
    expect(handlerA).toHaveBeenCalledTimes(1);
    expect(handlerA).toHaveBeenCalledWith(env10);
    expect(handlerB).not.toHaveBeenCalled();
    expect(wildcardHandler).toHaveBeenCalledTimes(1);

    const env20 = makeEnvelope(20);
    capture.callback?.({ payload: env20 });
    expect(handlerB).toHaveBeenCalledTimes(1);
    expect(handlerB).toHaveBeenCalledWith(env20);
    expect(handlerA).toHaveBeenCalledTimes(1);
    expect(wildcardHandler).toHaveBeenCalledTimes(2);

    unsubA();
    expect(unlisten).not.toHaveBeenCalled();
    unsubB();
    expect(unlisten).not.toHaveBeenCalled();
    unsubWildcard();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("底层 listen reject 时向全部等待方传播 reject，清理 slot 后可重新订阅恢复", async () => {
    const deferred = createDeferred<() => void>();
    listenMock.mockImplementationOnce(() => deferred.promise);

    const p1 = subscribeAgentSessionStream(vi.fn(), { sessionId: 1 });
    const p2 = subscribeAgentSessionStream(vi.fn(), { sessionId: 2 });

    deferred.reject(new Error("stream bus down"));

    await expect(p1).rejects.toThrow("stream bus down");
    await expect(p2).rejects.toThrow("stream bus down");

    const recoveryUnlisten = vi.fn();
    listenMock.mockImplementationOnce(() => Promise.resolve(recoveryUnlisten));
    const unsub = await subscribeAgentSessionStream(vi.fn(), { sessionId: 1 });
    expect(listenMock).toHaveBeenCalledTimes(2);
    unsub();
    expect(recoveryUnlisten).toHaveBeenCalledTimes(1);
  });
});
