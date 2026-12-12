import type { IssueBoardStageSettingsRecord } from "./issue-board-stage-commands";

export type IssueStageKey =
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

export const ISSUE_STAGE_ORDER: readonly IssueStageKey[] = ISSUE_STAGES.map(
  (stage) => stage.key,
);

export const ISSUE_STAGE_RANK: Record<IssueStageKey, number> = {
  planning: 0,
  backlog: 1,
  running: 2,
  review: 3,
  blocked: 4,
  completed: 5,
  cancelled: 6,
};

const ISSUE_STAGE_LABEL_KEYS: Record<IssueStageKey, string> = {
  planning: "issues.planning",
  backlog: "issues.backlog",
  running: "issues.inProgress",
  review: "issues.review",
  blocked: "issues.blocked",
  completed: "issues.done",
  cancelled: "issues.cancelled",
};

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

export function getIssueStageLabel(
  status: IssueStageKey,
  t: (key: string) => string,
): string {
  return t(ISSUE_STAGE_LABEL_KEYS[status]);
}

export function isTerminalIssueStatus(
  status: IssueStageKey | string | null | undefined,
): boolean {
  return status === "completed" || status === "cancelled";
}

export function assertNever(value: never): never {
  throw new Error(`Unhandled issue stage: ${String(value)}`);
}
