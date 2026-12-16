import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  createKeyedTauriEventSubscriber,
  subscribeSharedTauriEvent,
  subscribeTauriEvent,
  useTauriEvent,
} from "./use-tauri-event";

interface ListenCapture<T> {
  name: string;
  callback: (event: { payload: T }) => void;
}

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

const listenMock = vi.fn();

vi.mock("@tauri-apps/api/event", () => ({
  listen: (...args: unknown[]) => listenMock(...args),
}));

function captureListener<T>(): {
  capture: ListenCapture<T>;
  unlisten: ReturnType<typeof vi.fn>;
} {
  const unlisten = vi.fn();
  const capture = {
    name: "",
    callback: vi.fn(),
  } as unknown as ListenCapture<T>;
  listenMock.mockImplementationOnce(
    (name: string, callback: (event: { payload: T }) => void) => {
      capture.name = name;
      capture.callback = callback;
      return Promise.resolve(unlisten);
    },
  );
  return { capture, unlisten };
}

describe("subscribeTauriEvent", () => {
  beforeEach(() => {
    listenMock.mockReset();
  });

  it("订阅指定事件名，并在收到事件时把解包后的 payload 交给 handler", async () => {
    const { capture, unlisten } = captureListener<string>();
    const handler = vi.fn();

    const teardown = subscribeTauriEvent<string>("event-a", handler);
    await Promise.resolve();

    expect(listenMock).toHaveBeenCalledTimes(1);
    expect(capture.name).toBe("event-a");

    capture.callback({ payload: "hello" });
    expect(handler).toHaveBeenCalledWith("hello");

    teardown();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("teardown 早于 listen resolve 时，仍在新 unlisten 到手后立即释放（不泄漏）", async () => {
    const deferred = createDeferred<ReturnType<typeof vi.fn>>();
    listenMock.mockImplementationOnce(() => deferred.promise);
    const handler = vi.fn();

    const teardown = subscribeTauriEvent<string>("event-b", handler);
    teardown();

    const lateUnlisten = vi.fn();
    deferred.resolve(lateUnlisten);
    await Promise.resolve();

    expect(lateUnlisten).toHaveBeenCalledTimes(1);
    expect(handler).not.toHaveBeenCalled();
  });
});

describe("useTauriEvent", () => {
  let capturedCallback: ((event: { payload: string }) => void) | null;
  let capturedUnlisten: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    listenMock.mockReset();
    capturedCallback = null;
    capturedUnlisten = vi.fn();
    listenMock.mockImplementation(
      (_name: unknown, callback: (event: { payload: string }) => void) => {
        capturedCallback = callback;
        return Promise.resolve(capturedUnlisten);
      },
    );
  });

  it("挂载即订阅，卸载即释放，且重渲染只更新 handler 不重订阅", async () => {
    const firstHandler = vi.fn();
    const secondHandler = vi.fn();

    const { rerender, unmount } = renderHook(
      ({ handler }) => useTauriEvent<string>("event-c", handler),
      { initialProps: { handler: firstHandler } },
    );
    await Promise.resolve();

    expect(listenMock).toHaveBeenCalledTimes(1);
    expect(capturedUnlisten).not.toHaveBeenCalled();

    // 重渲染只更新 handlerRef，不重新订阅。
    rerender({ handler: secondHandler });
    expect(listenMock).toHaveBeenCalledTimes(1);

    capturedCallback?.({ payload: "ping" });
    expect(secondHandler).toHaveBeenCalledWith("ping");
    expect(firstHandler).not.toHaveBeenCalled();

    // 卸载调用 unlisten，释放监听。
    unmount();
    expect(capturedUnlisten).toHaveBeenCalledTimes(1);
  });
});

