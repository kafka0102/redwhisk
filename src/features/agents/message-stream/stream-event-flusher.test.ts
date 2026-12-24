import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createStreamEventFlusher } from "./stream-event-flusher";

describe("createStreamEventFlusher 独立调度与边界隔离", () => {
  let originalRaf: typeof globalThis.requestAnimationFrame;
  let originalCaf: typeof globalThis.cancelAnimationFrame;

  beforeEach(() => {
    originalRaf = globalThis.requestAnimationFrame;
    originalCaf = globalThis.cancelAnimationFrame;
    vi.useFakeTimers();
  });

  afterEach(() => {
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCaf;
    vi.useRealTimers();
  });

  function makeEvent(seq: number) {
    return {
      event: {
        type: "timeline" as const,
        item: {
          type: "assistant_message" as const,
          messageId: `f-${seq}`,
          text: `t-${seq}`,
        },
        seq,
        timestamp: seq,
      },
      logOffset: seq,
    };
  }

  it("聚焦态使用 requestAnimationFrame、重复 schedule 去重且 cancel 调用 cancelAnimationFrame", () => {
    const callbacks: FrameRequestCallback[] = [];
    const rafMock = vi.fn((cb: FrameRequestCallback) => {
      callbacks.push(cb);
      return 77;
    });
    const cafMock = vi.fn();
    globalThis.requestAnimationFrame = rafMock;
    globalThis.cancelAnimationFrame = cafMock;
    const onFlush = vi.fn();

    const flusher = createStreamEventFlusher({
      isWindowFocused: () => true,
      isDisposed: () => false,
      onFlush,
    });

    flusher.cancel(); // 空闲 cancel 为 no-op
    flusher.push(makeEvent(1));
    flusher.schedule();
    flusher.schedule();
    expect(rafMock).toHaveBeenCalledTimes(1);

    flusher.cancel();
    expect(cafMock).toHaveBeenCalledWith(77);
    expect(onFlush).not.toHaveBeenCalled();

    flusher.schedule();
    expect(rafMock).toHaveBeenCalledTimes(2);
    callbacks[1](performance.now());
    expect(onFlush).toHaveBeenCalledTimes(1);
    expect(onFlush.mock.calls[0][0]).toHaveLength(1);
  });

  it("失焦态或无 rAF 环境使用 setTimeout(16)，flushNow 取消定时器并立即刷出，clear 丢弃队列，disposed 不触发回调", () => {
    const onFlush = vi.fn();
    let focused = false;
    let disposed = false;
    const rafMock = vi.fn(() => 99);
    globalThis.requestAnimationFrame = rafMock;

    const flusher = createStreamEventFlusher({
      isWindowFocused: () => focused,
      isDisposed: () => disposed,
      onFlush,
    });

    // 失焦态 -> setTimeout(16)
    flusher.push(makeEvent(1));
    flusher.schedule();
    expect(rafMock).not.toHaveBeenCalled();
    vi.advanceTimersByTime(15);
    expect(onFlush).not.toHaveBeenCalled();
    flusher.flushNow();
    expect(onFlush).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(16);
    expect(onFlush).toHaveBeenCalledTimes(1);

    // 聚焦但全局无 requestAnimationFrame -> 回退 setTimeout(16)
    focused = true;
    Reflect.deleteProperty(globalThis, "requestAnimationFrame");
    flusher.push(makeEvent(2));
    flusher.schedule();
    vi.advanceTimersByTime(16);
    expect(onFlush).toHaveBeenCalledTimes(2);

    // clear 丢弃已入队事件，空 flushNow 不触发 onFlush
    flusher.push(makeEvent(3));
    flusher.clear();
    flusher.flushNow();
    expect(onFlush).toHaveBeenCalledTimes(2);

    // disposed 为 true 时即使有积压也不触发 onFlush 且清空队列
    disposed = true;
    flusher.push(makeEvent(4));
    flusher.flushNow();
    disposed = false;
    flusher.flushNow();
    expect(onFlush).toHaveBeenCalledTimes(2);
  });
});
