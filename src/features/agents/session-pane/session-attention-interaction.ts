import { useMemo, useRef, type KeyboardEvent, type UIEvent } from "react";

import { isProgrammaticScrollSuppressed } from "./programmatic-scroll-guard";

export type SessionAttentionInteractionSource =
  | "pointer"
  | "scroll"
  | "wheel"
  | "keyboard";

interface ScrollMetrics {
  scrollHeight: number;
  clientHeight: number;
  scrollTop: number;
}

export interface UseSessionAttentionInteractionHandlersInput {
  sessionId: number;
  isCurrent: boolean;
  onSessionPaneInteraction?: (
    sessionId: number,
    source: SessionAttentionInteractionSource,
  ) => void;
  onFallbackMouseDown?: (sessionId: number) => void;
}

export interface SessionAttentionInteractionHandlers {
  onWheelCapture?: () => void;
  onMouseDownCapture?: () => void;
  onKeyDownCapture?: (event: KeyboardEvent<HTMLElement>) => void;
  onScrollCapture?: (event: UIEvent<HTMLElement>) => void;
}

const IGNORED_MODIFIER_KEYS = new Set([
  "Meta",
  "Control",
  "Alt",
  "Shift",
  "CapsLock",
  "Process",
  "Unidentified",
]);

const EMPTY_HANDLERS: SessionAttentionInteractionHandlers = {};

/**
 * 统一捕获会话工作区内的用户主动交互（滚轮、指针、非纯修饰键输入、非程序化滚动）。
 * 非当前可见会话直接返回空对象，保证引用稳定且零事件开销。
 */
export function useSessionAttentionInteractionHandlers({
  sessionId,
  isCurrent,
  onSessionPaneInteraction,
  onFallbackMouseDown,
}: UseSessionAttentionInteractionHandlersInput): SessionAttentionInteractionHandlers {
  const scrollMetricsRef = useRef<WeakMap<HTMLElement, ScrollMetrics>>(
    new WeakMap(),
  );

  return useMemo<SessionAttentionInteractionHandlers>(() => {
    if (!isCurrent) {
      return EMPTY_HANDLERS;
    }
    return {
      onWheelCapture: () => {
        onSessionPaneInteraction?.(sessionId, "wheel");
      },
      onMouseDownCapture: () => {
        if (onSessionPaneInteraction) {
          onSessionPaneInteraction(sessionId, "pointer");
          return;
        }
        onFallbackMouseDown?.(sessionId);
      },
      onKeyDownCapture: (event) => {
        if (IGNORED_MODIFIER_KEYS.has(event.key)) {
          return;
        }
        onSessionPaneInteraction?.(sessionId, "keyboard");
      },
      onScrollCapture: (event) => {
        const target = event.target;
        if (!(target instanceof HTMLElement) || target.clientHeight === 0) {
          return;
        }
        if (target.closest(".xterm-viewport") !== null) {
          return;
        }
        const nextMetrics: ScrollMetrics = {
          scrollHeight: target.scrollHeight,
          clientHeight: target.clientHeight,
          scrollTop: target.scrollTop,
        };
        const previousMetrics = scrollMetricsRef.current.get(target);
        scrollMetricsRef.current.set(target, nextMetrics);
        if (
          isProgrammaticScrollSuppressed(target) ||
          !previousMetrics ||
          previousMetrics.scrollHeight !== nextMetrics.scrollHeight ||
          previousMetrics.clientHeight !== nextMetrics.clientHeight ||
          previousMetrics.scrollTop === nextMetrics.scrollTop
        ) {
          return;
        }
        onSessionPaneInteraction?.(sessionId, "scroll");
      },
    };
  }, [isCurrent, onFallbackMouseDown, onSessionPaneInteraction, sessionId]);
}
