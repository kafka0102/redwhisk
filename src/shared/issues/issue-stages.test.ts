import { describe, expect, it } from "vitest";

import {
  assertNever,
  DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
  getEnabledStages,
  getIssueStageLabel,
  ISSUE_STAGE_ORDER,
  ISSUE_STAGE_RANK,
  ISSUE_STAGES,
  isTerminalIssueStatus,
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
    expect(ISSUE_STAGE_ORDER).toEqual([
      "planning",
      "backlog",
      "running",
      "review",
      "blocked",
      "completed",
      "cancelled",
    ]);
    expect(ISSUE_STAGE_ORDER.map((stage) => ISSUE_STAGE_RANK[stage])).toEqual([
      0, 1, 2, 3, 4, 5, 6,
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

  it("getIssueStageLabel 映射全部 7 阶段，isTerminalIssueStatus 仅匹配 completed 与 cancelled", () => {
    const dict: Record<string, string> = {
      "issues.planning": "Planning",
      "issues.backlog": "Backlog",
      "issues.inProgress": "In Progress",
      "issues.review": "Review",
      "issues.blocked": "Blocked",
      "issues.done": "Done",
      "issues.cancelled": "Cancelled",
    };
    const t = (key: string) => dict[key] ?? key;

    expect(
      ISSUE_STAGE_ORDER.map((stage) => getIssueStageLabel(stage, t)),
    ).toEqual([
      "Planning",
      "Backlog",
      "In Progress",
      "Review",
      "Blocked",
      "Done",
      "Cancelled",
    ]);

    expect(isTerminalIssueStatus("completed")).toBe(true);
    expect(isTerminalIssueStatus("cancelled")).toBe(true);
    expect(isTerminalIssueStatus("planning")).toBe(false);
    expect(isTerminalIssueStatus("backlog")).toBe(false);
    expect(isTerminalIssueStatus("running")).toBe(false);
    expect(isTerminalIssueStatus("review")).toBe(false);
    expect(isTerminalIssueStatus("blocked")).toBe(false);
    expect(isTerminalIssueStatus(null)).toBe(false);
    expect(isTerminalIssueStatus(undefined)).toBe(false);

    expect(() => assertNever("unexpected_stage" as never)).toThrow(
      "Unhandled issue stage: unexpected_stage",
    );
  });
});
