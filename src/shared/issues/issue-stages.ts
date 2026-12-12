import type { IssueBoardStageSettingsRecord } from "./issue-board-stage-commands";

type IssueStageKey =
  | "planning"
  | "backlog"
  | "running"
  | "review"
  | "blocked"
  | "completed"
  | "cancelled";

export interface IssueStageMeta {
  key: IssueStageKey;
  optional: boolean;
  labelKey: string;
}

export const ISSUE_STAGES: readonly IssueStageMeta[] = [
  { key: "planning", optional: true, labelKey: "issues.planning" },
  { key: "backlog", optional: false, labelKey: "issues.backlog" },
  { key: "running", optional: false, labelKey: "issues.inProgress" },
  { key: "review", optional: false, labelKey: "issues.review" },
  { key: "blocked", optional: true, labelKey: "issues.blocked" },
  { key: "completed", optional: false, labelKey: "issues.done" },
  { key: "cancelled", optional: true, labelKey: "issues.cancelled" },
];

export const DEFAULT_ISSUE_BOARD_STAGE_SETTINGS: IssueBoardStageSettingsRecord =
  {
    enablePlanningStage: true,
    enableBlockedStage: true,
    enableCancelledStage: true,
    planningCount: 0,
    blockedCount: 0,
    cancelledCount: 0,
  };

export function getEnabledStages(
  settings: Pick<
    IssueBoardStageSettingsRecord,
    "enablePlanningStage" | "enableBlockedStage" | "enableCancelledStage"
  > = DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
): IssueStageMeta[] {
  return ISSUE_STAGES.filter((stage) => {
    if (stage.key === "planning") {
      return settings.enablePlanningStage;
    }
    if (stage.key === "blocked") {
      return settings.enableBlockedStage;
    }
    if (stage.key === "cancelled") {
      return settings.enableCancelledStage;
    }
    return true;
  });
}
