// 增量/全量补读 Agent 时间轴与隐藏态 overflow 追平 helper。
//
// 供缓存重入恢复与隐藏态 overflow 切回追平复用，统一处理 `sinceLogOffset`
// 增量补读、`resetRequired` 全量重水合与 `SYNC_PENDING_PERMISSIONS`。

import type { Dispatch } from "react";

import { readAgentTimeline } from "../agent-session-commands";
import type { BufferedStreamEvent } from "./hidden-stream-buffer";
import {
  markSubscriptionStale,
  rememberLogOffset,
} from "./message-stream-cache";
import type { MessageStreamAction } from "./message-stream-types";

function toReplayedEvents(
  items: Awaited<ReturnType<typeof readAgentTimeline>>["items"],
) {
  return items.map((entry) => ({
    event: {
      type: "timeline" as const,
      item: entry.item,
      turnId: entry.turnId ?? undefined,
      seq: 0,
      timestamp: 0,
    },
    logOffset: entry.logOffset ?? undefined,
    replayed: true,
  }));
}

async function replayAgentTimelineIncremental({
  projectId,
  sessionId,
  sinceLogOffset,
  isStale,
  dispatch,
  advanceLogOffset,
  getFallbackOffset,
}: {
  projectId: number;
  sessionId: number;
  sinceLogOffset: number | undefined;
  isStale: () => boolean;
  dispatch: Dispatch<MessageStreamAction>;
  advanceLogOffset: (offset: number | null | undefined) => void;
  getFallbackOffset: () => number | undefined;
}): Promise<void> {
  if (sinceLogOffset != null) {
    const replay = await readAgentTimeline({
      projectId,
      sessionId,
      sinceLogOffset,
    });
    if (isStale()) {
      return;
    }
    if (!replay.resetRequired) {
      if (replay.items.length > 0) {
        for (const entry of replay.items) {
          advanceLogOffset(entry.logOffset);
        }
        dispatch({
          type: "EVENT_BATCH",
          events: toReplayedEvents(replay.items),
        });
        advanceLogOffset(replay.windowEndOffset);
        rememberLogOffset(
          projectId,
          sessionId,
          replay.windowEndOffset ?? getFallbackOffset(),
        );
      } else if (replay.windowEndOffset != null) {
        advanceLogOffset(replay.windowEndOffset);
        rememberLogOffset(projectId, sessionId, replay.windowEndOffset);
      }
      // 审批事件不是时间轴条目：离开期间挂起的审批即使没有新正文也要补回来，
      // 否则用户回来只看到空白的待审批状态，agent 会一直卡在等写回。
      if (replay.pendingPermissions) {
        dispatch({
          type: "SYNC_PENDING_PERMISSIONS",
          requests: replay.pendingPermissions,
        });
      }
      return;
    }
  }

  const full = await readAgentTimeline({ projectId, sessionId });
  if (isStale()) {
    return;
  }
  for (const entry of full.items) {
    advanceLogOffset(entry.logOffset);
  }
  advanceLogOffset(full.windowEndOffset);
  dispatch({
    type: "HYDRATE",
    items: full.items,
    effort: full.effort,
    model: full.model,
    pendingPermissions: full.pendingPermissions ?? [],
    hasEarlier: full.hasEarlier,
    windowStartOffset: full.windowStartOffset,
  });
  rememberLogOffset(
    projectId,
    sessionId,
    full.windowEndOffset ?? getFallbackOffset(),
  );
}

