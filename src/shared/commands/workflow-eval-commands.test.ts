import { beforeEach, describe, expect, it, vi } from "vitest";

import { invokeCommand } from "./command-client";
import {
  applyRunEvalRecommendation,
  generateRetroReport,
  getWorkflowRunTelemetryAndEval,
  launchRetroDeepDiveSession,
  launchRunManualRetro,
  listRetroReports,
  previewRunEvalRecommendation,
  recalculateWorkflowRunEval,
} from "./workflow-eval-commands";

vi.mock("./command-client", () => ({
  invokeCommand: vi.fn(),
}));

const invokeCommandMock = vi.mocked(invokeCommand);

describe("workflow-eval-commands", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
  });

  it("透传五个 RunEval / Retro 命令名与 input 结构", async () => {
    invokeCommandMock.mockResolvedValue({} as never);

    await getWorkflowRunTelemetryAndEval({ runId: 12 });
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "get_workflow_run_telemetry_and_eval",
      { input: { runId: 12 } },
    );

    await previewRunEvalRecommendation({
      evalId: 71,
      recommendationId: "rec-1",
      anchorId: "anchor:handoff",
      instructionText: "append note",
    });
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "preview_run_eval_recommendation",
      {
        input: {
          evalId: 71,
          recommendationId: "rec-1",
          anchorId: "anchor:handoff",
          instructionText: "append note",
        },
      },
    );

    await applyRunEvalRecommendation({
      evalId: 71,
      recommendationId: "rec-1",
      anchorId: "anchor:execution",
      instructionText: "verify",
    });
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "apply_run_eval_recommendation",
      {
        input: {
          evalId: 71,
          recommendationId: "rec-1",
          anchorId: "anchor:execution",
          instructionText: "verify",
        },
      },
    );

    await recalculateWorkflowRunEval({ runId: 12 });
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "recalculate_workflow_run_eval",
      { input: { runId: 12 } },
    );

    await generateRetroReport({
      projectId: 1,
      workflowDefinitionId: 5,
      runId: 12,
    });
    expect(invokeCommandMock).toHaveBeenCalledWith("generate_retro_report", {
      input: { projectId: 1, workflowDefinitionId: 5, runId: 12 },
    });

    await listRetroReports({
      projectId: 1,
      workflowDefinitionId: 5,
      runId: null,
      limit: 10,
    });
    expect(invokeCommandMock).toHaveBeenCalledWith("list_retro_reports", {
      input: {
        projectId: 1,
        workflowDefinitionId: 5,
        runId: null,
        limit: 10,
      },
    });

    await launchRetroDeepDiveSession({
      reportId: 301,
      agentProfileId: 9,
    });
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "launch_retro_deep_dive_session",
      { input: { reportId: 301, agentProfileId: 9 } },
    );

    await launchRunManualRetro({
      runId: 12,
      targetNodeId: "nd-dev",
      targetSessionId: 701,
      forceNewSession: false,
    });
    expect(invokeCommandMock).toHaveBeenCalledWith("launch_run_manual_retro", {
      input: {
        runId: 12,
        targetNodeId: "nd-dev",
        targetSessionId: 701,
        forceNewSession: false,
      },
    });
  });

  it("命令返回拒绝时原样向上透传错误", async () => {
    invokeCommandMock.mockRejectedValueOnce(new Error("boom"));
    await expect(getWorkflowRunTelemetryAndEval({ runId: 99 })).rejects.toThrow(
      "boom",
    );
  });
});
