// 结构化消息流的 React hook。
//
// 进入会话时先 `readAgentTimeline` 拿历史 timeline 种子 reducer，再订阅
// `agent-session-stream-event` 事件流。切换 session / viewScope / subagentId 时
// 按复合键从 LRU 缓存恢复并严格隔离，避免主视图与子代理视图互相污染。

import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import type { Dispatch } from "react";

import type {
  AgentStreamEvent,
  TimelineViewScope,
} from "../agent-stream-types";
import {
  createHiddenStreamBuffer,
  drainHiddenStreamBuffer,
  pushHiddenStreamEvent,
  resetHiddenStreamBuffer,
  type BufferedStreamEvent,
  type HiddenStreamBuffer,
} from "./hidden-stream-buffer";
import { runOverflowCatchup } from "./replay-agent-timeline";
import { useDeltaResync } from "./use-delta-resync";
import { useLoadEarlierTimeline } from "./use-load-earlier-timeline";
import { useLoadLaterTimeline } from "./use-load-later-timeline";
import { updateCachedSessionState } from "./message-stream-cache";
import {
  createInitialState,
  messageStreamReducer,
} from "./message-stream-reducer";
import type {
  MessageStreamAction,
  MessageStreamState,
} from "./message-stream-types";
import {
  advanceMaxLogOffset,
  startWindowStreamSession,
  type StreamWindowSessionSnapshot,
} from "./stream-window-sync";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import { useI18n } from "../../../shared/i18n/i18n";
import { useAppWindowFocus } from "../../../shared/window/use-app-window-focus";

export {
  clearAgentMessageStreamCacheForTest,
  isAgentMessageStreamSubscriptionStaleForTest,
} from "./message-stream-cache";

interface UseAgentMessageStreamOptions {
  projectId: number;
  sessionId: number;
  readOnly?: boolean;
  isActive?: boolean;
  viewScope?: TimelineViewScope;
  subagentId?: string | null;
}

/**
 * 订阅并聚合单个 Agent session（及可选 viewScope / subagentId）的结构化消息流。
 */
