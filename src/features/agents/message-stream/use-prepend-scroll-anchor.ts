// 向上分页插入历史条目与头部滑动窗口裁剪（trim_head）时的滚动位置锚定 Hook。
//
// `.agents-message-stream__scroll` 显式设置了 `overflow-anchor: none`，
// 必须在触发加载前或首条变更时按 `scrollHeight` 差值补偿 `scrollTop` 以保持视口稳定。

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
  isActive?: boolean;
  isLoadingEarlier: boolean;
  onLoadEarlier?: () => void;
  rememberScrollPosition: (node: HTMLDivElement) => void;
  measureNav: () => void;
}

export function usePrependScrollAnchor({
  scrollRef,
  isPinnedRef,
  entries,
  isActive = true,
  isLoadingEarlier,
  onLoadEarlier,
  rememberScrollPosition,
  measureNav,
}: UsePrependScrollAnchorArgs): (() => void) | undefined {
  const anchorRef = useRef<PrependAnchor | null>(null);
  const prevSnapshotRef = useRef<{
    firstId: string | null;
    scrollHeight: number;
  }>({ firstId: entries[0]?.id ?? null, scrollHeight: 0 });
  const firstEntryId = entries[0]?.id ?? null;

  useLayoutEffect(() => {
    if (!isActive) {
      return;
    }
    const node = scrollRef.current;
    const anchor = anchorRef.current;
    if (anchor) {
      if (firstEntryId !== anchor.prevFirstId) {
        anchorRef.current = null;
        if (node) {
          const delta = node.scrollHeight - anchor.prevScrollHeight;
          markProgrammaticScroll(node);
          node.scrollTop = Math.max(0, anchor.prevScrollTop + delta);
          rememberScrollPosition(node);
          measureNav();
        }
      } else if (!isLoadingEarlier) {
        anchorRef.current = null;
      }
    } else if (
      node &&
      prevSnapshotRef.current.firstId !== null &&
      firstEntryId !== null &&
      firstEntryId !== prevSnapshotRef.current.firstId &&
      !isPinnedRef.current
    ) {
      // 非 prepend 触发的首条变更（如 APPEND_HISTORY / EVENT_BATCH 头部裁剪）且高度变化时补偿视口。
      const delta = node.scrollHeight - prevSnapshotRef.current.scrollHeight;
      if (delta < 0) {
        markProgrammaticScroll(node);
        node.scrollTop = Math.max(0, node.scrollTop + delta);
        rememberScrollPosition(node);
        measureNav();
      }
    }

    prevSnapshotRef.current = {
      firstId: firstEntryId,
      scrollHeight: node?.scrollHeight ?? 0,
    };
  }, [
    entries.length,
    firstEntryId,
    isActive,
    isLoadingEarlier,
    isPinnedRef,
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
