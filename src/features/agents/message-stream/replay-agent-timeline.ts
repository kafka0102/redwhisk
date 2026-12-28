// 增量/全量补读 Agent 时间轴与隐藏态 overflow 追平 helper。
//
// 供缓存重入恢复与隐藏态 overflow 切回追平复用，统一处理 `sinceLogOffset`
// 增量补读、`resetRequired` 全量重水合与 `SYNC_PENDING_PERMISSIONS`。

import type { Dispatch } from "react";

import { readAgentTimeline } from "../agent-session-commands";
import type { TimelineViewScope } from "../agent-stream-types";
import type { BufferedStreamEvent } from "./hidden-stream-buffer";
import {
  markSubscriptionStale,
  rememberLogOffset,
} from "./message-stream-cache";
import type { MessageStreamAction } from "./message-stream-types";
import {
  buildTimelineScopeParams,
  createTimelineHydrateAction,
} from "./stream-window-sync";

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
  viewScope,
  subagentId,
  readOnly,
  sinceLogOffset,
  isStale,
  dispatch,
  advanceLogOffset,
  getFallbackOffset,
}: {
  projectId: number;
  sessionId: number;
  viewScope?: TimelineViewScope;
  subagentId?: string | null;
  readOnly?: boolean;
  sinceLogOffset: number | undefined;
  isStale: () => boolean;
  dispatch: Dispatch<MessageStreamAction>;
  advanceLogOffset: (offset: number | null | undefined) => void;
  getFallbackOffset: () => number | undefined;
}): Promise<void> {
  const scopeParams = buildTimelineScopeParams(viewScope, subagentId);
  if (sinceLogOffset != null) {
    const replay = await readAgentTimeline({
      projectId,
      sessionId,
      sinceLogOffset,
      ...scopeParams,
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
          viewScope,
          subagentId,
        );
      } else if (replay.windowEndOffset != null) {
        advanceLogOffset(replay.windowEndOffset);
        rememberLogOffset(
          projectId,
          sessionId,
          replay.windowEndOffset,
          viewScope,
          subagentId,
        );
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

  const full = await readAgentTimeline({
    projectId,
    sessionId,
    ...scopeParams,
  });
  if (isStale()) {
    return;
  }
  for (const entry of full.items) {
    advanceLogOffset(entry.logOffset);
  }
  advanceLogOffset(full.windowEndOffset);
  dispatch(
    createTimelineHydrateAction(full, { viewScope, subagentId, readOnly }),
  );
  rememberLogOffset(
    projectId,
    sessionId,
    full.windowEndOffset ?? getFallbackOffset(),
    viewScope,
    subagentId,
  );
}

async function hydrateInitialAgentTimeline({
  projectId,
  sessionId,
  viewScope,
  subagentId,
  readOnly,
  isStale,
  dispatch,
  advanceLogOffset,
  formatError,
}: {
  projectId: number;
  sessionId: number;
  viewScope?: TimelineViewScope;
  subagentId?: string | null;
  readOnly?: boolean;
  isStale: () => boolean;
  dispatch: Dispatch<MessageStreamAction>;
  advanceLogOffset: (offset: number | null | undefined) => void;
  formatError: (error: unknown) => string;
}): Promise<void> {
  try {
    const result = await readAgentTimeline({
      projectId,
      sessionId,
      ...buildTimelineScopeParams(viewScope, subagentId),
    });
    if (isStale()) {
      return;
    }
    advanceLogOffset(result.windowEndOffset);
    dispatch(
      createTimelineHydrateAction(result, { viewScope, subagentId, readOnly }),
    );
    rememberLogOffset(
      projectId,
      sessionId,
      result.windowEndOffset ?? undefined,
      viewScope,
      subagentId,
    );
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
  viewScope,
  subagentId,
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
  viewScope?: TimelineViewScope;
  subagentId?: string | null;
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
          viewScope,
          subagentId,
          readOnly,
          sinceLogOffset,
          isStale,
          dispatch,
          advanceLogOffset,
          getFallbackOffset,
        });
      } catch {
        markSubscriptionStale(projectId, sessionId, viewScope, subagentId);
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
    viewScope,
    subagentId,
    readOnly,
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
  viewScope,
  subagentId,
  readOnly,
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
  viewScope?: TimelineViewScope;
  subagentId?: string | null;
  readOnly?: boolean;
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
      viewScope,
      subagentId,
      readOnly,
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
    markSubscriptionStale(projectId, sessionId, viewScope, subagentId);
    dispatch({
      type: "HYDRATE_FAILED",
      error: formatError(error),
    });
  } finally {
    onDone();
  }
}
