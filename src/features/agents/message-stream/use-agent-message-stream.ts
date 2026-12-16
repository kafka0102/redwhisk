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

import { useEffect, useMemo, useReducer, useRef } from "react";
import type { Dispatch } from "react";

import type { AgentStreamEvent } from "../agent-stream-types";
import { readAgentTimeline } from "../agent-session-commands";
import { subscribeAgentSessionStream } from "./agent-stream-events";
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

export {
  clearAgentMessageStreamCacheForTest,
  isAgentMessageStreamSubscriptionStaleForTest,
} from "./message-stream-cache";

interface UseAgentMessageStreamArgs {
  projectId: number;
  sessionId: number;
  readOnly?: boolean;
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
}: UseAgentMessageStreamArgs): {
  state: MessageStreamState;
  dispatch: Dispatch<MessageStreamAction>;
} {
  const { t } = useI18n();
  // 初始状态保持轻量。缓存恢复在 effect 中延迟到下一帧，保证 session tab
  // 的选中态可以先完成提交。
  const [state, dispatch] = useReducer(
    messageStreamReducer,
    undefined,
    createInitialState,
  );
  const stateSessionIdRef = useRef(sessionId);
  const stateProjectIdRef = useRef(projectId);
  const stateReadOnlyRef = useRef(readOnly);
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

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
      dispatch({ type: "RESTORE", state: cachedState!.state });
    }

    let unlisten: (() => void) | null = null;
    let pendingEvents: Array<{
      event: AgentStreamEvent;
      logOffset?: number;
    }> = [];
    let flushHandle: ReturnType<typeof setTimeout> | number | null = null;
    let flushHandleKind: "animation-frame" | "timeout" | null = null;

    const scheduleFlush = () => {
      if (flushHandle !== null) {
        return;
      }
      const flush = () => {
        flushHandle = null;
        if (isDisposed || pendingEvents.length === 0) {
          pendingEvents = [];
          return;
        }
        const events = pendingEvents;
        pendingEvents = [];
        dispatch({ type: "EVENT_BATCH", events });
      };
      if (typeof window !== "undefined" && "requestAnimationFrame" in window) {
        flushHandle = window.requestAnimationFrame(flush);
        flushHandleKind = "animation-frame";
      } else {
        flushHandle = globalThis.setTimeout(flush, 16);
        flushHandleKind = "timeout";
      }
    };

    const cancelFlush = () => {
      if (flushHandle === null) {
        return;
      }
      if (
        flushHandleKind === "animation-frame" &&
        typeof window !== "undefined" &&
        "cancelAnimationFrame" in window
      ) {
        window.cancelAnimationFrame(flushHandle as number);
      } else {
        globalThis.clearTimeout(flushHandle);
      }
      flushHandle = null;
      flushHandleKind = null;
    };

    stateSessionIdRef.current = sessionId;
    stateProjectIdRef.current = projectId;
    stateReadOnlyRef.current = readOnly;

    // 所有事件走同一有序队列再按帧 flush。
    // 旧实现把 turn_completed 等非 timeline 事件立刻 dispatch，会越过尚未
    // flush 的 assistant_message/reasoning：turn_completed 误把末条 completed
    // tool_call 当成异常中断，后续 batched timeline 再把 turnStatus 恢复成
    // running，于是 session card 已因 grace 结束变蓝点，session view 仍卡在
    // 「思考中」。统一入队可保持事件相对顺序。
    const dispatchStreamEvent = (
      event: AgentStreamEvent,
      logOffset?: number,
    ) => {
      pendingEvents.push({ event, logOffset });
      scheduleFlush();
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
      // 同一次运行里再次进入：沿用内存中的消息流；只读归档不再补读也不订阅实时流。
      if (hasCachedInitialized && cachedState) {
        cachedState.lastAccessTime = Date.now();
        cachedState.readOnly = readOnly;
        if (readOnly) {
          return;
        }
        const sinceLogOffset = cachedState.logOffset;
        if (sinceLogOffset != null) {
          try {
            const replay = await readAgentTimeline({
              projectId,
              sessionId,
              sinceLogOffset,
            });
            if (isDisposed) {
              return;
            }
            if (replay.resetRequired) {
              const full = await readAgentTimeline({ projectId, sessionId });
              if (isDisposed) {
                return;
              }
              dispatch({
                type: "HYDRATE",
                items: full.items,
                effort: full.effort,
                model: full.model,
                pendingPermissions: full.pendingPermissions ?? [],
              });
              rememberLogOffset(
                projectId,
                sessionId,
                full.windowEndOffset ??
                  coveredLogOffset(stateRef.current) ??
                  undefined,
              );
            } else {
              if (replay.items.length > 0) {
                dispatch({
                  type: "EVENT_BATCH",
                  events: replay.items.map((entry) => ({
                    event: {
                      type: "timeline" as const,
                      item: entry.item,
                      turnId: entry.turnId ?? undefined,
                      seq: 0,
                      timestamp: 0,
                    },
                    logOffset: entry.logOffset ?? undefined,
                    replayed: true,
                  })),
                });
                rememberLogOffset(
                  projectId,
                  sessionId,
                  replay.windowEndOffset ??
                    coveredLogOffset(stateRef.current) ??
                    undefined,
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
            }
          } catch {
            markSubscriptionStale(projectId, sessionId);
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
      cancelFlush();
      pendingEvents = [];
      unlisten?.();
    };
  }, [projectId, readOnly, sessionId, t]);

  return useMemo(() => ({ state, dispatch }), [state, dispatch]);
}
