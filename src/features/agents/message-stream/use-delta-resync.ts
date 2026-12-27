// 监听 timeline_delta 失配标志（needsDeltaResync），节流触发全量 readAgentTimeline 自愈。

import { useEffect, useRef } from "react";
import type { Dispatch } from "react";

import type { MessageStreamAction } from "./message-stream-types";
import { catchupOrReplaySession } from "./replay-agent-timeline";

export const DELTA_RESYNC_THROTTLE_MS = 300;

export interface UseDeltaResyncOptions {
  projectId: number;
  sessionId: number;
  readOnly: boolean;
  isActive: boolean;
  needsDeltaResync: boolean;
  dispatch: Dispatch<MessageStreamAction>;
  advanceLogOffset: (offset: number | null | undefined) => void;
  getFallbackOffset: () => number | undefined;
  setReplaying: (value: boolean) => void;
  formatError: (error: unknown) => string;
}

/**
 * 当 `needsDeltaResync` 为 true（缺失基线或 UTF-16 偏移失配）时，
 * 节流发起全量 `readAgentTimeline` 回放并经 `HYDRATE` 复位失配标志。
 */
export function useDeltaResync({
  projectId,
  sessionId,
  readOnly,
  isActive,
  needsDeltaResync,
  dispatch,
  advanceLogOffset,
  getFallbackOffset,
  setReplaying,
  formatError,
}: UseDeltaResyncOptions): void {
  const callbacksRef = useRef({
    dispatch,
    advanceLogOffset,
    getFallbackOffset,
    setReplaying,
    formatError,
  });
  useEffect(() => {
    callbacksRef.current = {
      dispatch,
      advanceLogOffset,
      getFallbackOffset,
      setReplaying,
      formatError,
    };
  }, [
    advanceLogOffset,
    dispatch,
    formatError,
    getFallbackOffset,
    setReplaying,
  ]);

  const sessionKey = `${projectId}:${sessionId}`;
  const lastAttemptAtRef = useRef(-Infinity);
  const epochRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    lastAttemptAtRef.current = -Infinity;
    epochRef.current += 1;
    return () => {
      epochRef.current += 1;
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [sessionKey]);

  useEffect(() => {
    if (!needsDeltaResync || readOnly || !isActive) {
      return;
    }

    const triggerResync = () => {
      const token = epochRef.current + 1;
      epochRef.current = token;
      lastAttemptAtRef.current = Date.now();
      const cbs = callbacksRef.current;
      void catchupOrReplaySession({
        projectId,
        sessionId,
        cachedState: undefined,
        readOnly: false,
        isStale: () => epochRef.current !== token,
        dispatch: cbs.dispatch,
        advanceLogOffset: cbs.advanceLogOffset,
        getFallbackOffset: cbs.getFallbackOffset,
        setReplaying: cbs.setReplaying,
        formatError: cbs.formatError,
      });
    };

    const elapsed = Date.now() - lastAttemptAtRef.current;
    if (elapsed >= DELTA_RESYNC_THROTTLE_MS) {
      triggerResync();
      return;
    }

    const delay = DELTA_RESYNC_THROTTLE_MS - elapsed;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      triggerResync();
    }, delay);

    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [isActive, needsDeltaResync, projectId, readOnly, sessionId]);
}
