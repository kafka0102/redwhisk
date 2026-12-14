import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCommandMock = vi.fn();

vi.mock("./command-client", () => ({
  invokeCommand: (...args: unknown[]) => invokeCommandMock(...args),
}));

import {
  WORKFLOW_NODE_UPDATED_EVENT,
  WORKFLOW_PROGRESS_EVENT,
  WORKFLOW_RUN_UPDATED_EVENT,
  cancelWorkflowRun,
  completeWorkflowInteractiveNode,
  decideWorkflowGate,
  getWorkflowRun,
  listWorkflowRunEvents,
  listWorkflowRuns,
  promoteSessionToWorkflow,
  startWorkflowRun,
  steerWorkflowRunNode,
} from "./workflow-run-commands";

describe("workflow-run-commands", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
  });

  it("invokes start, list, get, and list_events workflow run commands", async () => {
    const detail = { run: { id: 12, status: "running" }, nodes: [] };
    invokeCommandMock.mockResolvedValueOnce(detail);
    expect(
      await startWorkflowRun({
        projectId: 1,
        issueId: 10,
        workflowId: 2,
        workspaceMode: "worktree",
        skippedNodeIds: ["n3"],
      }),
    ).toEqual(detail);
    expect(invokeCommandMock).toHaveBeenCalledWith("start_workflow_run", {
      input: {
        projectId: 1,
        issueId: 10,
        workflowId: 2,
        workspaceMode: "worktree",
        skippedNodeIds: ["n3"],
      },
    });

    const listResp = { runs: [detail] };
    invokeCommandMock.mockResolvedValueOnce(listResp);
    expect(await listWorkflowRuns({ projectId: 1 })).toEqual(listResp);
    expect(invokeCommandMock).toHaveBeenCalledWith("list_workflow_runs", {
      input: { projectId: 1 },
    });

    invokeCommandMock.mockResolvedValueOnce(listResp);
    await listWorkflowRuns();
    expect(invokeCommandMock).toHaveBeenCalledWith("list_workflow_runs", {
      input: {},
    });

    invokeCommandMock.mockResolvedValueOnce(detail);
    expect(await getWorkflowRun({ runId: 12 })).toEqual(detail);
    expect(invokeCommandMock).toHaveBeenCalledWith("get_workflow_run", {
      input: { runId: 12 },
    });

    const eventsResp = { events: [{ seq: 1, eventType: "run_started" }] };
    invokeCommandMock.mockResolvedValueOnce(eventsResp);
    expect(
      await listWorkflowRunEvents({ runId: 12, afterSeq: 0, limit: 50 }),
    ).toEqual(eventsResp);
    expect(invokeCommandMock).toHaveBeenCalledWith("list_workflow_run_events", {
      input: { runId: 12, afterSeq: 0, limit: 50 },
    });
  });

  it("invokes interactive completion, gate decision, cancel, and promote commands", async () => {
    const detail = { run: { id: 12, status: "running" }, nodes: [] };
    invokeCommandMock.mockResolvedValueOnce(detail);
    expect(
      await completeWorkflowInteractiveNode({
        runId: 12,
        nodeId: "n0",
        summary: "Plan ready",
      }),
    ).toEqual(detail);
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "complete_workflow_interactive_node",
      {
        input: { runId: 12, nodeId: "n0", summary: "Plan ready" },
      },
    );

    invokeCommandMock.mockResolvedValueOnce(detail);
    await decideWorkflowGate({
      runId: 12,
      action: "reject_to",
      targetNodeId: "n0",
      reason: "Needs fixes",
    });
    expect(invokeCommandMock).toHaveBeenCalledWith("decide_workflow_gate", {
      input: {
        runId: 12,
        action: "reject_to",
        targetNodeId: "n0",
        reason: "Needs fixes",
      },
    });

    invokeCommandMock.mockResolvedValueOnce(detail);
    await cancelWorkflowRun({ runId: 12, reason: "Aborted" });
    expect(invokeCommandMock).toHaveBeenCalledWith("cancel_workflow_run", {
      input: { runId: 12, reason: "Aborted" },
    });

    invokeCommandMock.mockResolvedValueOnce(detail);
    await promoteSessionToWorkflow({
      projectId: 1,
      sourceSessionId: 44,
      newIssueTitle: "Follow-up task",
    });
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "promote_session_to_workflow",
      {
        input: {
          projectId: 1,
          sourceSessionId: 44,
          newIssueTitle: "Follow-up task",
        },
      },
    );
  });

  it("invokes steerWorkflowRunNode with default and explicit attachments", async () => {
    const steerResp = {
      event: {
        seq: 9,
        runId: 12,
        issueId: 10,
        projectId: 1,
        nodeId: "n0",
        eventType: "user_steer" as const,
        attempt: 1,
        reworkCount: 0,
        payload: { message: "Check tests", deliveryMode: "steered" },
        createdAt: 123456,
      },
      deliveryMode: "steered" as const,
    };
    invokeCommandMock.mockResolvedValueOnce(steerResp);
    expect(
      await steerWorkflowRunNode({
        runId: 12,
        nodeId: "n0",
        message: "Check tests",
      }),
    ).toEqual(steerResp);
    expect(invokeCommandMock).toHaveBeenCalledWith("steer_workflow_run_node", {
      input: {
        runId: 12,
        nodeId: "n0",
        message: "Check tests",
        attachments: [],
      },
    });

    const attachments = [
      {
        path: "/tmp/img.png",
        displayName: "img.png",
        kind: "image" as const,
      },
    ];
    invokeCommandMock.mockResolvedValueOnce({
      ...steerResp,
      deliveryMode: "sent",
    });
    await steerWorkflowRunNode({
      runId: 12,
      nodeId: "n0",
      message: "Attach file",
      attachments,
    });
    expect(invokeCommandMock).toHaveBeenCalledWith("steer_workflow_run_node", {
      input: {
        runId: 12,
        nodeId: "n0",
        message: "Attach file",
        attachments,
      },
    });
  });

  it("exports stable workflow event name constants matching Rust contract", () => {
    expect(WORKFLOW_RUN_UPDATED_EVENT).toBe("workflow-run-updated");
    expect(WORKFLOW_NODE_UPDATED_EVENT).toBe("workflow-node-updated");
    expect(WORKFLOW_PROGRESS_EVENT).toBe("workflow-progress-event");
  });

  it("propagates rejected CommandError from backend", async () => {
    invokeCommandMock.mockRejectedValueOnce({
      code: "AGENT_PROFILE_VALIDATION_FAILED",
      message: "Workflow run was not found.",
      reason: "workflowRunNotFound",
    });
    await expect(getWorkflowRun({ runId: 999 })).rejects.toMatchObject({
      code: "AGENT_PROFILE_VALIDATION_FAILED",
      reason: "workflowRunNotFound",
    });
  });
});
