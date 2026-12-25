// 消息流反向分页渲染窗口的纯常量与切片算法（零估算高度）。

export const MESSAGE_STREAM_INITIAL_WINDOW_BLOCKS = 48;
export const MESSAGE_STREAM_EXPAND_STEP_BLOCKS = 40;
export const MESSAGE_STREAM_PREPEND_TRIGGER_PX = 240;
export const MESSAGE_STREAM_COLLAPSE_THRESHOLD_BLOCKS = 96;

export interface MessageStreamWindowSlice<T> {
  visibleBlocks: readonly T[];
  startIndex: number;
  hiddenBlockCount: number;
}

/** 按尾部窗口大小切片渲染块，返回可见块、起始下标与隐藏块数量。 */
export function sliceMessageStreamWindow<T>(
  blocks: readonly T[],
  windowBlockCount: number,
): MessageStreamWindowSlice<T> {
  const normalizedCount = Math.max(0, windowBlockCount);
  const startIndex = Math.max(0, blocks.length - normalizedCount);
  return {
    visibleBlocks: startIndex === 0 ? blocks : blocks.slice(startIndex),
    startIndex,
    hiddenBlockCount: startIndex,
  };
}

/** 前向扩展渲染窗口容量，上限为总块数。 */
export function expandMessageStreamWindow(
  currentCount: number,
  totalBlocks: number,
  step: number = MESSAGE_STREAM_EXPAND_STEP_BLOCKS,
): number {
  const safeTotal = Math.max(0, totalBlocks);
  const safeCurrent = Math.max(0, currentCount);
  return Math.min(safeTotal, safeCurrent + Math.max(0, step));
}
