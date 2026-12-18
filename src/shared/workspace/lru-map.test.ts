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
});
