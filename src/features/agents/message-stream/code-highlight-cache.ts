// 代码块语法高亮结果的有界 LRU 缓存。

import { touchLruEntry } from "../../../shared/workspace/lru-map";

export const CODE_HIGHLIGHT_CACHE_MAX_ENTRIES = 200;
export const CODE_HIGHLIGHT_CACHE_MAX_CHARS = 2_000_000;
/** 非流式超长代码块延后至单帧 rAF 异步高亮的字符阈值。 */
export const DEFERRED_HIGHLIGHT_CHAR_THRESHOLD = 2_000;

const cache = new Map<string, string | null>();
let totalChars = 0;

function entryCharCost(value: string | null): number {
  return value === null ? 0 : value.length;
}

/** 读取已缓存的高亮 HTML；`undefined` 表示未命中，`null` 表示已缓存失败结果。 */
export function getCachedHighlight(
  cacheKey: string,
): string | null | undefined {
  const value = cache.get(cacheKey);
  if (value === undefined) {
    return undefined;
  }
  touchLruEntry(cache, cacheKey, value);
  return value;
}

/** 写入高亮结果并按条数与字符预算淘汰最旧条目；单条超总预算时跳过缓存。 */
export function setCachedHighlight(
  cacheKey: string,
  html: string | null,
): void {
  const nextChars = entryCharCost(html);
  if (nextChars > CODE_HIGHLIGHT_CACHE_MAX_CHARS) {
    return;
  }
  const existing = cache.get(cacheKey);
  if (existing !== undefined) {
    totalChars -= entryCharCost(existing);
  }
  touchLruEntry(cache, cacheKey, html);
  totalChars += nextChars;

  for (const [oldestKey, oldestValue] of cache) {
    if (
      cache.size <= CODE_HIGHLIGHT_CACHE_MAX_ENTRIES &&
      totalChars <= CODE_HIGHLIGHT_CACHE_MAX_CHARS
    ) {
      break;
    }
    cache.delete(oldestKey);
    totalChars -= entryCharCost(oldestValue);
  }
}

/** 仅供测试清理模块级高亮缓存单例。 */
export function clearCodeHighlightCacheForTest(): void {
  cache.clear();
  totalChars = 0;
}
