// 向上分页插入历史条目时的滚动位置锚定 Hook。
//
// `.agents-message-stream__scroll` 显式设置了 `overflow-anchor: none`，
// 必须在触发加载前记录滚动高度与顶偏移并在 `useLayoutEffect` 中按高度差补偿。

import { useLayoutEffect, useMemo, useRef, type RefObject } from "react";

import { markProgrammaticScroll } from "../session-pane/programmatic-scroll-guard";
import type { MessageStreamEntry } from "./message-stream-types";

interface PrependAnchor {
  prevScrollHeight: number;
  prevScrollTop: number;
  prevFirstId: string | null;
}

interface UsePrependScrollAnchorArgs {
  scrollRef: RefObject<HTMLDivElement | null>;
  isPinnedRef: RefObject<boolean>;
  entries: readonly MessageStreamEntry[];
  isLoadingEarlier: boolean;
  onLoadEarlier?: () => void;
  rememberScrollPosition: (node: HTMLDivElement) => void;
  measureNav: () => void;
}

export function usePrependScrollAnchor({
  scrollRef,
  isPinnedRef,
  entries,
  isLoadingEarlier,
  onLoadEarlier,
  rememberScrollPosition,
  measureNav,
}: UsePrependScrollAnchorArgs): (() => void) | undefined {
  const anchorRef = useRef<PrependAnchor | null>(null);
  const firstEntryId = entries[0]?.id ?? null;

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    if (!anchor) {
      return;
    }
    if (firstEntryId !== anchor.prevFirstId) {
      const node = scrollRef.current;
      anchorRef.current = null;
      if (node) {
        const delta = node.scrollHeight - anchor.prevScrollHeight;
        markProgrammaticScroll(node);
        node.scrollTop = Math.max(0, anchor.prevScrollTop + delta);
        rememberScrollPosition(node);
        measureNav();
      }
      return;
    }
    if (!isLoadingEarlier) {
      anchorRef.current = null;
    }
  }, [
    entries.length,
    firstEntryId,
    isLoadingEarlier,
    measureNav,
    rememberScrollPosition,
    scrollRef,
  ]);

  return useMemo(() => {
    if (!onLoadEarlier) {
      return undefined;
    }
    return () => {
      const node = scrollRef.current;
      if (node) {
        anchorRef.current = {
          prevScrollHeight: node.scrollHeight,
          prevScrollTop: node.scrollTop,
          prevFirstId: entries[0]?.id ?? null,
        };
        isPinnedRef.current = false;
      }
      onLoadEarlier();
    };
  }, [entries, isPinnedRef, onLoadEarlier, scrollRef]);
}
