// 消息流窗口同步、作用域参数与生命周期初始化辅助。

import type { Dispatch } from "react";

import type {
  AgentStreamEvent,
  ReadAgentTimelineResult,
  TimelineViewScope,
} from "../agent-stream-types";
import { subscribeAgentSessionStream } from "./agent-stream-events";
import {
  pushHiddenStreamEvent,
  type HiddenStreamBuffer,
} from "./hidden-stream-buffer";
import {
  clearSubscriptionStale,
  deleteCachedSessionState,
  getCachedSessionState,
  markSubscriptionStale,
  updateCachedSessionState,
} from "./message-stream-cache";
import { catchupOrReplaySession } from "./replay-agent-timeline";
import { createStreamEventFlusher } from "./stream-event-flusher";
import type {
  MessageStreamAction,
  MessageStreamState,
} from "./message-stream-types";

export interface TimelineScopeParams {
  viewScope?: TimelineViewScope;
  subagentId?: string;
}

/**
 * 构造传递给 `readAgentTimeline` 的作用域参数。
 * `viewScope` 为 `"all"` 或未指定时省略，以兼容既有入参契约。
 */
export function buildTimelineScopeParams(
  viewScope?: TimelineViewScope,
  subagentId?: string | null,
): TimelineScopeParams {
  if (viewScope === "main") {
    return { viewScope: "main" };
  }
  if (viewScope === "subagent") {
    const trimmed = subagentId?.trim();
    return trimmed
      ? { viewScope: "subagent", subagentId: trimmed }
      : { viewScope: "subagent" };
  }
  return {};
}

export function createTimelineHydrateAction(
  result: ReadAgentTimelineResult,
  options?: {
    viewScope?: TimelineViewScope;
    subagentId?: string | null;
    readOnly?: boolean;
  },
): Extract<MessageStreamAction, { type: "HYDRATE" }> {
  return {
    type: "HYDRATE",
    items: result.items,
    effort: result.effort,
    model: result.model,
    pendingPermissions: result.pendingPermissions ?? [],
    hasEarlier: result.hasEarlier,
    windowStartOffset: result.windowStartOffset,
    hasLater: result.hasLater,
    windowEndOffset: result.windowEndOffset,
    logSizeBytes: result.logSizeBytes,
    reasoningOmitted: result.reasoningOmitted,
    subagentSummaries: result.subagentSummaries,
    viewScope: options?.viewScope,
    subagentId: options?.subagentId,
    readOnly: options?.readOnly,
  };
}

export function advanceMaxLogOffset(
  current: number | undefined,
  offset: number | null | undefined,
): number | undefined {
  if (offset == null) {
    return current;
  }
  return current == null ? offset : Math.max(current, offset);
}

export interface StreamWindowSessionSnapshot {
  projectId: number;
  sessionId: number;
  readOnly: boolean;
  viewScope: TimelineViewScope;
  subagentId: string | null;
}

export interface StartWindowStreamSessionOptions {
  target: StreamWindowSessionSnapshot;
  previous: StreamWindowSessionSnapshot;
  previousState: MessageStreamState;
  dispatch: Dispatch<MessageStreamAction>;
  advanceLogOffset: (offset: number | null | undefined) => void;
  getFallbackOffset: () => number | undefined;
  isWindowFocused: () => boolean;
  isActive: () => boolean;
  isCatchingUp: () => boolean;
  pushCatchupEvent: (item: {
    event: AgentStreamEvent;
    logOffset?: number;
  }) => void;
  hiddenBuffer: HiddenStreamBuffer;
  setFlushNow: (fn: (() => void) | null) => void;
  setReplaying: (value: boolean) => void;
  onSyncNeeded: () => void;
  onSessionBound: (target: StreamWindowSessionSnapshot) => void;
  formatError: (error: unknown) => string;
}

/**
 * 绑定单个 `(projectId, sessionId, viewScope, subagentId)` 的消息流会话：
 * 保存旧会话缓存、按新 key 恢复/重置、创建帧聚合器、执行回放或增量补读并订阅实时事件。
 */
export function startWindowStreamSession(
  opts: StartWindowStreamSessionOptions,
): () => void {
  const { target, previous } = opts;
  const { projectId, sessionId, readOnly, viewScope, subagentId } = target;
  let isDisposed = false;

  const targetChanged =
    previous.sessionId !== sessionId ||
    previous.projectId !== projectId ||
    previous.viewScope !== viewScope ||
    previous.subagentId !== subagentId;
  if (targetChanged && opts.previousState.isInitialized) {
    updateCachedSessionState(
      previous.projectId,
      previous.sessionId,
      opts.previousState,
      previous.readOnly,
      previous.viewScope,
      previous.subagentId,
    );
  }

  const rawCachedState = getCachedSessionState(
    projectId,
    sessionId,
    viewScope,
    subagentId,
  );
  const transitionedToReadOnly =
    readOnly &&
    rawCachedState !== undefined &&
    rawCachedState.readOnly !== true;
  if (transitionedToReadOnly) {
    deleteCachedSessionState(projectId, sessionId, viewScope, subagentId);
  }
  const cachedState = transitionedToReadOnly ? undefined : rawCachedState;
  const activeCachedState =
    cachedState && cachedState.state.isInitialized ? cachedState : undefined;

  if (!activeCachedState) {
    opts.dispatch({ type: "RESET" });
  } else {
    opts.advanceLogOffset(activeCachedState.logOffset);
    opts.advanceLogOffset(activeCachedState.state.latestLogOffset);
    opts.dispatch({ type: "RESTORE", state: activeCachedState.state });
  }

  let unlisten: (() => void) | null = null;
  const flusher = createStreamEventFlusher({
    isWindowFocused: opts.isWindowFocused,
    isDisposed: () => isDisposed,
    onFlush: (events) => {
      if (!opts.isActive()) {
        for (const item of events) {
          pushHiddenStreamEvent(opts.hiddenBuffer, item);
        }
        return;
      }
      opts.dispatch({ type: "EVENT_BATCH", events });
    },
  });

  opts.setFlushNow(flusher.flushNow);
  opts.onSessionBound(target);

  const dispatchStreamEvent = (event: AgentStreamEvent, logOffset?: number) => {
    if (!opts.isActive()) {
      pushHiddenStreamEvent(opts.hiddenBuffer, { event, logOffset });
      return;
    }
    if (opts.isCatchingUp()) {
      opts.pushCatchupEvent({ event, logOffset });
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
        clearSubscriptionStale(projectId, sessionId, viewScope, subagentId);
      }
    } catch {
      markSubscriptionStale(projectId, sessionId, viewScope, subagentId);
    }
  };

  async function initialize() {
    opts.onSyncNeeded();
    const shouldSubscribe = await catchupOrReplaySession({
      projectId,
      sessionId,
      viewScope,
      subagentId,
      cachedState: activeCachedState,
      readOnly,
      isStale: () => isDisposed,
      dispatch: opts.dispatch,
      advanceLogOffset: opts.advanceLogOffset,
      getFallbackOffset: opts.getFallbackOffset,
      setReplaying: opts.setReplaying,
      formatError: opts.formatError,
    });
    if (!shouldSubscribe) {
      return;
    }
    await subscribe();
  }

  void initialize();

  return () => {
    isDisposed = true;
    opts.setFlushNow(null);
    flusher.cancel();
    flusher.clear();
    unlisten?.();
  };
}
