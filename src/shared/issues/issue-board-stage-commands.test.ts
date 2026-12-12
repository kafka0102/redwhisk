import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCommandMock = vi.fn();

vi.mock("../commands/command-client", () => ({
  invokeCommand: (...args: unknown[]) => invokeCommandMock(...args),
}));

import {
  getIssueBoardStageSettings,
  updateIssueBoardStageSettings,
} from "./issue-board-stage-commands";

describe("issue-board-stage-commands", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
  });

  it("调用 get_issue_board_stage_settings 与 update_issue_board_stage_settings 并透传 input", async () => {
    invokeCommandMock
      .mockResolvedValueOnce({
        enablePlanningStage: true,
        enableBlockedStage: true,
        enableCancelledStage: true,
        planningCount: 1,
        blockedCount: 2,
        cancelledCount: 3,
      })
      .mockResolvedValueOnce({
        enablePlanningStage: false,
        enableBlockedStage: true,
        enableCancelledStage: true,
        planningCount: 0,
        blockedCount: 2,
        cancelledCount: 3,
      });

    const loaded = await getIssueBoardStageSettings();
    expect(invokeCommandMock).toHaveBeenNthCalledWith(
      1,
      "get_issue_board_stage_settings",
    );
    expect(loaded.planningCount).toBe(1);

    const input = {
      enablePlanningStage: false,
      enableBlockedStage: true,
      enableCancelledStage: true,
      confirmMigrateToBacklog: true,
    };
    const updated = await updateIssueBoardStageSettings(input);
    expect(invokeCommandMock).toHaveBeenNthCalledWith(
      2,
      "update_issue_board_stage_settings",
      { input },
    );
    expect(updated.enablePlanningStage).toBe(false);
  });
});
