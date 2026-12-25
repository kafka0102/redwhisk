import { PIN_TO_BOTTOM_THRESHOLD_PX } from "./scroll-nav";

export interface ScrollContainerMetrics {
  scrollHeight: number;
  clientHeight: number;
  scrollTop: number;
}

export interface OffsetRestoreInput {
  offset: number;
  scrollHeight: number;
  clientHeight: number;
}

export interface OffsetRestoreResult {
  maxScrollTop: number;
  effectiveScrollTop: number;
  isPinned: boolean;
  isSatisfied: boolean;
}

/** 一次性读取滚动容器几何属性，避免写后重读触发同步回流。 */
export function readScrollContainerMetrics(
  node: HTMLElement,
): ScrollContainerMetrics {
  return {
    scrollHeight: node.scrollHeight,
    clientHeight: node.clientHeight,
    scrollTop: node.scrollTop,
  };
}

/** 基于预读几何指标计算偏移恢复后的目标位置与贴底/完成状态。 */
export function computeOffsetRestoreResult({
  offset,
  scrollHeight,
  clientHeight,
}: OffsetRestoreInput): OffsetRestoreResult {
  const maxScrollTop = Math.max(0, scrollHeight - clientHeight);
  const effectiveScrollTop = Math.min(Math.max(0, offset), maxScrollTop);
  const isPinned =
    scrollHeight - effectiveScrollTop - clientHeight <=
    PIN_TO_BOTTOM_THRESHOLD_PX;
  return {
    maxScrollTop,
    effectiveScrollTop,
    isPinned,
    isSatisfied: effectiveScrollTop >= offset,
  };
}