export function useAgentMessageStream({
  projectId,
  sessionId,
  readOnly = false,
  isActive = true,
  viewScope = "all",
  subagentId = null,
}: UseAgentMessageStreamOptions): {
  state: MessageStreamState;
  dispatch: Dispatch<MessageStreamAction>;
  isSyncing: boolean;
  hasPendingHiddenSync: () => boolean;
  syncVersion: number;
  loadEarlier: () => void;
  loadLater: () => void;
  jumpToLatest: () => void;
} {
  const { t } = useI18n();
  const normalizedSubagentId = viewScope === "subagent" ? subagentId : null;
  const windowFocused = useAppWindowFocus();
  const windowFocusedRef = useRef(windowFocused);
  const flushPendingRef = useRef<(() => void) | null>(null);
  const replayingRef = useRef(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncVersion, setSyncVersion] = useState(0);
  const [state, rawDispatch] = useReducer(
    messageStreamReducer,
    undefined,
    createInitialState,
  );
  const boundTargetRef = useRef<StreamWindowSessionSnapshot>({
    projectId,
    sessionId,
    readOnly,
    viewScope,
    subagentId: normalizedSubagentId,
  });
  const stateRef = useRef(state);
  const isActiveRef = useRef(isActive);
  const prevIsActiveRef = useRef(isActive);
  const lastKnownLogOffsetRef = useRef<number | undefined>(undefined);
  const hiddenBufferRef = useRef<HiddenStreamBuffer>(
    createHiddenStreamBuffer(),
  );
  const catchingUpRef = useRef(false);
  const catchupQueueRef = useRef<BufferedStreamEvent[]>([]);
  const inFlightControlEventsRef = useRef<BufferedStreamEvent[]>([]);
  const catchupTokenRef = useRef(0);

  const syncIsSyncing = useCallback(
    () => setIsSyncing(replayingRef.current || catchingUpRef.current),
    [],
  );
  const hasPendingHiddenSync = useCallback(() => {
    const b = hiddenBufferRef.current;
    return b.events.length > 0 || b.overflowed;
  }, []);

  useEffect(() => {
    windowFocusedRef.current = windowFocused;
    if (windowFocused) {
      flushPendingRef.current?.();
    }
  }, [windowFocused]);

  const advanceLogOffset = useCallback((offset: number | null | undefined) => {
    lastKnownLogOffsetRef.current = advanceMaxLogOffset(
      lastKnownLogOffsetRef.current,
      offset,
    );
  }, []);

  const advanceOffsetsFromEvents = useCallback(
    (
      events: ReadonlyArray<{ event: AgentStreamEvent; logOffset?: number }>,
    ) => {
      for (const item of events) {
        advanceLogOffset(
          item.logOffset ??
            (item.event.type === "timeline" ? item.event.logOffset : undefined),
        );
      }
    },
    [advanceLogOffset],
  );

  const dispatch = useCallback<Dispatch<MessageStreamAction>>(
    (action) => {
      if (action.type === "EVENT_BATCH") {
        advanceOffsetsFromEvents(action.events);
      } else if (action.type === "HYDRATE") {
        advanceLogOffset(action.windowEndOffset);
        for (const rawItem of action.items) {
          if (!("type" in rawItem)) {
            advanceLogOffset(rawItem.logOffset);
          }
        }
      }
      rawDispatch(action);
    },
    [advanceLogOffset, advanceOffsetsFromEvents],
  );

  useEffect(() => {
    return () => {
      catchupTokenRef.current += 1;
    };
  }, []);

  // O(1) 读取 state.latestLogOffset，避免每帧对 entries 做 O(N) 扫描。
  useEffect(() => {
    stateRef.current = state;
    advanceLogOffset(state.latestLogOffset);
  }, [advanceLogOffset, state]);

  // 监听 state 变化并按复合键写回缓存。
  useEffect(() => {
    const bound = boundTargetRef.current;
    if (
      bound.sessionId !== sessionId ||
      bound.projectId !== projectId ||
      bound.readOnly !== readOnly ||
      bound.viewScope !== viewScope ||
      bound.subagentId !== normalizedSubagentId ||
      !state.isInitialized
    ) {
      return;
    }
    updateCachedSessionState(
      projectId,
      sessionId,
      state,
      readOnly,
      viewScope,
      normalizedSubagentId,
    );
  }, [normalizedSubagentId, projectId, readOnly, sessionId, state, viewScope]);

  const formatStreamError = useCallback(
    (error: unknown) => getCommandErrorMessage(error, t),
    [t],
  );
  const getFallbackOffset = useCallback(
    () => lastKnownLogOffsetRef.current,
    [],
  );
  const setReplaying = useCallback(
    (value: boolean) => {
      replayingRef.current = value;
      syncIsSyncing();
    },
    [syncIsSyncing],
  );

  useEffect(() => {
    catchupTokenRef.current += 1;
    replayingRef.current = false;
    catchingUpRef.current = false;
    catchupQueueRef.current = [];
    inFlightControlEventsRef.current = [];
    const hiddenBuffer = hiddenBufferRef.current;
    resetHiddenStreamBuffer(hiddenBuffer);
    lastKnownLogOffsetRef.current = undefined;

    const cleanup = startWindowStreamSession({
      target: {
        projectId,
        sessionId,
        readOnly,
        viewScope,
        subagentId: normalizedSubagentId,
      },
      previous: boundTargetRef.current,
      previousState: stateRef.current,
      dispatch,
      advanceLogOffset,
      getFallbackOffset,
      isWindowFocused: () => windowFocusedRef.current,
      isActive: () => isActiveRef.current,
      isCatchingUp: () => catchingUpRef.current,
      pushCatchupEvent: (item) => catchupQueueRef.current.push(item),
      hiddenBuffer,
      setFlushNow: (fn) => {
        flushPendingRef.current = fn;
      },
      setReplaying,
      onSyncNeeded: syncIsSyncing,
      onSessionBound: (target) => {
        boundTargetRef.current = target;
      },
      formatError: formatStreamError,
    });

    return () => {
      replayingRef.current = false;
      catchupTokenRef.current += 1;
      catchingUpRef.current = false;
      catchupQueueRef.current = [];
      inFlightControlEventsRef.current = [];
      resetHiddenStreamBuffer(hiddenBuffer);
      cleanup();
    };
  }, [
    advanceLogOffset,
    dispatch,
    formatStreamError,
    getFallbackOffset,
    normalizedSubagentId,
    projectId,
    readOnly,
    sessionId,
    setReplaying,
    syncIsSyncing,
    viewScope,
  ]);

  useDeltaResync({
    projectId,
    sessionId,
    readOnly,
    isActive,
    needsDeltaResync: state.needsDeltaResync === true,
    dispatch,
    advanceLogOffset,
    getFallbackOffset,
    setReplaying,
    formatError: formatStreamError,
  });

  const loadEarlier = useLoadEarlierTimeline({
    projectId,
    sessionId,
    viewScope,
    subagentId: normalizedSubagentId,
    readOnly,
    stateRef,
    dispatch,
    advanceLogOffset,
    getFallbackOffset,
  });

  const { loadLater, jumpToLatest } = useLoadLaterTimeline({
    projectId,
    sessionId,
    viewScope,
    subagentId: normalizedSubagentId,
    readOnly,
    stateRef,
    dispatch,
    advanceLogOffset,
    getFallbackOffset,
  });

  useEffect(() => {
    const wasActive = prevIsActiveRef.current;
    prevIsActiveRef.current = isActive;
    isActiveRef.current = isActive;

    if (!isActive) {
      if (catchingUpRef.current) {
        catchupTokenRef.current += 1;
        catchingUpRef.current = false;
        const retainedControls = inFlightControlEventsRef.current;
        const queued = catchupQueueRef.current;
        inFlightControlEventsRef.current = [];
        catchupQueueRef.current = [];
        hiddenBufferRef.current.overflowed = true;
        for (const item of [...retainedControls, ...queued]) {
          pushHiddenStreamEvent(hiddenBufferRef.current, item);
        }
        syncIsSyncing();
      }
      return;
    }

    if (wasActive) {
      return;
    }

    const drained = drainHiddenStreamBuffer(hiddenBufferRef.current);
    if (!drained.overflowed) {
      if (drained.events.length > 0) {
        dispatch({ type: "EVENT_BATCH", events: drained.events });
        setSyncVersion((v) => v + 1);
      }
      return;
    }

    const token = catchupTokenRef.current + 1;
    catchupTokenRef.current = token;
    catchingUpRef.current = true;
    inFlightControlEventsRef.current = drained.controlEvents;
    syncIsSyncing();
    const isStale = () => catchupTokenRef.current !== token;

    void runOverflowCatchup({
      projectId,
      sessionId,
      viewScope,
      subagentId: normalizedSubagentId,
      readOnly,
      sinceLogOffset: lastKnownLogOffsetRef.current,
      isStale,
      dispatch,
      advanceLogOffset,
      getFallbackOffset,
      consumeTrailingEvents: () => {
        const retainedControls = inFlightControlEventsRef.current;
        const queued = catchupQueueRef.current;
        inFlightControlEventsRef.current = [];
        catchupQueueRef.current = [];
        return [...retainedControls, ...queued];
      },
      clearPendingOnError: () => {
        inFlightControlEventsRef.current = [];
        catchupQueueRef.current = [];
      },
      formatError: formatStreamError,
      onDone: () => {
        if (catchupTokenRef.current === token) {
          catchingUpRef.current = false;
          syncIsSyncing();
        }
      },
    });
  }, [
    advanceLogOffset,
    dispatch,
    formatStreamError,
    getFallbackOffset,
    isActive,
    normalizedSubagentId,
    projectId,
    readOnly,
    sessionId,
    syncIsSyncing,
    viewScope,
  ]);

  return useMemo(
    () => ({
      state,
      dispatch,
      isSyncing,
      hasPendingHiddenSync,
      syncVersion,
      loadEarlier,
      loadLater,
      jumpToLatest,
    }),
    [
      state,
      dispatch,
      isSyncing,
      hasPendingHiddenSync,
      syncVersion,
      loadEarlier,
      loadLater,
      jumpToLatest,
    ],
  );
}
