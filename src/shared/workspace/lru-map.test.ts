import { describe, expect, it, vi } from "vitest";

import { evictLruEntries, touchLruEntry } from "./lru-map";

describe("lru-map", () => {
  it("touchLruEntry 将新建和既有键移动到最新访问位", () => {
    const map = new Map<string, number>();

    touchLruEntry(map, "a", 1);
    touchLruEntry(map, "b", 2);
    touchLruEntry(map, "c", 3);
    expect([...map.entries()]).toEqual([
      ["a", 1],
      ["b", 2],
      ["c", 3],
    ]);

    touchLruEntry(map, "a", 10);
    expect([...map.entries()]).toEqual([
      ["b", 2],
      ["c", 3],
      ["a", 10],
    ]);
  });

  it("evictLruEntries 未超过 maxEntries 时不淘汰任何条目也不调用 onEvict", () => {
    const map = new Map<string, number>([
      ["a", 1],
      ["b", 2],
    ]);
    const onEvict = vi.fn();

    evictLruEntries(map, 2, () => false, onEvict);

    expect([...map.keys()]).toEqual(["a", "b"]);
    expect(onEvict).not.toHaveBeenCalled();
  });

  it("evictLruEntries 从最旧向最新淘汰未受保护项直到满足上限", () => {
    const map = new Map<string, number>([
      ["a", 1],
      ["b", 2],
      ["c", 3],
      ["d", 4],
    ]);
    const evicted: Array<[string, number]> = [];

    evictLruEntries(
      map,
      2,
      (key) => key === "a" || key === "c",
      (key, value) => {
        evicted.push([key, value]);
      },
    );

    expect(evicted).toEqual([
      ["b", 2],
      ["d", 4],
    ]);
    expect([...map.entries()]).toEqual([
      ["a", 1],
      ["c", 3],
    ]);
  });

  it("evictLruEntries 全部受保护时停止淘汰且允许省略 onEvict", () => {
    const map = new Map<string, number>([
      ["a", 1],
      ["b", 2],
      ["c", 3],
    ]);

    evictLruEntries(map, 1, () => true);

    expect([...map.keys()]).toEqual(["a", "b", "c"]);
  });

  it("evictLruEntries 在 maxEntries 为 0 或负数时淘汰所有非受保护项", () => {
    const zeroMap = new Map<string, number>([
      ["a", 1],
      ["b", 2],
      ["c", 3],
    ]);
    const zeroEvicted: string[] = [];

    evictLruEntries(
      zeroMap,
      0,
      (key) => key === "b",
      (key) => {
        zeroEvicted.push(key);
      },
    );

    expect(zeroEvicted).toEqual(["a", "c"]);
    expect([...zeroMap.keys()]).toEqual(["b"]);

    const negativeMap = new Map<string, number>([
      ["x", 1],
      ["y", 2],
    ]);
    evictLruEntries(negativeMap, -1, () => false);
    expect([...negativeMap.keys()]).toEqual([]);
  });

  it("evictLruEntries 在 maxEntries 为 NaN、Infinity 或 -Infinity 时早退不淘汰", () => {
    for (const invalidLimit of [Number.NaN, Infinity, -Infinity]) {
      const map = new Map<string, number>([
        ["a", 1],
        ["b", 2],
      ]);
      const onEvict = vi.fn();

      evictLruEntries(map, invalidLimit, () => false, onEvict);

      expect([...map.keys()]).toEqual(["a", "b"]);
      expect(onEvict).not.toHaveBeenCalled();
    }
  });

  it("evictLruEntries 传入 onEvict 且全部受保护时不触发回调", () => {
    const map = new Map<string, number>([
      ["a", 1],
      ["b", 2],
    ]);
    const onEvict = vi.fn();

    evictLruEntries(map, 1, () => true, onEvict);

    expect([...map.keys()]).toEqual(["a", "b"]);
    expect(onEvict).not.toHaveBeenCalled();
  });

  it("evictLruEntries 在 onEvict 向原 map 写回时于循环结束后统一调用且不死循环", () => {
    const map = new Map<string, number>([
      ["a", 1],
      ["b", 2],
      ["c", 3],
    ]);
    const calls: string[] = [];

    evictLruEntries(
      map,
      1,
      () => false,
      (key, value) => {
        calls.push(key);
        map.set(`re-${key}`, value);
      },
    );

    expect(calls).toEqual(["a", "b"]);
    expect([...map.entries()]).toEqual([
      ["c", 3],
      ["re-a", 1],
      ["re-b", 2],
    ]);
  });
});
