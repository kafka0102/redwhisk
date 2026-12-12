import { invokeCommand } from "../commands/command-client";

/** Issue 看板阶段设置变更事件名（与 Rust `ISSUE_BOARD_STAGE_SETTINGS_CHANGED_EVENT` 同步）。 */
export const ISSUE_BOARD_STAGE_SETTINGS_CHANGED_EVENT =
  "issue-board-stage-settings-changed";

export interface IssueBoardStageSettingsRecord {
  enablePlanningStage: boolean;
  enableBlockedStage: boolean;
  enableCancelledStage: boolean;
  planningCount: number;
  blockedCount: number;
  cancelledCount: number;
}

export interface UpdateIssueBoardStageSettingsInput {
  enablePlanningStage: boolean;
  enableBlockedStage: boolean;
  enableCancelledStage: boolean;
  confirmMigrateToBacklog: boolean;
}

/** `issue-board-stage-settings-changed` 事件载荷（与 Rust `IssueBoardStageSettingsChangedEvent` 同步）。 */
export interface IssueBoardStageSettingsChangedEvent {
  settings: IssueBoardStageSettingsRecord;
  migratedIssueCount: number;
  affectedProjectIds: number[];
}

export function getIssueBoardStageSettings(): Promise<IssueBoardStageSettingsRecord> {
  return invokeCommand<IssueBoardStageSettingsRecord>(
    "get_issue_board_stage_settings",
  );
}

export function updateIssueBoardStageSettings(
  input: UpdateIssueBoardStageSettingsInput,
): Promise<IssueBoardStageSettingsRecord> {
  return invokeCommand<IssueBoardStageSettingsRecord>(
    "update_issue_board_stage_settings",
    { input },
  );
}
