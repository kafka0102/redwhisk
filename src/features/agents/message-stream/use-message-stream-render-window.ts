// 结构化消息流反向分页窗口状态管理与前插滚动锚定。

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";

import { markProgrammaticScroll } from "../session-pane/programmatic-scroll-guard";
import {
  expandMessageStreamWindow,
  MESSAGE_STREAM_COLLAPSE_THRESHOLD_BLOCKS,
  MESSAGE_STREAM_EXPAND_STEP_BLOCKS,
  MESSAGE_STREAM_INITIAL_WINDOW_BLOCKS,
  MESSAGE_STREAM_PREPEND_TRIGGER_PX,
  sliceMessageStreamWindow,
} from "./message-stream-render-window";
import type { StreamRenderBlock } from "./worklog-blocks";

interface WindowState {
  sessionId: number | undefined;
  count: number;
  firstBlockId: string | null;
}

interface WindowExpandAnchor {
  sessionId: number | undefined;
  prevScrollHeight: number;
  prevScrollTop: number;
  prevFirstBlockId: string | null;
}

interface UseMessageStreamRenderWindowArgs {
  allBlocks: readonly StreamRenderBlock[];
  sessionId: number | undefined;
  isActive: boolean;
  scrollRef: RefObject<HTMLDivElement | null>;
  isPinnedRef: RefObject<boolean>;
  pendingReturnScrollRef: RefObject<unknown>;
  rememberScrollPosition: (node: HTMLDivElement) => void;
  measureNav: () => void;
}

interface MessageStreamRenderWindow {
  visibleBlocks: readonly StreamRenderBlock[];
  hiddenBlockCount: number;
  expandEarlierWindow: () => boolean;
  handleWindowScroll: (node: HTMLDivElement) => void;
}

function getBlockId(block: StreamRenderBlock): string {
  return block.kind === "entry" ? block.entry.id : block.id;
}

function hasNonCollapsedSelection(): boolean {
  const selection = window.getSelection?.() ?? null;
  return selection !== null && !selection.isCollapsed;
}

