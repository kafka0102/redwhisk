// 结构化消息流的 React hook。
//
// 进入会话时先 `readAgentTimeline` 拿历史 timeline 种子 reducer，再订阅
// `agent-session-stream-event` 事件流。切换 session 时从缓存恢复。
//
// 沿用项目既有范式：`isDisposed` + `unlisten` 双标志，await 期间若已卸载则
// 主动调用 unlisten 防泄漏（参考 `terminal-surface.tsx`、`agent-profile-form.tsx`）。
//
// 性能优化：使用 LRU 缓存最近访问的几个 session 的状态。
// 进程内第一次进入才读打开回放；同一次运行里切回直接恢复缓存，不再重读。

import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import type { Dispatch } from "react";

import type { AgentStreamEvent } from "../agent-stream-types";
import { readAgentTimeline } from "../agent-session-commands";
import { subscribeAgentSessionStream } from "./agent-stream-events";
import {
  createHiddenStreamBuffer,
  drainHiddenStreamBuffer,
  pushHiddenStreamEvent,
  resetHiddenStreamBuffer,
  type BufferedStreamEvent,
  type HiddenStreamBuffer,
} from "./hidden-stream-buffer";
import {
  replayAgentTimelineIncremental,
  runOverflowCatchup,
} from "./replay-agent-timeline";
import { createStreamEventFlusher } from "./stream-event-flusher";
import {
  clearSubscriptionStale,
  coveredLogOffset,
  deleteCachedSessionState,
  getCachedSessionState,
  markSubscriptionStale,
  rememberLogOffset,
  updateCachedSessionState,
} from "./message-stream-cache";
import {
  createInitialState,
  messageStreamReducer,
} from "./message-stream-reducer";
import type {
  MessageStreamAction,
  MessageStreamState,
} from "./message-stream-types";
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
}

/**
 * 订阅并聚合单个 Agent session 的结构化消息流。
 *
 * 返回当前 `MessageStreamState` 与 `dispatch`；首次加载历史前 `isInitialized`
 * 为 false。`dispatch` 供父组件做乐观更新（如发送消息后立即插入用户消息）。
 *
 * 进程内第一次进入读打开回放。同一次运行里切回沿用缓存，不用新的末尾窗口替换。
 */
