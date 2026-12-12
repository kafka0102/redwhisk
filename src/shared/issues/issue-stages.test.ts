import { describe, expect, it } from "vitest";

import {
  DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
  getEnabledStages,
  ISSUE_STAGES,
} from "./issue-stages";

describe("issue-stages", () => {
  it("默认按固定 7 阶段顺序返回全部阶段，并正确标记必选与可选阶段", () => {
    expect(ISSUE_STAGES.map((stage) => stage.key)).toEqual([
      "planning",
      "backlog",
      "running",
      "review",
      "blocked",
      "completed",
      "cancelled",
    ]);
    expect(
      ISSUE_STAGES.filter((stage) => stage.optional).map((stage) => stage.key),
    ).toEqual(["planning", "blocked", "cancelled"]);
    expect(
      ISSUE_STAGES.filter((stage) => !stage.optional).map((stage) => stage.key),
    ).toEqual(["backlog", "running", "review", "completed"]);

    expect(getEnabledStages().map((stage) => stage.key)).toEqual([
      "planning",
      "backlog",
      "running",
      "review",
      "blocked",
      "completed",
      "cancelled",
    ]);
    expect(
      getEnabledStages(DEFAULT_ISSUE_BOARD_STAGE_SETTINGS).map(
        (stage) => stage.key,
      ),
    ).toHaveLength(7);
  });

  it("全部可选阶段关闭时仅返回 4 个必选阶段，且单个开关可独立裁剪", () => {
    expect(
      getEnabledStages({
        enablePlanningStage: false,
        enableBlockedStage: false,
        enableCancelledStage: false,
      }).map((stage) => stage.key),
    ).toEqual(["backlog", "running", "review", "completed"]);

    expect(
      getEnabledStages({
        enablePlanningStage: false,
        enableBlockedStage: true,
        enableCancelledStage: true,
      }).map((stage) => stage.key),
    ).toEqual([
      "backlog",
      "running",
      "review",
      "blocked",
      "completed",
      "cancelled",
    ]);

    expect(
      getEnabledStages({
        enablePlanningStage: true,
        enableBlockedStage: false,
        enableCancelledStage: true,
      }).map((stage) => stage.key),
    ).toEqual([
      "planning",
      "backlog",
      "running",
      "review",
      "completed",
      "cancelled",
    ]);

    expect(
      getEnabledStages({
        enablePlanningStage: true,
        enableBlockedStage: true,
        enableCancelledStage: false,
      }).map((stage) => stage.key),
    ).toEqual([
      "planning",
      "backlog",
      "running",
      "review",
      "blocked",
      "completed",
    ]);
  });
});
