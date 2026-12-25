import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";

import { useAppWindowFocus } from "../../../../shared/window/use-app-window-focus";
import {
  computeOffsetRestoreResult,
  readScrollContainerMetrics,
} from "../../message-stream/return-scroll-geometry";
import { PIN_TO_BOTTOM_THRESHOLD_PX } from "../../message-stream/scroll-nav";
import { markProgrammaticScroll } from "../../session-pane/programmatic-scroll-guard";
import {
  consumeConfirmReturnScrollToken,
  peekConfirmReturnScrollToken,
  teamCollabConfirmReturnScrollKey,
  usePendingConfirmReturnScrollToken,
} from "../../single-window/confirm-return-scroll-intent";
import {
  createTeamCollabReturnStateWriter,
  readTeamCollabReturnState,
  writeTeamCollabReturnState,
  type TeamCollabReturnStateWriter,
} from "./team-collab-return-state";

interface ConfirmReturnIntent {
  key: string;
  token: number;
}

type PendingReturnScroll =
  | { kind: "confirm_bottom"; key: string; token: number }
  | { kind: "bottom" }
  | { kind: "offset"; offset: number };

export interface UseTeamCollabReturnScrollInput {
  scrollRef: RefObject<HTMLDivElement | null>;
  runId: number;
  isActive: boolean;
  isRunning: boolean;
  isWaitingConfirmation?: boolean;
  isInitialized: boolean;
  isSyncing?: boolean;
  contentVersion: string;
}

export interface UseTeamCollabReturnScrollResult {
  handleScroll: (node: HTMLDivElement) => void;
}

function resolveSavedReturnOffset(
  runId: number,
): { kind: "offset"; offset: number } | null {
  const saved = readTeamCollabReturnState(runId);
  return saved ? { kind: "offset", offset: saved.scrollOffset } : null;
}

function resolveReturnScroll(
  runId: number,
  autoScrollOnActivate: boolean,
  confirmIntent: ConfirmReturnIntent | null,
): PendingReturnScroll | null {
  if (confirmIntent !== null) {
    return {
      kind: "confirm_bottom",
      key: confirmIntent.key,
      token: confirmIntent.token,
    };
  }
  if (autoScrollOnActivate) {
    return { kind: "bottom" };
  }
  return resolveSavedReturnOffset(runId);
}

/**
 * 小队协作总览流三态返回滚动：
 * - 蓝点（非运行或待确认且无 confirmToken）：首次打开停顶部，返回恢复原偏移；
 * - 绿点（运行中且非待确认）：切回/重聚焦滚底，贴底时跟随增长，上翻后不拽底；
 * - 橘红（挂起 `team-collab:<runId>` token）：可见且已初始化后滚底、落盘并消费 token。
 */
