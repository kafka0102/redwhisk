/**
 * 将条目写入 Map 并移动到迭代顺序末尾（最新访问位）。
 *
 * 利用 JS `Map` 保留插入序的特性实现 O(1) LRU 更新，无需额外双向链表。
 */
export function touchLruEntry<K, V>(map: Map<K, V>, key: K, value: V): void {
  map.delete(key);
  map.set(key, value);
}

/**
 * 当 Map 条目数超过 `maxEntries` 时，从最旧到最新淘汰未受保护的条目。
 *
 * 跳过 `isProtected(key, value)` 返回 `true` 的条目；若剩余全部条目均受保护，
 * 则提前停止而不越界删除，保证正在展示或在途使用的资源不被驱逐。
 */
export function evictLruEntries<K, V>(
  map: Map<K, V>,
  maxEntries: number,
  isProtected: (key: K, value: V) => boolean,
  onEvict?: (key: K, value: V) => void,
): void {
  if (!Number.isFinite(maxEntries)) {
    return;
  }
  const limit = Math.max(0, maxEntries);
  if (map.size <= limit) {
    return;
  }
  let evicted: Array<[K, V]> | undefined;
  for (const [key, value] of map) {
    if (map.size <= limit) {
      break;
    }
    if (isProtected(key, value)) {
      continue;
    }
    map.delete(key);
    if (onEvict) {
      evicted ??= [];
      evicted.push([key, value]);
    }
  }
  if (!onEvict) {
    return;
  }
  if (!evicted) {
    return;
  }
  for (const [key, value] of evicted) {
    onEvict(key, value);
  }
}
