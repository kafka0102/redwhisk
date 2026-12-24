import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";

import type { AgentSessionAttention } from "../agent-session-commands";
import {
  consumeConfirmReturnScrollToken,
  peekConfirmReturnScrollToken,
  sessionConfirmReturnScrollKey,
  usePendingConfirmReturnScrollToken,
} from "../single-window/confirm-return-scroll-intent";
import {
  createMessageStreamReturnStateWriter,
  readMessageStreamReturnState,
  writeMessageStreamReturnState,
  type MessageStreamReturnStateWriter,
} from "./message-stream-return-state";
import type { TurnStatus } from "./message-stream-types";
import { PIN_TO_BOTTOM_THRESHOLD_PX } from "./scroll-nav";
import { markProgrammaticScroll } from "../session-pane/programmatic-scroll-guard";

export interface ShouldAutoScrollJsonSessionOnReturnInput {
  effectiveTurnStatus: TurnStatus;
  pendingPermissionsCount: number;
  attention?: AgentSessionAttention;
}

/** 仅活跃运行且无待确认权限/提问时，切换或重聚焦才自动滚到底部。 */
export function shouldAutoScrollJsonSessionOnReturn({
  effectiveTurnStatus,
  pendingPermissionsCount,
  attention = "none",
}: ShouldAutoScrollJsonSessionOnReturnInput): boolean {
  return (
    effectiveTurnStatus === "running" &&
    pendingPermissionsCount === 0 &&
    attention !== "requested"
  );
}

interface ConfirmReturnIntent {
  sessionKey: string;
  confirmToken: number;
}

type PendingReturnScroll =
  | { kind: "confirm_bottom"; sessionKey: string; confirmToken: number }
  | { kind: "bottom" }
  | { kind: "offset"; offset: number };

interface UseMessageStreamReturnScrollArgs {
  scrollRef: RefObject<HTMLDivElement | null>;
  isPinnedRef: RefObject<boolean>;
  sessionId: number | undefined;
  isActive: boolean;
  isTurnRunning: boolean;
  isInitialized: boolean;
  isSyncing?: boolean;
  hasPendingHiddenSync?: () => boolean;
  windowFocused: boolean;
  contentVersion: string;
}

interface MessageStreamReturnScroll {
  pendingReturnScrollRef: RefObject<PendingReturnScroll | null>;
  rememberScrollPosition: (node: HTMLDivElement) => void;
}

function resolveSavedReturnOffset(
  sessionId: number | undefined,
): { kind: "offset"; offset: number } | null {
  if (sessionId === undefined) {
    return null;
  }
  const returnState = readMessageStreamReturnState(sessionId);
  return returnState
    ? { kind: "offset", offset: returnState.scrollOffset }
    : null;
}

function resolveReturnScrollForSession(
  sessionId: number | undefined,
  isTurnRunning: boolean,
  confirmIntent: ConfirmReturnIntent | null,
): PendingReturnScroll | null {
  if (confirmIntent !== null) {
    return {
      kind: "confirm_bottom",
      sessionKey: confirmIntent.sessionKey,
      confirmToken: confirmIntent.confirmToken,
    };
  }
  if (isTurnRunning) {
    return { kind: "bottom" };
  }
  return resolveSavedReturnOffset(sessionId);
}