export function useMessageStreamRenderWindow({
  allBlocks,
  sessionId,
  isActive,
  scrollRef,
  isPinnedRef,
  pendingReturnScrollRef,
  rememberScrollPosition,
  measureNav,
}: UseMessageStreamRenderWindowArgs): MessageStreamRenderWindow {
  const firstAllBlockId =
    allBlocks.length > 0 ? getBlockId(allBlocks[0]) : null;
  const [windowState, setWindowState] = useState<WindowState>(() => ({
    sessionId,
    count: MESSAGE_STREAM_INITIAL_WINDOW_BLOCKS,
    firstBlockId: firstAllBlockId,
  }));

  let effectiveCount = windowState.count;
  if (windowState.sessionId !== sessionId) {
    effectiveCount = MESSAGE_STREAM_INITIAL_WINDOW_BLOCKS;
    setWindowState({
      sessionId,
      count: MESSAGE_STREAM_INITIAL_WINDOW_BLOCKS,
      firstBlockId: firstAllBlockId,
    });
  } else if (firstAllBlockId !== null && windowState.firstBlockId === null) {
    setWindowState({
      sessionId,
      count: windowState.count,
      firstBlockId: firstAllBlockId,
    });
  } else if (
    windowState.firstBlockId !== null &&
    firstAllBlockId !== windowState.firstBlockId
  ) {
    const prependedCount = allBlocks.findIndex(
      (block) => getBlockId(block) === windowState.firstBlockId,
    );
    // 仅当此前已无本地隐藏块且发生磁盘前插时同步扩窗，避免新拉取历史被窗口裁掉。
    if (
      prependedCount > 0 &&
      allBlocks.length - prependedCount <= windowState.count
    ) {
      effectiveCount = windowState.count + prependedCount;
      setWindowState({
        sessionId,
        count: effectiveCount,
        firstBlockId: firstAllBlockId,
      });
    } else if (firstAllBlockId !== null) {
      setWindowState({
        sessionId,
        count: windowState.count,
        firstBlockId: firstAllBlockId,
      });
    }
  }

  const { visibleBlocks, hiddenBlockCount } = useMemo(
    () => sliceMessageStreamWindow(allBlocks, effectiveCount),
    [allBlocks, effectiveCount],
  );
  const firstVisibleBlockId =
    visibleBlocks.length > 0 ? getBlockId(visibleBlocks[0]) : null;

  const anchorRef = useRef<WindowExpandAnchor | null>(null);
  const latestRef = useRef({
    sessionId,
    effectiveCount,
    totalBlocks: allBlocks.length,
    hiddenBlockCount,
    firstAllBlockId,
    firstVisibleBlockId,
  });
  const wasActiveRef = useRef(isActive);

  useLayoutEffect(() => {
    latestRef.current = {
      sessionId,
      effectiveCount,
      totalBlocks: allBlocks.length,
      hiddenBlockCount,
      firstAllBlockId,
      firstVisibleBlockId,
    };

    const anchor = anchorRef.current;
    if (!anchor) {
      return;
    }
    if (anchor.sessionId !== sessionId) {
      anchorRef.current = null;
      return;
    }
    if (firstVisibleBlockId !== anchor.prevFirstBlockId) {
      anchorRef.current = null;
      const node = scrollRef.current;
      if (node) {
        const delta = node.scrollHeight - anchor.prevScrollHeight;
        markProgrammaticScroll(node);
        node.scrollTop = Math.max(0, anchor.prevScrollTop + delta);
        rememberScrollPosition(node);
        measureNav();
      }
    }
  }, [
    allBlocks.length,
    effectiveCount,
    firstAllBlockId,
    firstVisibleBlockId,
    hiddenBlockCount,
    measureNav,
    rememberScrollPosition,
    scrollRef,
    sessionId,
  ]);

  const collapseToInitialWindow = useCallback(() => {
    anchorRef.current = null;
    setWindowState({
      sessionId: latestRef.current.sessionId,
      count: MESSAGE_STREAM_INITIAL_WINDOW_BLOCKS,
      firstBlockId: latestRef.current.firstAllBlockId,
    });
  }, []);

  useEffect(() => {
    const wasActive = wasActiveRef.current;
    wasActiveRef.current = isActive;
    // 贴底切离时自动收窄；停在历史中段时保留窗口避免丢返回位置。
    if (
      wasActive &&
      !isActive &&
      isPinnedRef.current &&
      latestRef.current.effectiveCount > MESSAGE_STREAM_INITIAL_WINDOW_BLOCKS
    ) {
      collapseToInitialWindow();
    }
  }, [collapseToInitialWindow, isActive, isPinnedRef]);

  const expandEarlierWindow = useCallback((): boolean => {
    const latest = latestRef.current;
    if (latest.hiddenBlockCount === 0) {
      return false;
    }
    const nextCount = expandMessageStreamWindow(
      latest.effectiveCount,
      latest.totalBlocks,
      MESSAGE_STREAM_EXPAND_STEP_BLOCKS,
    );
    const node = scrollRef.current;
    if (node && !pendingReturnScrollRef.current) {
      anchorRef.current = {
        sessionId: latest.sessionId,
        prevScrollHeight: node.scrollHeight,
        prevScrollTop: node.scrollTop,
        prevFirstBlockId: latest.firstVisibleBlockId,
      };
    }
    latestRef.current = {
      ...latest,
      effectiveCount: nextCount,
      hiddenBlockCount: Math.max(0, latest.totalBlocks - nextCount),
    };
    setWindowState({
      sessionId: latest.sessionId,
      count: nextCount,
      firstBlockId: latest.firstAllBlockId,
    });
    return true;
  }, [pendingReturnScrollRef, scrollRef]);

  const handleWindowScroll = useCallback(
    (node: HTMLDivElement) => {
      if (!isActive) {
        return;
      }
      const latest = latestRef.current;
      if (
        latest.hiddenBlockCount > 0 &&
        !pendingReturnScrollRef.current &&
        node.clientHeight > 0 &&
        node.scrollTop <= MESSAGE_STREAM_PREPEND_TRIGGER_PX
      ) {
        expandEarlierWindow();
        return;
      }
      if (
        isPinnedRef.current &&
        latest.effectiveCount > MESSAGE_STREAM_COLLAPSE_THRESHOLD_BLOCKS &&
        !hasNonCollapsedSelection()
      ) {
        collapseToInitialWindow();
      }
    },
    [
      collapseToInitialWindow,
      expandEarlierWindow,
      isActive,
      isPinnedRef,
      pendingReturnScrollRef,
    ],
  );

  return {
    visibleBlocks,
    hiddenBlockCount,
    expandEarlierWindow,
    handleWindowScroll,
  };
}