describe("subscribeSharedTauriEvent 与 createKeyedTauriEventSubscriber", () => {
  beforeEach(() => {
    listenMock.mockReset();
  });

  it("同事件名并发订阅仅调 1 次 listen，退订第 1 个不释放，退订最后 1 个立即 unlisten", async () => {
    const { capture, unlisten } = captureListener<string>();
    const handlerA = vi.fn();
    const handlerB = vi.fn();

    const [unsubA, unsubB] = await Promise.all([
      subscribeSharedTauriEvent<string>("shared-ev-1", handlerA),
      subscribeSharedTauriEvent<string>("shared-ev-1", handlerB),
    ]);

    expect(listenMock).toHaveBeenCalledTimes(1);
    expect(capture.name).toBe("shared-ev-1");

    capture.callback({ payload: "msg-1" });
    expect(handlerA).toHaveBeenCalledWith("msg-1");
    expect(handlerB).toHaveBeenCalledWith("msg-1");

    unsubA();
    expect(unlisten).not.toHaveBeenCalled();

    // 幂等重复退订不会误释放第 2 个订阅者
    unsubA();
    expect(unlisten).not.toHaveBeenCalled();

    capture.callback({ payload: "msg-2" });
    expect(handlerA).toHaveBeenCalledTimes(1);
    expect(handlerB).toHaveBeenCalledWith("msg-2");

    unsubB();
    expect(unlisten).toHaveBeenCalledTimes(1);

    // slot 已释放后旧底层 callback 晚到不会继续分发
    capture.callback({ payload: "msg-after-unlisten" });
    expect(handlerB).toHaveBeenCalledTimes(2);
  });

  it("pending 期间全部退订在 resolve 后立刻 unlisten（含 subscribeTauriEvent 与 shared 混合/纯 pending 退订）", async () => {
    const deferred = createDeferred<ReturnType<typeof vi.fn>>();
    listenMock.mockImplementationOnce(() => deferred.promise);

    const h1 = vi.fn();
    const h2 = vi.fn();
    const teardown1 = subscribeTauriEvent<string>("shared-pending-ev", h1);
    const teardown2 = subscribeTauriEvent<string>("shared-pending-ev", h2);

    expect(listenMock).toHaveBeenCalledTimes(1);

    teardown1();
    teardown2();

    const lateUnlisten = vi.fn();
    deferred.resolve(lateUnlisten);
    await Promise.resolve();

    expect(lateUnlisten).toHaveBeenCalledTimes(1);
    expect(h1).not.toHaveBeenCalled();
    expect(h2).not.toHaveBeenCalled();
  });

  it("底层 listen reject 时向所有等待方传播 reject，清理 slot 后可重新订阅恢复", async () => {
    const deferred = createDeferred<ReturnType<typeof vi.fn>>();
    listenMock.mockImplementationOnce(() => deferred.promise);

    const p1 = subscribeSharedTauriEvent<string>("shared-reject-ev", vi.fn());
    const p2 = subscribeSharedTauriEvent<string>("shared-reject-ev", vi.fn());

    deferred.reject(new Error("boom"));

    await expect(p1).rejects.toThrow("boom");
    await expect(p2).rejects.toThrow("boom");

    const { capture, unlisten } = captureListener<string>();
    const recovered = vi.fn();
    const unsub = await subscribeSharedTauriEvent<string>(
      "shared-reject-ev",
      recovered,
    );
    expect(listenMock).toHaveBeenCalledTimes(2);
    capture.callback({ payload: "ok" });
    expect(recovered).toHaveBeenCalledWith("ok");
    unsub();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("createKeyedTauriEventSubscriber 按 key 二级索引精准路由且在归零时释放底层 listen", async () => {
    const { capture, unlisten } = captureListener<{
      sessionId: number;
      text: string;
    }>();
    const subscribeBySession = createKeyedTauriEventSubscriber<
      { sessionId: number; text: string },
      number
    >("keyed-ev", (payload) => payload.sessionId);

    const h1 = vi.fn();
    const h2 = vi.fn();
    const [u1, u2] = await Promise.all([
      subscribeBySession(h1, { key: 1 }),
      subscribeBySession(h2, { key: 2 }),
    ]);

    expect(listenMock).toHaveBeenCalledTimes(1);
    capture.callback({ payload: { sessionId: 1, text: "only-1" } });
    expect(h1).toHaveBeenCalledWith({ sessionId: 1, text: "only-1" });
    expect(h2).not.toHaveBeenCalled();

    // 已就绪后追加订阅者复用现成 sharedUnlisten，不重复 listen
    const h3 = vi.fn();
    const u3 = await subscribeBySession(h3, { key: 3 });
    expect(listenMock).toHaveBeenCalledTimes(1);
    capture.callback({ payload: { sessionId: 3, text: "only-3" } });
    expect(h3).toHaveBeenCalledWith({ sessionId: 3, text: "only-3" });

    u1();
    u1(); // 幂等重复释放
    expect(unlisten).not.toHaveBeenCalled();
    u2();
    expect(unlisten).not.toHaveBeenCalled();
    u3();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });
});