export function useMessageStreamReturnScroll({
  scrollRef,
  isPinnedRef,
  sessionId,
  isActive,
  isTurnRunning,
  isInitialized,
  isSyncing = false,
  hasPendingHiddenSync,
  windowFocused,
  contentVersion,
}: UseMessageStreamReturnScrollArgs): MessageStreamReturnScroll {
  const returnStateWriter = useMemo<MessageStreamReturnStateWriter | null>(
    () =>
      sessionId === undefined
        ? null
        : createMessageStreamReturnStateWriter(sessionId),
    [sessionId],
  );
  const confirmSessionKey =
    sessionId === undefined ? null : sessionConfirmReturnScrollKey(sessionId);
  const pendingConfirmToken =
    usePendingConfirmReturnScrollToken(confirmSessionKey);
  const confirmIntent = useMemo<ConfirmReturnIntent | null>(() => {
    if (confirmSessionKey === null) {
      return null;
    }
    if (pendingConfirmToken === null) {
      return null;
    }
    return {
      sessionKey: confirmSessionKey,
      confirmToken: pendingConfirmToken,
    };
  }, [confirmSessionKey, pendingConfirmToken]);
  const [initialPendingReturnScroll] = useState<PendingReturnScroll | null>(
    () =>
      sessionId === undefined
        ? null
        : resolveReturnScrollForSession(
            sessionId,
            isTurnRunning,
            confirmIntent,
          ),
  );
  const pendingReturnScrollRef = useRef(initialPendingReturnScroll);
  const previousVisibilityRef = useRef({
    isActive,
    isTurnRunning,
  });
  const latestVisibilityRef = useRef({
    returnStateWriter,
    isActive,
    isTurnRunning,
  });
  const wasWindowFocusedRef = useRef(windowFocused);

  const rememberReturnState = useCallback(
    (
      writer: MessageStreamReturnStateWriter | null,
      wasTurnRunning: boolean,
    ) => {
      if (writer === null) {
        return;
      }
      const node = scrollRef.current;
      const savedState = readMessageStreamReturnState(writer.sessionId);
      const scrollOffset =
        node && node.clientHeight > 0
          ? node.scrollTop
          : (savedState?.scrollOffset ?? node?.scrollTop ?? 0);
      writeMessageStreamReturnState(writer, {
        scrollOffset,
        wasTurnRunning,
      });
    },
    [scrollRef],
  );
  const applyPendingReturnScroll = useCallback(
    (node: HTMLDivElement) => {
      const pendingScroll = pendingReturnScrollRef.current;
      if (
        !pendingScroll ||
        !isInitialized ||
        isSyncing ||
        hasPendingHiddenSync?.() ||
        node.clientHeight === 0
      ) {
        return;
      }
      let offset: number;
      if (pendingScroll.kind === "confirm_bottom") {
        if (
          peekConfirmReturnScrollToken(pendingScroll.sessionKey) !==
          pendingScroll.confirmToken
        ) {
          const fallback = resolveSavedReturnOffset(sessionId);
          pendingReturnScrollRef.current = fallback;
          if (!fallback) {
            return;
          }
          offset = fallback.offset;
        } else {
          markProgrammaticScroll(node);
          node.scrollTop = node.scrollHeight;
          isPinnedRef.current = true;
          pendingReturnScrollRef.current = null;
          rememberReturnState(returnStateWriter, isTurnRunning);
          consumeConfirmReturnScrollToken(
            pendingScroll.sessionKey,
            pendingScroll.confirmToken,
          );
          return;
        }
      } else if (pendingScroll.kind === "bottom") {
        if (!isTurnRunning) {
          const fallback = resolveSavedReturnOffset(sessionId);
          pendingReturnScrollRef.current = fallback;
          if (!fallback) {
            return;
          }
          offset = fallback.offset;
        } else {
          markProgrammaticScroll(node);
          node.scrollTop = node.scrollHeight;
          isPinnedRef.current = true;
          pendingReturnScrollRef.current = null;
          return;
        }
      } else {
        offset = pendingScroll.offset;
      }
      markProgrammaticScroll(node);
      node.scrollTop = offset;
      isPinnedRef.current =
        node.scrollHeight - node.scrollTop - node.clientHeight <=
        PIN_TO_BOTTOM_THRESHOLD_PX;
      if (node.scrollTop >= offset) {
        pendingReturnScrollRef.current = null;
      }
    },
    [
      hasPendingHiddenSync,
      isInitialized,
      isPinnedRef,
      isSyncing,
      isTurnRunning,
      rememberReturnState,
      returnStateWriter,
      sessionId,
    ],
  );
  const restoreReturnScroll = useCallback(
    (restoringSessionId: number | undefined) => {
      pendingReturnScrollRef.current = resolveReturnScrollForSession(
        restoringSessionId,
        isTurnRunning,
        confirmIntent,
      );
      const node = scrollRef.current;
      if (node) {
        applyPendingReturnScroll(node);
      }
    },
    [applyPendingReturnScroll, confirmIntent, isTurnRunning, scrollRef],
  );

  useLayoutEffect(() => {
    const previousVisibility = previousVisibilityRef.current;
    latestVisibilityRef.current = {
      returnStateWriter,
      isActive,
      isTurnRunning,
    };
    if (previousVisibility.isActive && !isActive) {
      rememberReturnState(returnStateWriter, previousVisibility.isTurnRunning);
    }
    previousVisibilityRef.current = {
      isActive,
      isTurnRunning,
    };
    if (!isActive) {
      return;
    }
    if (!previousVisibility.isActive) {
      restoreReturnScroll(sessionId);
      return;
    }
    if (confirmIntent !== null) {
      pendingReturnScrollRef.current = {
        kind: "confirm_bottom",
        sessionKey: confirmIntent.sessionKey,
        confirmToken: confirmIntent.confirmToken,
      };
    }
    const node = scrollRef.current;
    if (node) {
      applyPendingReturnScroll(node);
    }
  }, [
    applyPendingReturnScroll,
    confirmIntent,
    isActive,
    isTurnRunning,
    rememberReturnState,
    restoreReturnScroll,
    returnStateWriter,
    scrollRef,
    sessionId,
  ]);

  useLayoutEffect(() => {
    const wasFocused = wasWindowFocusedRef.current;
    wasWindowFocusedRef.current = windowFocused;
    if (!windowFocused && wasFocused) {
      if (isActive) {
        rememberReturnState(returnStateWriter, isTurnRunning);
      }
      return;
    }
    if (!windowFocused || wasFocused || !isActive || sessionId === undefined) {
      return;
    }
    restoreReturnScroll(sessionId);
  }, [
    isActive,
    isTurnRunning,
    rememberReturnState,
    restoreReturnScroll,
    returnStateWriter,
    sessionId,
    windowFocused,
  ]);

  useEffect(() => {
    const node = scrollRef.current;
    if (!node || typeof ResizeObserver === "undefined") {
      return;
    }
    let previousHeight = node.clientHeight;
    const observer = new ResizeObserver(() => {
      const nextHeight = node.clientHeight;
      const becameVisible = previousHeight === 0 && nextHeight > 0;
      const becameHidden = previousHeight > 0 && nextHeight === 0;
      previousHeight = nextHeight;
      if (becameHidden && isActive) {
        rememberReturnState(returnStateWriter, isTurnRunning);
        return;
      }
      if (!becameVisible || !isActive || sessionId === undefined) {
        return;
      }
      restoreReturnScroll(sessionId);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [
    isActive,
    isTurnRunning,
    rememberReturnState,
    restoreReturnScroll,
    returnStateWriter,
    scrollRef,
    sessionId,
  ]);

  useLayoutEffect(() => {
    if (!isActive) {
      return;
    }
    const node = scrollRef.current;
    if (node) {
      applyPendingReturnScroll(node);
    }
  }, [applyPendingReturnScroll, contentVersion, isActive, scrollRef]);

  useEffect(
    () => () => {
      const latest = latestVisibilityRef.current;
      if (latest.isActive) {
        rememberReturnState(latest.returnStateWriter, latest.isTurnRunning);
      }
    },
    [rememberReturnState],
  );

  const rememberScrollPosition = useCallback(
    (node: HTMLDivElement) => {
      if (
        returnStateWriter !== null &&
        !pendingReturnScrollRef.current &&
        node.clientHeight > 0
      ) {
        rememberReturnState(returnStateWriter, isTurnRunning);
      }
    },
    [isTurnRunning, rememberReturnState, returnStateWriter],
  );

  return { pendingReturnScrollRef, rememberScrollPosition };
}
