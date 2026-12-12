import { describe, expect, it } from "vitest";

import type { IssueRecord, IssueStatus } from "./issue-commands";
import { toBoardRecord } from "./issue-mirror-fields";
import {
  getIssueStatusLabel,
  issueStatusRank,
} from "./issue-form/issue-description-serializer";
import {
  deriveLaneTotals,
  getIssueStatusFallbackLabel,
  mergeIssues,
  sortIssuesByStatusChangedAtDesc,
} from "./issue-lane-helpers";

function makeIssue(overrides: Partial<IssueRecord>): IssueRecord {
  return {
    id: 1,
    number: 1,
    projectId: 1,
    title: "",
    description: "",
    attachments: [],
    labels: [],
    status: "backlog",
    linkedSessionId: null,
    linkedSessionStatus: null,
    linkedSessionAttention: null,
    linkedSessionLogPath: null,
    linkedSessionLatestOutput: null,
    linkedSessionAgentProfileId: null,
    linkedSessionDisplayMode: null,
    linkedSessionProviderSessionId: null,
    linkedSessionAgentType: null,
    createdAt: 0,
    updatedAt: 0,
    statusChangedAt: 0,
    ...overrides,
  };
}

describe("sortIssuesByStatusChangedAtDesc", () => {
  it("按 statusChangedAt 降序排序", () => {
    const issues = [
      makeIssue({ id: 1, statusChangedAt: 100 }),
      makeIssue({ id: 2, statusChangedAt: 300 }),
      makeIssue({ id: 3, statusChangedAt: 200 }),
    ];
    const sorted = sortIssuesByStatusChangedAtDesc(issues);
    expect(sorted.map((issue) => issue.id)).toEqual([2, 3, 1]);
  });

  it("statusChangedAt 相同时按 createdAt 降序", () => {
    const issues = [
      makeIssue({ id: 1, statusChangedAt: 500, createdAt: 400 }),
      makeIssue({ id: 2, statusChangedAt: 500, createdAt: 600 }),
    ];
    const sorted = sortIssuesByStatusChangedAtDesc(issues);
    expect(sorted.map((issue) => issue.id)).toEqual([2, 1]);
  });

  it("statusChangedAt 与 createdAt 都相同时按 id 降序兜底", () => {
    const issues = [
      makeIssue({ id: 1, statusChangedAt: 500, createdAt: 600 }),
      makeIssue({ id: 2, statusChangedAt: 500, createdAt: 600 }),
    ];
    const sorted = sortIssuesByStatusChangedAtDesc(issues);
    expect(sorted.map((issue) => issue.id)).toEqual([2, 1]);
  });

  it("返回新数组，不改原数组", () => {
    const issues = [
      makeIssue({ id: 1, statusChangedAt: 100 }),
      makeIssue({ id: 2, statusChangedAt: 300 }),
    ];
    sortIssuesByStatusChangedAtDesc(issues);
    expect(issues.map((issue) => issue.id)).toEqual([1, 2]);
  });
});

describe("mergeIssues", () => {
  it("按 statusChangedAt 降序合并并对重复 id 去重", () => {
    const current = [
      toBoardRecord(makeIssue({ id: 1, statusChangedAt: 100 })),
      toBoardRecord(makeIssue({ id: 2, statusChangedAt: 300 })),
    ];
    const next = [
      makeIssue({ id: 2, statusChangedAt: 300 }),
      makeIssue({ id: 3, statusChangedAt: 200 }),
    ];
    const merged = mergeIssues(current, next);
    expect(merged.map((issue) => issue.id)).toEqual([2, 3, 1]);
  });

  it("跨页合并后整体按 statusChangedAt 降序，交界处不被 id 重排", () => {
    // 已有页 statusChangedAt 100 / 90；新页含 200，应排到最前（非简单 append）。
    const current = [
      toBoardRecord(makeIssue({ id: 1, statusChangedAt: 100 })),
      toBoardRecord(makeIssue({ id: 2, statusChangedAt: 90 })),
    ];
    const next = [makeIssue({ id: 3, statusChangedAt: 200 })];
    const merged = mergeIssues(current, next);
    expect(merged.map((issue) => issue.id)).toEqual([3, 1, 2]);
  });
});

describe("7 阶段辅助映射", () => {
  it("issueStatusRank 按 planning -> cancelled 顺序递增", () => {
    const ordered: IssueStatus[] = [
      "planning",
      "backlog",
      "running",
      "review",
      "blocked",
      "completed",
      "cancelled",
    ];
    expect(ordered.map((status) => issueStatusRank(status))).toEqual([
      0, 1, 2, 3, 4, 5, 6,
    ]);
  });

  it("getIssueStatusFallbackLabel 与 getIssueStatusLabel 保留已有文案并为扩展阶段回退 status key", () => {
    const messages = {
      issues: {
        backlog: "待办",
        inProgress: "进行中",
        review: "待验收",
        done: "已完成",
      },
    } as Parameters<typeof getIssueStatusLabel>[1];

    expect(getIssueStatusFallbackLabel("backlog", messages)).toBe("待办");
    expect(getIssueStatusFallbackLabel("running", messages)).toBe("进行中");
    expect(getIssueStatusFallbackLabel("review", messages)).toBe("待验收");
    expect(getIssueStatusFallbackLabel("completed", messages)).toBe("已完成");
    expect(getIssueStatusLabel("planning", messages)).toBe("planning");
    expect(getIssueStatusLabel("blocked", messages)).toBe("blocked");
    expect(getIssueStatusLabel("cancelled", messages)).toBe("cancelled");
  });

  it("deriveLaneTotals 支持 7 阶段后端计数及前端缺省回落", () => {
    expect(
      deriveLaneTotals(
        {
          planning: 2,
          backlog: 3,
          running: 1,
          review: 4,
          blocked: 5,
          completed: 6,
          cancelled: 7,
        },
        [],
      ),
    ).toEqual({
      planning: 2,
      backlog: 3,
      running: 1,
      review: 4,
      blocked: 5,
      completed: 6,
      cancelled: 7,
    });

    expect(
      deriveLaneTotals(undefined, [
        makeIssue({ id: 1, status: "planning" }),
        makeIssue({ id: 2, status: "blocked" }),
        makeIssue({ id: 3, status: "cancelled" }),
      ]),
    ).toEqual({
      planning: 1,
      backlog: 0,
      running: 0,
      review: 0,
      blocked: 1,
      completed: 0,
      cancelled: 1,
    });
  });
});
