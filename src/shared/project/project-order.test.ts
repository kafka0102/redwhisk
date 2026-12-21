import { describe, expect, it } from "vitest";
import {
  mergeProjectPreservingOrder,
  orderProjectsForAllScope,
  partitionProjectsForAllScope,
  sortProjectsByPriority,
  sortProjectsForManagement,
  type ProjectOrderCandidate,
} from "./project-order";

function makeProject(
  overrides: Partial<ProjectOrderCandidate> &
    Pick<ProjectOrderCandidate, "id" | "name">,
): ProjectOrderCandidate {
  return {
    createdAt: 0,
    pinnedAt: null,
    lastIssueActivityAt: null,
    hiddenInAll: false,
    ...overrides,
  };
}

describe("sortProjectsByPriority", () => {
  it("第 1 级：置顶项目排在未置顶项目之前，即使次级排序键全部有利于未置顶项目", () => {
    const unpinnedBetterSecondary = makeProject({
      id: 1,
      name: "alpha",
      pinnedAt: null,
      lastIssueActivityAt: 9999,
      createdAt: 9999,
    });
    const pinnedWorseSecondary = makeProject({
      id: 2,
      name: "zeta",
      pinnedAt: 100,
      lastIssueActivityAt: 10,
      createdAt: 10,
    });
    const pinnedAtZero = makeProject({
      id: 3,
      name: "omega",
      pinnedAt: 0,
      lastIssueActivityAt: 5,
      createdAt: 5,
    });

    const sorted = sortProjectsByPriority([
      unpinnedBetterSecondary,
      pinnedAtZero,
      pinnedWorseSecondary,
    ]);

    expect(sorted.map((item) => item.id)).toEqual([2, 3, 1]);
  });

  it("第 2 级：同为置顶项目时按 pinnedAt 降序排列，即使次级键刻意反向", () => {
    const earlierPinned = makeProject({
      id: 1,
      name: "alpha",
      pinnedAt: 100,
      lastIssueActivityAt: 9999,
      createdAt: 9999,
    });
    const laterPinned = makeProject({
      id: 2,
      name: "zeta",
      pinnedAt: 200,
      lastIssueActivityAt: 10,
      createdAt: 10,
    });

    const sorted = sortProjectsByPriority([earlierPinned, laterPinned]);

    expect(sorted.map((item) => item.id)).toEqual([2, 1]);
  });

  it("第 2 级置顶时间相同时继续按第 3 级有效活动时间戳降序", () => {
    const pinnedOlderActivity = makeProject({
      id: 1,
      name: "alpha",
      pinnedAt: 200,
      lastIssueActivityAt: 100,
      createdAt: 9999,
    });
    const pinnedNewerActivity = makeProject({
      id: 2,
      name: "zeta",
      pinnedAt: 200,
      lastIssueActivityAt: 500,
      createdAt: 10,
    });

    const sorted = sortProjectsByPriority([
      pinnedOlderActivity,
      pinnedNewerActivity,
    ]);

    expect(sorted.map((item) => item.id)).toEqual([2, 1]);
  });

  it("第 3 级：按有效活动时间戳 lastIssueActivityAt ?? createdAt ?? 0 降序排列，即使 createdAt 与 name 刻意反向", () => {
    const lowerActivityHigherCreated = makeProject({
      id: 1,
      name: "alpha",
      pinnedAt: null,
      lastIssueActivityAt: 300,
      createdAt: 9999,
    });
    const higherActivityLowerCreated = makeProject({
      id: 2,
      name: "zeta",
      pinnedAt: null,
      lastIssueActivityAt: 500,
      createdAt: 10,
    });
    const fallbackCreatedHigherThanActivity = makeProject({
      id: 3,
      name: "middle",
      pinnedAt: null,
      lastIssueActivityAt: null,
      createdAt: 400,
    });
    const missingBothTimestamps = makeProject({
      id: 4,
      name: "aaa",
      pinnedAt: null,
      lastIssueActivityAt: undefined,
      createdAt: undefined,
    });

    const sorted = sortProjectsByPriority([
      missingBothTimestamps,
      lowerActivityHigherCreated,
      fallbackCreatedHigherThanActivity,
      higherActivityLowerCreated,
    ]);

    expect(sorted.map((item) => item.id)).toEqual([2, 3, 1, 4]);
  });

  it("第 4 级：有效活动时间戳相同时按 createdAt ?? 0 降序排列，即使 name 刻意反向", () => {
    const olderCreatedBetterName = makeProject({
      id: 1,
      name: "alpha",
      pinnedAt: null,
      lastIssueActivityAt: 500,
      createdAt: 100,
    });
    const newerCreatedWorseName = makeProject({
      id: 2,
      name: "zeta",
      pinnedAt: null,
      lastIssueActivityAt: 500,
      createdAt: 400,
    });
    const missingCreatedBestName = makeProject({
      id: 3,
      name: "aaa",
      pinnedAt: null,
      lastIssueActivityAt: 500,
      createdAt: undefined,
    });

    const sorted = sortProjectsByPriority([
      missingCreatedBestName,
      olderCreatedBetterName,
      newerCreatedWorseName,
    ]);

    expect(sorted.map((item) => item.id)).toEqual([2, 1, 3]);
  });

  it("第 5 级：前四级全部相同时按 name 升序排列且不修改原数组", () => {
    const beta = makeProject({
      id: 1,
      name: "beta",
      pinnedAt: null,
      lastIssueActivityAt: 500,
      createdAt: 100,
    });
    const alpha = makeProject({
      id: 2,
      name: "alpha",
      pinnedAt: null,
      lastIssueActivityAt: 500,
      createdAt: 100,
    });
    const input = [beta, alpha];

    const sorted = sortProjectsByPriority(input);

    expect(sorted.map((item) => item.id)).toEqual([2, 1]);
    expect(input.map((item) => item.id)).toEqual([1, 2]);
  });

  it("第 6 级：前四级与 name 完全相同时按 id 升序兜底", () => {
    const higherId = makeProject({
      id: 20,
      name: "same-name",
      pinnedAt: null,
      lastIssueActivityAt: 500,
      createdAt: 100,
    });
    const lowerId = makeProject({
      id: 3,
      name: "same-name",
      pinnedAt: null,
      lastIssueActivityAt: 500,
      createdAt: 100,
    });
    const middleId = makeProject({
      id: 10,
      name: "same-name",
      pinnedAt: null,
      lastIssueActivityAt: 500,
      createdAt: 100,
    });

    const sorted = sortProjectsByPriority([higherId, lowerId, middleId]);

    expect(sorted.map((item) => item.id)).toEqual([3, 10, 20]);
  });
});

