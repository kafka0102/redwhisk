import { describe, expect, it } from "vitest";

import { makeSingleWindowProjectItem } from "./single-window-test-fixtures";
import {
  mergeSingleWindowProject,
  toSingleWindowProjectSummary,
} from "./single-window-types";

describe("single-window-types", () => {
  it("toSingleWindowProjectSummary 映射 hiddenInAll、pinnedAt、lastIssueActivityAt 与 createdAt", () => {
    const item = {
      ...makeSingleWindowProjectItem(11, "alpha"),
      hiddenInAll: true,
      pinnedAt: 1_700_000_500_000,
      lastIssueActivityAt: 1_700_000_200_000,
      defaultWorkflowId: 12,
      createdAt: 1_700_000_100_000,
    };

    const summary = toSingleWindowProjectSummary(item);

    expect(summary.hiddenInAll).toBe(true);
    expect(summary.pinnedAt).toBe(1_700_000_500_000);
    expect(summary.lastIssueActivityAt).toBe(1_700_000_200_000);
    expect(summary.defaultWorkflowId).toBe(12);
    expect(summary.createdAt).toBe(1_700_000_100_000);
  });

  it("mergeSingleWindowProject 按优先级保序合并而不将低优先级更新项插到首位", () => {
    const first = toSingleWindowProjectSummary({
      ...makeSingleWindowProjectItem(1, "pinned-project"),
      pinnedAt: 2_000,
      lastIssueActivityAt: 1_000,
      createdAt: 100,
    });
    const second = toSingleWindowProjectSummary({
      ...makeSingleWindowProjectItem(2, "active-project"),
      pinnedAt: null,
      lastIssueActivityAt: 3_000,
      createdAt: 200,
    });
    const third = toSingleWindowProjectSummary({
      ...makeSingleWindowProjectItem(3, "quiet-project"),
      pinnedAt: null,
      lastIssueActivityAt: 1_500,
      createdAt: 300,
    });

    const updatedThird = {
      ...third,
      name: "quiet-project-renamed",
    };

    const merged = mergeSingleWindowProject(
      [first, second, third],
      updatedThird,
    );

    expect(merged.map((project) => project.id)).toEqual([1, 2, 3]);
    expect(merged[2]?.name).toBe("quiet-project-renamed");
  });
});
