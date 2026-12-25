// 向上分页加载更早会话历史 Hook。
//
// 严格遵守：单调性守卫防止死循环、跨会话/卸载丢弃过期响应、
// 并发防重、游标失效（`resetRequired`）回退全量 `HYDRATE`。

import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type RefObject,
} from "react";

import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import { useI18n } from "../../../shared/i18n/i18n";
import { readAgentTimeline } from "../agent-session-commands";
import { rememberLogOffset } from "./message-stream-cache";
import type {
  MessageStreamAction,
  MessageStreamState,
} from "./message-stream-types";

interface UseLoadEarlierTimelineArgs {
  projectId: number;
  sessionId: number;
  stateRef: RefObject<MessageStreamState>;
  dispatch: Dispatch<MessageStreamAction>;
  advanceLogOffset: (offset: number | null | undefined) => void;
  getFallbackOffset: () => number | undefined;
}

export function useLoadEarlierTimeline({
  projectId,
  sessionId,
  stateRef,
  dispatch,
  advanceLogOffset,
  getFallbackOffset,
}: UseLoadEarlierTimelineArgs): () => void {
  const { t } = useI18n();
  const tRef = useRef(t);
  const requestTokenRef = useRef(0);
  const inFlightRef = useRef(false);

  useEffect(() => {
    tRef.current = t;
  }, [t]);

  useEffect(() => {
    requestTokenRef.current += 1;
    inFlightRef.current = false;
    return () => {
      requestTokenRef.current += 1;
      inFlightRef.current = false;
    };
  }, [projectId, sessionId]);

  return useCallback(() => {
    const current = stateRef.current;
    const beforeLogOffset = current.earliestLogOffset ?? 0;
    if (
      inFlightRef.current ||
      !current.isInitialized ||
      current.hasEarlierHistory !== true ||
      beforeLogOffset <= 0
    ) {
      return;
    }

    const token = requestTokenRef.current + 1;
    requestTokenRef.current = token;
    inFlightRef.current = true;
    dispatch({ type: "LOAD_EARLIER_START" });

    void (async () => {
      try {
        const result = await readAgentTimeline({
          projectId,
          sessionId,
          beforeLogOffset,
        });
        if (requestTokenRef.current !== token) {
          return;
        }
        if (result.resetRequired) {
          const full = await readAgentTimeline({ projectId, sessionId });
          if (requestTokenRef.current !== token) {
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
          return;
        }

        // 单调性守卫：若后端返回非递减边界，强制终止分页以防死循环。
        const nextStart = result.windowStartOffset;
        const canContinue =
          result.hasEarlier === true &&
          nextStart != null &&
          nextStart < beforeLogOffset;
        dispatch({
          type: "PREPEND_HISTORY",
          items: result.items,
          hasEarlier: canContinue,
          windowStartOffset: canContinue ? nextStart : null,
        });
      } catch (error) {
        if (requestTokenRef.current !== token) {
          return;
        }
        dispatch({
          type: "LOAD_EARLIER_FAILED",
          error: getCommandErrorMessage(error, tRef.current),
        });
      } finally {
        if (requestTokenRef.current === token) {
          inFlightRef.current = false;
        }
      }
    })();
  }, [
    advanceLogOffset,
    dispatch,
    getFallbackOffset,
    projectId,
    sessionId,
    stateRef,
  ]);
}
