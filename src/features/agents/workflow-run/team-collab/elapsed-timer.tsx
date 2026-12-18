import { useEffect, useState, type ReactNode } from "react";

import { useWindowFocus } from "../../../../shared/window/use-window-focus";
import { formatSubagentElapsed } from "../../message-stream/subagent-roster";

export interface ElapsedTimerProps {
  startedAt: number | null | undefined;
  finishedAt?: number | null;
  isActive?: boolean;
  fallback?: string;
  render?: (elapsedText: string) => ReactNode;
}

const clockListeners = new Set<() => void>();
let currentNowMs = 0;
let clockIntervalId: number | undefined;

function notifyClockListeners(): void {
  for (const listener of Array.from(clockListeners)) {
    listener();
  }
}

function tickElapsedClock(): void {
  currentNowMs = Date.now();
  notifyClockListeners();
}

function subscribeElapsedClock(listener: () => void): () => void {
  clockListeners.add(listener);
  currentNowMs = Date.now();
  if (clockListeners.size === 1) {
    clockIntervalId = window.setInterval(tickElapsedClock, 1_000);
  }
  listener();
  return () => {
    clockListeners.delete(listener);
    if (clockListeners.size === 0) {
      window.clearInterval(clockIntervalId);
      clockIntervalId = undefined;
    }
  };
}

function useElapsedNowMs(isTicking: boolean): number {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    if (!isTicking) {
      return;
    }
    return subscribeElapsedClock(() => {
      setNowMs(currentNowMs);
    });
  }, [isTicking]);

  return nowMs;
}

/**
 * 共享引用计数单定时器耗时显示叶子组件：全局最多维护 1 个 1s interval，
 * 仅在 isActive && isWindowFocused && startedAt 有效且未 finishedAt 时订阅走表。
 */
export function ElapsedTimer({
  startedAt,
  finishedAt = null,
  isActive = true,
  fallback = "0s",
  render,
}: ElapsedTimerProps): ReactNode {
  const isWindowFocused = useWindowFocus();
  const isTicking =
    isActive &&
    isWindowFocused &&
    startedAt != null &&
    Number.isFinite(startedAt) &&
    startedAt > 0 &&
    finishedAt == null;

  const nowMs = useElapsedNowMs(isTicking);
  const elapsedText =
    formatSubagentElapsed(startedAt, finishedAt, nowMs) ?? fallback;

  return render ? render(elapsedText) : elapsedText;
}