export function useTeamCollabReturnScroll({
  scrollRef,
  runId,
  isActive,
  isRunning,
  isWaitingConfirmation = false,
  isInitialized,
  isSyncing = false,
  contentVersion,
}: UseTeamCollabReturnScrollInput): UseTeamCollabReturnScrollResult {
  const autoScrollOnActivate = isRunning && !isWaitingConfirmation;
  const windowFocused = useAppWindowFocus();
  const returnStateWriter = useMemo<TeamCollabReturnStateWriter>(
    () => createTeamCollabReturnStateWriter(runId),
    [runId],
  );
  const confirmKey = teamCollabConfirmReturnScrollKey(runId);
  const pendingConfirmToken = usePendingConfirmReturnScrollToken(confirmKey);
  const confirmIntent = useMemo<ConfirmReturnIntent | null>(
    () =>
      pendingConfirmToken === null
        ? null
        : { key: confirmKey, token: pendingConfirmToken },
    [confirmKey, pendingConfirmToken],
  );
  const [initialPendingReturnScroll] = useState<PendingReturnScroll | null>(
    () => resolveReturnScroll(runId, autoScrollOnActivate, confirmIntent),
  );
  const pendingReturnScrollRef = useRef<PendingReturnScroll | null>(
    initialPendingReturnScroll,
  );
  const isPinnedRef = useRef(autoScrollOnActivate);
  const previousStateRef = useRef({
    runId,
    returnStateWriter,
    isActive,
  });
  const latestVisibilityRef = useRef({
    returnStateWriter,
    isActive,
  });
  const wasWindowFocusedRef = useRef(windowFocused);
  const rafIdRef = useRef<number | null>(null);
  const applyRef = useRef<() => void>(() => undefined);
  const resizeContextRef = useRef<{
    isActive: boolean;
    runId: number;
    restoreReturnScroll: (targetRunId: number) => void;
  }>({
    isActive,
    runId,
    restoreReturnScroll: () => undefined,
  });

  const cancelScheduledScroll = useCallback(() => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
  }, []);

  const scheduleScrollSync = useCallback(() => {
    if (rafIdRef.current !== null) {
      return;
    }
    rafIdRef.current = requestAnimationFrame(() => {
      rafIdRef.current = null;
      applyRef.current();
    });
  }, []);

  const rememberReturnState = useCallback(
    (writer: TeamCollabReturnStateWriter) => {
      if (pendingReturnScrollRef.current !== null) {
        return;
      }
      const node = scrollRef.current;
      if (!node || node.clientHeight === 0) {
        return;
      }
      writeTeamCollabReturnState(writer, { scrollOffset: node.scrollTop });
    },
    [scrollRef],
  );

  const applyPendingReturnScroll = useCallback(() => {
    const node = scrollRef.current;
    if (!node || !isInitialized || isSyncing) {
      return;
    }
    const pending = pendingReturnScrollRef.current;
    if (!pending) {
      if (!autoScrollOnActivate || !isPinnedRef.current) {
        return;
      }
      const { scrollHeight, clientHeight } = readScrollContainerMetrics(node);
      if (clientHeight === 0) {
        return;
      }
      const { maxScrollTop } = computeOffsetRestoreResult({
        offset: scrollHeight,
        scrollHeight,
        clientHeight,
      });
      markProgrammaticScroll(node);
      node.scrollTop = maxScrollTop;
      return;
    }
    const { scrollHeight, clientHeight } = readScrollContainerMetrics(node);
    if (clientHeight === 0) {
      return;
    }
    let offset: number;
    if (pending.kind === "confirm_bottom") {
      if (peekConfirmReturnScrollToken(pending.key) !== pending.token) {
        const fallback = resolveSavedReturnOffset(runId);
        pendingReturnScrollRef.current = fallback;
        if (!fallback) {
          return;
        }
        offset = fallback.offset;
      } else {
        const { maxScrollTop } = computeOffsetRestoreResult({
          offset: scrollHeight,
          scrollHeight,
          clientHeight,
        });
        markProgrammaticScroll(node);
        node.scrollTop = maxScrollTop;
        isPinnedRef.current = true;
        pendingReturnScrollRef.current = null;
        writeTeamCollabReturnState(returnStateWriter, {
          scrollOffset: maxScrollTop,
        });
        consumeConfirmReturnScrollToken(pending.key, pending.token);
        return;
      }
    } else if (pending.kind === "bottom") {
      if (!autoScrollOnActivate) {
        const fallback = resolveSavedReturnOffset(runId);
        pendingReturnScrollRef.current = fallback;
        if (!fallback) {
          return;
        }
        offset = fallback.offset;
      } else {
        const { maxScrollTop } = computeOffsetRestoreResult({
          offset: scrollHeight,
          scrollHeight,
          clientHeight,
        });
        markProgrammaticScroll(node);
        node.scrollTop = maxScrollTop;
        isPinnedRef.current = true;
        pendingReturnScrollRef.current = null;
        return;
      }
    } else {
      offset = pending.offset;
    }
    const { effectiveScrollTop, isPinned, isSatisfied } =
      computeOffsetRestoreResult({ offset, scrollHeight, clientHeight });
    markProgrammaticScroll(node);
    node.scrollTop = effectiveScrollTop;
    isPinnedRef.current = isPinned;
    if (isSatisfied) {
      pendingReturnScrollRef.current = null;
    }
  }, [
    autoScrollOnActivate,
    isInitialized,
    isSyncing,
    returnStateWriter,
    runId,
    scrollRef,
  ]);

  useEffect(() => {
    applyRef.current = applyPendingReturnScroll;
  }, [applyPendingReturnScroll]);

  const restoreReturnScroll = useCallback(
    (targetRunId: number) => {
      pendingReturnScrollRef.current = resolveReturnScroll(
        targetRunId,
        autoScrollOnActivate,
        confirmIntent,
      );
      scheduleScrollSync();
    },
    [autoScrollOnActivate, confirmIntent, scheduleScrollSync],
  );

  useEffect(() => {
    resizeContextRef.current = {
      isActive,
      runId,
      restoreReturnScroll,
    };
  }, [isActive, restoreReturnScroll, runId]);

  useEffect(() => {
    const previous = previousStateRef.current;
    const didRunChange = previous.runId !== runId;
    latestVisibilityRef.current = { returnStateWriter, isActive };
    if (previous.isActive && (didRunChange || !isActive)) {
      cancelScheduledScroll();
      rememberReturnState(previous.returnStateWriter);
    }
    previousStateRef.current = { runId, returnStateWriter, isActive };
    if (didRunChange) {
      isPinnedRef.current = autoScrollOnActivate;
      pendingReturnScrollRef.current = resolveReturnScroll(
        runId,
        autoScrollOnActivate,
        confirmIntent,
      ) ?? { kind: "offset", offset: 0 };
    }
    if (!isActive) {
      cancelScheduledScroll();
      return;
    }
    if (!didRunChange && !previous.isActive) {
      restoreReturnScroll(runId);
      return;
    }
    if (confirmIntent !== null) {
      pendingReturnScrollRef.current = {
        kind: "confirm_bottom",
        key: confirmIntent.key,
        token: confirmIntent.token,
      };
    }
    if (pendingReturnScrollRef.current !== null) {
      scheduleScrollSync();
    }
  }, [
    applyPendingReturnScroll,
    autoScrollOnActivate,
    cancelScheduledScroll,
    confirmIntent,
    isActive,
    rememberReturnState,
    restoreReturnScroll,
    returnStateWriter,
    runId,
    scheduleScrollSync,
  ]);

  useEffect(() => {
    const wasFocused = wasWindowFocusedRef.current;
    wasWindowFocusedRef.current = windowFocused;
    if (!windowFocused && wasFocused) {
      if (isActive) {
        rememberReturnState(returnStateWriter);
      }
      return;
    }
    if (!windowFocused || wasFocused || !isActive) {
      return;
    }
    restoreReturnScroll(runId);
  }, [
    isActive,
    rememberReturnState,
    restoreReturnScroll,
    returnStateWriter,
    runId,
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
      previousHeight = nextHeight;
      const ctx = resizeContextRef.current;
      if (!becameVisible || !ctx.isActive) {
        return;
      }
      ctx.restoreReturnScroll(ctx.runId);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [scrollRef]);

  useEffect(() => {
    if (!isActive) {
      return;
    }
    if (
      pendingReturnScrollRef.current !== null ||
      (autoScrollOnActivate && isInitialized && isPinnedRef.current)
    ) {
      scheduleScrollSync();
    }
  }, [
    autoScrollOnActivate,
    contentVersion,
    isActive,
    isInitialized,
    scheduleScrollSync,
  ]);

  useEffect(
    () => () => {
      cancelScheduledScroll();
      const latest = latestVisibilityRef.current;
      if (latest.isActive) {
        rememberReturnState(latest.returnStateWriter);
      }
    },
    [cancelScheduledScroll, rememberReturnState],
  );

  const handleScroll = useCallback(
    (node: HTMLDivElement) => {
      if (pendingReturnScrollRef.current !== null || node.clientHeight === 0) {
        return;
      }
      const distanceFromBottom =
        node.scrollHeight - node.scrollTop - node.clientHeight;
      isPinnedRef.current = distanceFromBottom <= PIN_TO_BOTTOM_THRESHOLD_PX;
      writeTeamCollabReturnState(returnStateWriter, {
        scrollOffset: node.scrollTop,
      });
    },
    [returnStateWriter],
  );

  return { handleScroll };
}
