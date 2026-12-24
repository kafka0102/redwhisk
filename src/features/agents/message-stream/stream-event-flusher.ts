// 消息流事件的帧级/后台定时器批处理调度器。
// 窗口聚焦时走 requestAnimationFrame，失焦时回退 setTimeout(16) 防 rAF 节流饥饿。

import type { BufferedStreamEvent } from "./hidden-stream-buffer";

export interface StreamEventFlusherOptions {
  isWindowFocused: () => boolean;
  isDisposed: () => boolean;
  onFlush: (events: BufferedStreamEvent[]) => void;
}

export interface StreamEventFlusher {
  push: (item: BufferedStreamEvent) => void;
  schedule: () => void;
  flushNow: () => void;
  cancel: () => void;
  clear: () => void;
}

export function createStreamEventFlusher({
  isWindowFocused,
  isDisposed,
  onFlush,
}: StreamEventFlusherOptions): StreamEventFlusher {
  let pendingEvents: BufferedStreamEvent[] = [];
  let cancelPending: (() => void) | null = null;

  const flush = () => {
    cancelPending = null;
    if (isDisposed() || pendingEvents.length === 0) {
      pendingEvents = [];
      return;
    }
    const events = pendingEvents;
    pendingEvents = [];
    onFlush(events);
  };

  const cancel = () => {
    if (cancelPending === null) {
      return;
    }
    const stop = cancelPending;
    cancelPending = null;
    stop();
  };

  const schedule = () => {
    if (cancelPending !== null) {
      return;
    }
    if (
      isWindowFocused() &&
      typeof globalThis.requestAnimationFrame === "function"
    ) {
      const id = globalThis.requestAnimationFrame(flush);
      cancelPending = () => globalThis.cancelAnimationFrame(id);
    } else {
      const id = globalThis.setTimeout(flush, 16);
      cancelPending = () => globalThis.clearTimeout(id);
    }
  };

  return {
    push: (item) => {
      pendingEvents.push(item);
    },
    schedule,
    flushNow: () => {
      cancel();
      flush();
    },
    cancel,
    clear: () => {
      pendingEvents = [];
    },
  };
}