async function hydrateInitialAgentTimeline({
  projectId,
  sessionId,
  isStale,
  dispatch,
  advanceLogOffset,
  formatError,
}: {
  projectId: number;
  sessionId: number;
  isStale: () => boolean;
  dispatch: Dispatch<MessageStreamAction>;
  advanceLogOffset: (offset: number | null | undefined) => void;
  formatError: (error: unknown) => string;
}): Promise<void> {
  try {
    const {
      items,
      effort,
      model,
      windowEndOffset,
      windowStartOffset,
      hasEarlier,
      pendingPermissions,
    } = await readAgentTimeline({ projectId, sessionId });
    if (isStale()) {
      return;
    }
    advanceLogOffset(windowEndOffset);
    dispatch({
      type: "HYDRATE",
      items,
      effort,
      model,
      pendingPermissions: pendingPermissions ?? [],
      hasEarlier,
      windowStartOffset,
    });
    rememberLogOffset(projectId, sessionId, windowEndOffset ?? undefined);
  } catch (error) {
    if (isStale()) {
      return;
    }
    dispatch({
      type: "HYDRATE_FAILED",
      error: formatError(error),
    });
  }
}

export async function catchupOrReplaySession({
  projectId,
  sessionId,
  cachedState,
  readOnly,
  isStale,
  dispatch,
  advanceLogOffset,
  getFallbackOffset,
  setReplaying,
  formatError,
}: {
  projectId: number;
  sessionId: number;
  cachedState:
    | {
        lastAccessTime: number;
        readOnly?: boolean;
        logOffset?: number;
      }
    | undefined;
  readOnly: boolean;
  isStale: () => boolean;
  dispatch: Dispatch<MessageStreamAction>;
  advanceLogOffset: (offset: number | null | undefined) => void;
  getFallbackOffset: () => number | undefined;
  setReplaying: (value: boolean) => void;
  formatError: (error: unknown) => string;
}): Promise<boolean> {
  if (cachedState) {
    cachedState.lastAccessTime = Date.now();
    cachedState.readOnly = readOnly;
    if (readOnly) {
      return false;
    }
    const sinceLogOffset = cachedState.logOffset;
    if (sinceLogOffset != null) {
      setReplaying(true);
      try {
        await replayAgentTimelineIncremental({
          projectId,
          sessionId,
          sinceLogOffset,
          isStale,
          dispatch,
          advanceLogOffset,
          getFallbackOffset,
        });
      } catch {
        markSubscriptionStale(projectId, sessionId);
      } finally {
        if (!isStale()) {
          setReplaying(false);
        }
      }
    }
    return !isStale();
  }

  await hydrateInitialAgentTimeline({
    projectId,
    sessionId,
    isStale,
    dispatch,
    advanceLogOffset,
    formatError,
  });
  return !readOnly && !isStale();
}

export async function runOverflowCatchup({
  projectId,
  sessionId,
  sinceLogOffset,
  isStale,
  dispatch,
  advanceLogOffset,
  getFallbackOffset,
  consumeTrailingEvents,
  clearPendingOnError,
  formatError,
  onDone,
}: {
  projectId: number;
  sessionId: number;
  sinceLogOffset: number | undefined;
  isStale: () => boolean;
  dispatch: Dispatch<MessageStreamAction>;
  advanceLogOffset: (offset: number | null | undefined) => void;
  getFallbackOffset: () => number | undefined;
  consumeTrailingEvents: () => BufferedStreamEvent[];
  clearPendingOnError: () => void;
  formatError: (error: unknown) => string;
  onDone: () => void;
}): Promise<void> {
  try {
    await replayAgentTimelineIncremental({
      projectId,
      sessionId,
      sinceLogOffset,
      isStale,
      dispatch,
      advanceLogOffset,
      getFallbackOffset,
    });
    if (isStale()) {
      return;
    }
    const trailingEvents = consumeTrailingEvents();
    if (trailingEvents.length > 0) {
      dispatch({ type: "EVENT_BATCH", events: trailingEvents });
    }
  } catch (error) {
    if (isStale()) {
      return;
    }
    clearPendingOnError();
    markSubscriptionStale(projectId, sessionId);
    dispatch({
      type: "HYDRATE_FAILED",
      error: formatError(error),
    });
  } finally {
    onDone();
  }
}