describe("sortProjectsForManagement", () => {
  it("先按进入时的隐藏快照将未隐藏项排前、隐藏项排后（含已置顶隐藏项），各区内按优先级排序", () => {
    const visibleUnpinned = makeProject({
      id: 1,
      name: "visible-unpinned",
      pinnedAt: null,
      lastIssueActivityAt: 100,
      hiddenInAll: false,
    });
    const hiddenPinned = makeProject({
      id: 2,
      name: "hidden-pinned",
      pinnedAt: 9999,
      lastIssueActivityAt: 9999,
      hiddenInAll: true,
    });
    const visiblePinned = makeProject({
      id: 3,
      name: "visible-pinned",
      pinnedAt: 50,
      lastIssueActivityAt: 10,
      hiddenInAll: true, // 会话内刚切为隐藏，但进入快照未隐藏，应仍留前区
    });
    const hiddenUnpinned = makeProject({
      id: 4,
      name: "hidden-unpinned",
      pinnedAt: null,
      lastIssueActivityAt: 5000,
      hiddenInAll: false, // 会话内刚取消隐藏，但进入快照隐藏，应仍留后区
    });

    const hiddenAtEntryIds = new Set<number>([2, 4]);

    const sorted = sortProjectsForManagement(
      [hiddenUnpinned, visibleUnpinned, hiddenPinned, visiblePinned],
      hiddenAtEntryIds,
    );

    expect(sorted.map((item) => item.id)).toEqual([3, 1, 2, 4]);
  });

  it("传入空 Set 时退化为 sortProjectsByPriority", () => {
    const pinned = makeProject({
      id: 1,
      name: "pinned",
      pinnedAt: 100,
      hiddenInAll: true,
    });
    const unpinned = makeProject({
      id: 2,
      name: "unpinned",
      pinnedAt: null,
      lastIssueActivityAt: 500,
    });

    const sorted = sortProjectsForManagement([unpinned, pinned], new Set());

    expect(sorted.map((item) => item.id)).toEqual([1, 2]);
  });
});