export function useAgentMessageStream({
  projectId,
  sessionId,
  readOnly = false,
  isActive = true,
}: UseAgentMessageStreamOptions): {
  state: MessageStreamState;
  dispatch: Dispatch<MessageStreamAction>;
  isSyncing: boolean;
  hasPendingHiddenSync: () => boolean;
  syncVersion: number;
} {
  const { t } = useI18n();
  const windowFocused = useAppWindowFocus();
  const windowFocusedRef = useRef(windowFocused);
  const flushPendingRef = useRef<(() => void) | null>(null);
  const replayingRef = useRef(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncVersion, setSyncVersion] = useState(0);
  // 初始状态保持轻量。缓存恢复在 effect 中延迟到下一帧，保证 session tab
  // 的选中态可以先完成提交。
  const [state, rawDispatch] = useReducer(
    messageStreamReducer,
    undefined,
    createInitialState,
  );
  const stateSessionIdRef = useRef(sessionId);
  const stateProjectIdRef = useRef(projectId);
  const stateReadOnlyRef = useRef(readOnly);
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
    if (offset == null) {
      return;
    }
    lastKnownLogOffsetRef.current =
      lastKnownLogOffsetRef.current == null
        ? offset
        : Math.max(lastKnownLogOffsetRef.current, offset);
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

  useEffect(() => {
    stateRef.current = state;
    if (
      stateSessionIdRef.current === sessionId &&
      stateProjectIdRef.current === projectId
    ) {
      advanceLogOffset(coveredLogOffset(state));
    }
  }, [advanceLogOffset, projectId, sessionId, state]);

  // 监听 state 变化，更新缓存；用 stateReadOnlyRef 防范 readOnly: false -> true
  // 瞬间在第二个 effect 重置前把旧 state 标成 readOnly: true 写回缓存。
  useEffect(() => {
    if (
      stateSessionIdRef.current !== sessionId ||
      stateProjectIdRef.current !== projectId ||
      stateReadOnlyRef.current !== readOnly
    ) {
      return;
    }
    if (!state.isInitialized) {
      return;
    }
    updateCachedSessionState(projectId, sessionId, state, readOnly);
  }, [projectId, readOnly, sessionId, state]);

  useEffect(() => {
    let isDisposed = false;
    const previousSessionId = stateSessionIdRef.current;
    const previousProjectId = stateProjectIdRef.current;
    const previousReadOnly = stateReadOnlyRef.current;
    if (
      (previousSessionId !== sessionId || previousProjectId !== projectId) &&
      stateRef.current.isInitialized
    ) {
      updateCachedSessionState(
        previousProjectId,
        previousSessionId,
        stateRef.current,
        previousReadOnly,
      );
    }

    catchupTokenRef.current += 1;
    replayingRef.current = false;
    catchingUpRef.current = false;
    catchupQueueRef.current = [];
    inFlightControlEventsRef.current = [];
    const hiddenBuffer = hiddenBufferRef.current;
    resetHiddenStreamBuffer(hiddenBuffer);
    lastKnownLogOffsetRef.current = undefined;

    const rawCachedState = getCachedSessionState(projectId, sessionId);
    const transitionedToReadOnly =
      readOnly &&
      rawCachedState !== undefined &&
      rawCachedState.readOnly !== true;
    if (transitionedToReadOnly) {
      deleteCachedSessionState(projectId, sessionId);
    }
    const cachedState = transitionedToReadOnly ? undefined : rawCachedState;
    const hasCachedInitialized = cachedState?.state.isInitialized ?? false;
    // 进程内第一次进入（或从运行态切入只读归档）才清空并全量读。
    if (!hasCachedInitialized) {
      dispatch({ type: "RESET" });
    } else {
      advanceLogOffset(cachedState!.logOffset);
      advanceLogOffset(coveredLogOffset(cachedState!.state));
      dispatch({ type: "RESTORE", state: cachedState!.state });
    }

    let unlisten: (() => void) | null = null;
    const flusher = createStreamEventFlusher({
      isWindowFocused: () => windowFocusedRef.current,
      isDisposed: () => isDisposed,
      onFlush: (events) => {
        if (!isActiveRef.current) {
          for (const item of events) {
            pushHiddenStreamEvent(hiddenBufferRef.current, item);
          }
          return;
        }
        dispatch({ type: "EVENT_BATCH", events });
      },
    });

    flushPendingRef.current = flusher.flushNow;
    stateSessionIdRef.current = sessionId;
    stateProjectIdRef.current = projectId;
    stateReadOnlyRef.current = readOnly;

    // 所有事件走同一有序队列再按帧 flush。
    // 隐藏态（!isActive）入有界 ref 缓冲；异步追平中入 catchupQueueRef。
    const dispatchStreamEvent = (
      event: AgentStreamEvent,
      logOffset?: number,
    ) => {
      if (!isActiveRef.current) {
        pushHiddenStreamEvent(hiddenBufferRef.current, { event, logOffset });
        return;
      }
      if (catchingUpRef.current) {
        catchupQueueRef.current.push({ event, logOffset });
        return;
      }
      flusher.push({ event, logOffset });
      flusher.schedule();
    };

    const subscribe = async () => {
      try {
        unlisten = await subscribeAgentSessionStream(
          (envelope) => {
            if (
              envelope.projectId !== projectId ||
              envelope.sessionId !== sessionId
            ) {
              return;
            }
            dispatchStreamEvent(envelope.event, envelope.logOffset);
          },
          { sessionId },
        );
        if (isDisposed) {
          unlisten?.();
          unlisten = null;
        } else {
          clearSubscriptionStale(projectId, sessionId);
        }
      } catch {
        markSubscriptionStale(projectId, sessionId);
      }
    };

    async function initialize() {
      syncIsSyncing();
      // 同一次运行里再次进入：沿用内存中的消息流；只读归档不再补读也不订阅实时流。
      if (hasCachedInitialized && cachedState) {
        cachedState.lastAccessTime = Date.now();
        cachedState.readOnly = readOnly;
        if (readOnly) {
          return;
        }
        const sinceLogOffset = cachedState.logOffset;
        if (sinceLogOffset != null) {
          replayingRef.current = true;
          syncIsSyncing();
          try {
            await replayAgentTimelineIncremental({
              projectId,
              sessionId,
              sinceLogOffset,
              isStale: () => isDisposed,
              dispatch,
              advanceLogOffset,
              getFallbackOffset: () => lastKnownLogOffsetRef.current,
            });
          } catch {
            markSubscriptionStale(projectId, sessionId);
          } finally {
            if (!isDisposed) {
              replayingRef.current = false;
              syncIsSyncing();
            }
          }
        }
        if (isDisposed) {
          return;
        }
        await subscribe();
        return;
      }

      // 没有缓存的情况下，正常初始化
      try {
        const { items, effort, model, windowEndOffset, pendingPermissions } =
          await readAgentTimeline({
            projectId,
            sessionId,
          });
        if (isDisposed) {
          return;
        }
        advanceLogOffset(windowEndOffset);
        dispatch({
          type: "HYDRATE",
          items,
          effort,
          model,
          pendingPermissions: pendingPermissions ?? [],
        });
        rememberLogOffset(projectId, sessionId, windowEndOffset ?? undefined);
      } catch (error) {
        if (isDisposed) {
          return;
        }
        dispatch({
          type: "HYDRATE_FAILED",
          error: getCommandErrorMessage(error, t),
        });
      }

      if (readOnly || isDisposed) {
        return;
      }
      await subscribe();
    }

    void initialize();

    return () => {
      isDisposed = true;
      replayingRef.current = false;
      flushPendingRef.current = null;
      catchupTokenRef.current += 1;
      catchingUpRef.current = false;
      catchupQueueRef.current = [];
      inFlightControlEventsRef.current = [];
      resetHiddenStreamBuffer(hiddenBuffer);
      flusher.cancel();
      flusher.clear();
      unlisten?.();
    };
  }, [
    advanceLogOffset,
    dispatch,
    projectId,
    readOnly,
    sessionId,
    syncIsSyncing,
    t,
  ]);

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
      sinceLogOffset: lastKnownLogOffsetRef.current,
      isStale,
      dispatch,
      advanceLogOffset,
      getFallbackOffset: () => lastKnownLogOffsetRef.current,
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
      formatError: (error) => getCommandErrorMessage(error, t),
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
    isActive,
    projectId,
    sessionId,
    syncIsSyncing,
    t,
  ]);

  return useMemo(
    () => ({ state, dispatch, isSyncing, hasPendingHiddenSync, syncVersion }),
    [state, dispatch, isSyncing, hasPendingHiddenSync, syncVersion],
  );
}
