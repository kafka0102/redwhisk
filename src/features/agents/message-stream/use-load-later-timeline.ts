// 向下分页加载更新会话历史与跳到最新窗口 Hook。
//
// 严格遵守：单调性守卫防止死循环、跨会话/作用域/卸载丢弃过期响应、
// 并发在途去重、游标失效（`resetRequired`）回退无游标全量 `HYDRATE`。

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type Dispatch,
  type RefObject,
} from "react";

import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import { useI18n } from "../../../shared/i18n/i18n";
import { readAgentTimeline } from "../agent-session-commands";
import type { TimelineViewScope } from "../agent-stream-types";
import { rememberLogOffset } from "./message-stream-cache";
import type {
  MessageStreamAction,
  MessageStreamState,
} from "./message-stream-types";
import {
  buildTimelineScopeParams,
  createTimelineHydrateAction,
} from "./stream-window-sync";

export interface UseLoadLaterTimelineArgs {
  projectId: number;
  sessionId: number;
  viewScope?: TimelineViewScope;
  subagentId?: string | null;
  readOnly?: boolean;
  stateRef: RefObject<MessageStreamState>;
  dispatch: Dispatch<MessageStreamAction>;
  advanceLogOffset: (offset: number | null | undefined) => void;
  getFallbackOffset: () => number | undefined;
}

export function useLoadLaterTimeline({
  projectId,
  sessionId,
  viewScope,
  subagentId,
  readOnly,
  stateRef,
  dispatch,
  advanceLogOffset,
  getFallbackOffset,
}: UseLoadLaterTimelineArgs): {
  loadLater: () => void;
  jumpToLatest: () => void;
} {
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
  }, [projectId, sessionId, subagentId, viewScope]);

  const hydrateLatest = useCallback(
    async (token: number) => {
      const scopeParams = buildTimelineScopeParams(viewScope, subagentId);
      const full = await readAgentTimeline({
        projectId,
        sessionId,
        ...scopeParams,
      });
      if (requestTokenRef.current !== token) {
        return;
      }
      advanceLogOffset(full.windowEndOffset);
      dispatch(
        createTimelineHydrateAction(full, {
          viewScope,
          subagentId,
          readOnly,
        }),
      );
      rememberLogOffset(
        projectId,
        sessionId,
        full.windowEndOffset ?? getFallbackOffset(),
        viewScope,
        subagentId,
      );
    },
    [
      advanceLogOffset,
      dispatch,
      getFallbackOffset,
      projectId,
      readOnly,
      sessionId,
      subagentId,
      viewScope,
    ],
  );

  const loadLater = useCallback(() => {
    const current = stateRef.current;
    const afterLogOffset = current.latestLogOffset;
    if (
      inFlightRef.current ||
      !current.isInitialized ||
      current.hasLaterHistory !== true ||
      afterLogOffset == null ||
      current.isLoadingLater === true
    ) {
      return;
    }
    if (viewScope === "subagent" && !subagentId?.trim()) {
      return;
    }

    const token = requestTokenRef.current + 1;
    requestTokenRef.current = token;
    inFlightRef.current = true;
    dispatch({ type: "LOAD_LATER_START" });

    void (async () => {
      try {
        const result = await readAgentTimeline({
          projectId,
          sessionId,
          afterLogOffset,
          ...buildTimelineScopeParams(viewScope, subagentId),
        });
        if (requestTokenRef.current !== token) {
          return;
        }
        if (result.resetRequired) {
          await hydrateLatest(token);
          return;
        }

        // 单调性守卫：若后端返回非递增边界，强制终止向下分页以防死循环。
        const nextEnd = result.windowEndOffset;
        const canContinue =
          result.hasLater === true &&
          nextEnd != null &&
          nextEnd > afterLogOffset;
        if (nextEnd != null) {
          advanceLogOffset(nextEnd);
        }
        dispatch({
          type: "APPEND_HISTORY",
          items: result.items,
          hasEarlier: result.hasEarlier,
          windowStartOffset: result.windowStartOffset,
          hasLater: canContinue,
          windowEndOffset: nextEnd,
          logSizeBytes: result.logSizeBytes,
          reasoningOmitted: result.reasoningOmitted,
          subagentSummaries: result.subagentSummaries,
        });
      } catch (error) {
        if (requestTokenRef.current !== token) {
          return;
        }
        dispatch({
          type: "LOAD_LATER_FAILED",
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
    hydrateLatest,
    projectId,
    sessionId,
    stateRef,
    subagentId,
    viewScope,
  ]);

  const jumpToLatest = useCallback(() => {
    if (inFlightRef.current) {
      return;
    }
    if (viewScope === "subagent" && !subagentId?.trim()) {
      return;
    }

    const token = requestTokenRef.current + 1;
    requestTokenRef.current = token;
    inFlightRef.current = true;
    dispatch({ type: "JUMP_TO_LATEST_START" });

    void (async () => {
      try {
        await hydrateLatest(token);
      } catch (error) {
        if (requestTokenRef.current !== token) {
          return;
        }
        dispatch({
          type: "LOAD_LATER_FAILED",
          error: getCommandErrorMessage(error, tRef.current),
        });
      } finally {
        if (requestTokenRef.current === token) {
          inFlightRef.current = false;
        }
      }
    })();
  }, [dispatch, hydrateLatest, subagentId, viewScope]);

  return useMemo(
    () => ({ loadLater, jumpToLatest }),
    [loadLater, jumpToLatest],
  );
}