describe("mergeProjectPreservingOrder", () => {
  it("替换已存在项目时不把未置顶修改项强塞第 0 位，而是按优先级重排", () => {
    const pinned = makeProject({
      id: 1,
      name: "pinned",
      pinnedAt: 500,
      lastIssueActivityAt: 100,
    });
    const highActivity = makeProject({
      id: 2,
      name: "high",
      pinnedAt: null,
      lastIssueActivityAt: 400,
    });
    const lowActivity = makeProject({
      id: 3,
      name: "low",
      pinnedAt: null,
      lastIssueActivityAt: 100,
    });

    const merged = mergeProjectPreservingOrder(
      [pinned, highActivity, lowActivity],
      {
        ...lowActivity,
        name: "low-renamed",
      },
    );

    expect(merged.map((item) => item.id)).toEqual([1, 2, 3]);
    expect(merged[2]?.name).toBe("low-renamed");
  });

  it("新增不存在项目与修改置顶时间时按优先级插入/重排", () => {
    const pinned = makeProject({
      id: 1,
      name: "pinned",
      pinnedAt: 500,
      lastIssueActivityAt: 100,
    });
    const normal = makeProject({
      id: 2,
      name: "normal",
      pinnedAt: null,
      lastIssueActivityAt: 400,
    });
    const newlyInserted = makeProject({
      id: 4,
      name: "new-middle",
      pinnedAt: null,
      lastIssueActivityAt: 450,
    });

    const afterInsert = mergeProjectPreservingOrder(
      [pinned, normal],
      newlyInserted,
    );
    expect(afterInsert.map((item) => item.id)).toEqual([1, 4, 2]);

    const afterPin = mergeProjectPreservingOrder(afterInsert, {
      ...normal,
      pinnedAt: 600,
    });
    expect(afterPin.map((item) => item.id)).toEqual([2, 1, 4]);
  });
});

describe("partitionProjectsForAllScope & orderProjectsForAllScope", () => {
  it("按非隐藏置顶、非隐藏普通、全局隐藏（隐藏内置顶优先）稳定分桶且不修改原数组", () => {
    const normalHiddenFirst = makeProject({
      id: 1,
      name: "normal-hidden-1",
      pinnedAt: null,
      hiddenInAll: true,
    });
    const normalVisibleFirst = makeProject({
      id: 2,
      name: "normal-visible-1",
      pinnedAt: null,
      hiddenInAll: false,
    });
    const pinnedHiddenFirst = makeProject({
      id: 3,
      name: "pinned-hidden-1",
      pinnedAt: 500,
      hiddenInAll: true,
    });
    const pinnedVisibleFirst = makeProject({
      id: 4,
      name: "pinned-visible-1",
      pinnedAt: 300,
      hiddenInAll: false,
    });
    const normalHiddenSecond = makeProject({
      id: 5,
      name: "normal-hidden-2",
      pinnedAt: null,
      hiddenInAll: true,
    });
    const pinnedHiddenAtZero = makeProject({
      id: 6,
      name: "pinned-hidden-zero",
      pinnedAt: 0,
      hiddenInAll: true,
    });
    const pinnedVisibleAtZero = makeProject({
      id: 7,
      name: "pinned-visible-zero",
      pinnedAt: 0,
      hiddenInAll: false,
    });
    const normalVisibleSecond = makeProject({
      id: 8,
      name: "normal-visible-2",
      pinnedAt: null,
      hiddenInAll: false,
    });

    const input = [
      normalHiddenFirst,
      normalVisibleFirst,
      pinnedHiddenFirst,
      pinnedVisibleFirst,
      normalHiddenSecond,
      pinnedHiddenAtZero,
      pinnedVisibleAtZero,
      normalVisibleSecond,
    ];
    const originalIds = input.map((item) => item.id);

    const buckets = partitionProjectsForAllScope(input);
    expect(buckets.pinned.map((item) => item.id)).toEqual([4, 7]);
    expect(buckets.normal.map((item) => item.id)).toEqual([2, 8]);
    expect(buckets.hidden.map((item) => item.id)).toEqual([3, 6, 1, 5]);
    expect(input.map((item) => item.id)).toEqual(originalIds);

    expect(orderProjectsForAllScope(input).map((item) => item.id)).toEqual([
      4, 7, 2, 8, 3, 6, 1, 5,
    ]);
    expect(input.map((item) => item.id)).toEqual(originalIds);
  });

  it("空数组返回空分桶与空数组", () => {
    expect(partitionProjectsForAllScope([])).toEqual({
      pinned: [],
      normal: [],
      hidden: [],
    });
    expect(orderProjectsForAllScope([])).toEqual([]);
  });
});
