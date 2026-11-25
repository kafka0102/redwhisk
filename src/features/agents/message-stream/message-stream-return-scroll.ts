import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";

import {
  readMessageStreamReturnState,
  writeMessageStreamReturnState,
  type MessageStreamReturnState,
} from "./message-stream-scroll-offset";
import { PIN_TO_BOTTOM_THRESHOLD_PX } from "./scroll-nav";

type PendingReturnScroll =
  | { kind: "bottom" }
  | { kind: "offset"; offset: number };

interface UseMessageStreamReturnScrollArgs {
  scrollRef: RefObject<HTMLDivElement | null>;
  isPinnedRef: RefObject<boolean>;
  sessionId: number | undefined;
  isActive: boolean;
  isTurnRunning: boolean;
  windowFocused: boolean;
  contentVersion: string;
}

interface MessageStreamReturnScroll {
  pendingReturnScrollRef: RefObject<PendingReturnScroll | null>;
  rememberScrollPosition: (node: HTMLDivElement) => void;
}

function resolvePendingReturnScroll(
  returnState: MessageStreamReturnState | null,
  isTurnRunning: boolean,
): PendingReturnScroll | null {
  if (isTurnRunning || returnState?.wasTurnRunning) {
    return { kind: "bottom" };
  }
  if (returnState) {
    return { kind: "offset", offset: returnState.scrollOffset };
  }
  return null;
}

export function useMessageStreamReturnScroll({
  scrollRef,
  isPinnedRef,
  sessionId,
  isActive,
  isTurnRunning,
  windowFocused,
  contentVersion,
}: UseMessageStreamReturnScrollArgs): MessageStreamReturnScroll {
  const [initialPendingReturnScroll] = useState<PendingReturnScroll | null>(
    () =>
      sessionId === undefined
        ? null
        : resolvePendingReturnScroll(
            readMessageStreamReturnState(sessionId),
            isTurnRunning,
          ),
  );
  const pendingReturnScrollRef = useRef(initialPendingReturnScroll);
  const previousVisibilityRef = useRef({
    isActive,
    isTurnRunning,
  });
  const latestVisibilityRef = useRef({
    sessionId,
    isActive,
    isTurnRunning,
  });
  const wasWindowFocusedRef = useRef(windowFocused);

  const rememberReturnState = useCallback(
    (returningSessionId: number | undefined, wasTurnRunning: boolean) => {
      if (returningSessionId === undefined) {
        return;
      }
      const node = scrollRef.current;
      const savedState = readMessageStreamReturnState(returningSessionId);
      const scrollOffset =
        node && node.clientHeight > 0
          ? node.scrollTop
          : (savedState?.scrollOffset ?? node?.scrollTop ?? 0);
      writeMessageStreamReturnState(returningSessionId, {
        scrollOffset,
        wasTurnRunning,
      });
    },
    [scrollRef],
  );
  const applyPendingReturnScroll = useCallback(
    (node: HTMLDivElement) => {
      const pendingScroll = pendingReturnScrollRef.current;
      if (!pendingScroll || node.clientHeight === 0) {
        return;
      }
      if (pendingScroll.kind === "bottom") {
        node.scrollTop = node.scrollHeight;
        isPinnedRef.current = true;
        pendingReturnScrollRef.current = null;
        return;
      }
      node.scrollTop = pendingScroll.offset;
      isPinnedRef.current =
        node.scrollHeight - node.scrollTop - node.clientHeight <=
        PIN_TO_BOTTOM_THRESHOLD_PX;
      if (node.scrollTop >= pendingScroll.offset) {
        pendingReturnScrollRef.current = null;
      }
    },
    [isPinnedRef],
  );

  useLayoutEffect(() => {
    const previousVisibility = previousVisibilityRef.current;
    latestVisibilityRef.current = {
      sessionId,
      isActive,
      isTurnRunning,
    };
    if (sessionId !== undefined && previousVisibility.isActive && !isActive) {
      rememberReturnState(sessionId, previousVisibility.isTurnRunning);
    }
    previousVisibilityRef.current = {
      isActive,
      isTurnRunning,
    };
    if (!isActive) {
      return;
    }
    if (!previousVisibility.isActive) {
      pendingReturnScrollRef.current =
        sessionId === undefined
          ? isTurnRunning
            ? { kind: "bottom" }
            : null
          : resolvePendingReturnScroll(
              readMessageStreamReturnState(sessionId),
              isTurnRunning,
            );
    }
    const node = scrollRef.current;
    if (node) {
      applyPendingReturnScroll(node);
    }
  }, [
    applyPendingReturnScroll,
    isActive,
    isTurnRunning,
    rememberReturnState,
    scrollRef,
    sessionId,
  ]);

  useLayoutEffect(() => {
    const wasFocused = wasWindowFocusedRef.current;
    wasWindowFocusedRef.current = windowFocused;
    if (!windowFocused && wasFocused) {
      if (isActive) {
        rememberReturnState(sessionId, isTurnRunning);
      }
      return;
    }
    if (!windowFocused || wasFocused || !isActive || sessionId === undefined) {
      return;
    }
    pendingReturnScrollRef.current = resolvePendingReturnScroll(
      readMessageStreamReturnState(sessionId),
      isTurnRunning,
    );
    const node = scrollRef.current;
    if (node) {
      applyPendingReturnScroll(node);
    }
  }, [
    applyPendingReturnScroll,
    isActive,
    isTurnRunning,
    rememberReturnState,
    scrollRef,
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
        rememberReturnState(sessionId, isTurnRunning);
        return;
      }
      if (!becameVisible || !isActive || sessionId === undefined) {
        return;
      }
      pendingReturnScrollRef.current = resolvePendingReturnScroll(
        readMessageStreamReturnState(sessionId),
        isTurnRunning,
      );
      applyPendingReturnScroll(node);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [
    applyPendingReturnScroll,
    isActive,
    isTurnRunning,
    rememberReturnState,
    scrollRef,
    sessionId,
  ]);

  useLayoutEffect(() => {
    const node = scrollRef.current;
    if (node) {
      applyPendingReturnScroll(node);
    }
  }, [applyPendingReturnScroll, contentVersion, isActive, scrollRef]);

  useEffect(
    () => () => {
      const latest = latestVisibilityRef.current;
      if (latest.isActive) {
        rememberReturnState(latest.sessionId, latest.isTurnRunning);
      }
    },
    [rememberReturnState],
  );

  const rememberScrollPosition = useCallback(
    (node: HTMLDivElement) => {
      if (
        sessionId !== undefined &&
        !pendingReturnScrollRef.current &&
        node.clientHeight > 0
      ) {
        rememberReturnState(sessionId, isTurnRunning);
      }
    },
    [isTurnRunning, rememberReturnState, sessionId],
  );

  return { pendingReturnScrollRef, rememberScrollPosition };
}
