import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCommandMock = vi.fn();

vi.mock("./command-client", () => ({
  invokeCommand: (...args: unknown[]) => invokeCommandMock(...args),
}));

import {
  createChildIssue,
  decideWorkflowPlanRevision,
  dispatchWorkflowDirective,
  listChildIssues,
  listWorkflowPlanRevisions,
} from "./workflow-directive-commands";

describe("workflow-directive-commands", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
  });

  it("dispatches workflow directives and manages plan revisions", async () => {
    const dispatched = {
      event: { id: 1 },
      sessionId: 11,
      targetMemberId: 2,
      targetMemberName: "开发",
      origin: "user",
      directiveRoundsUsed: 1,
    };
    invokeCommandMock.mockResolvedValueOnce(dispatched);
    expect(
      await dispatchWorkflowDirective({
        runId: 10,
        targetMemberId: 2,
        prompt: "@开发 请补充单测",
      }),
    ).toEqual(dispatched);
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "dispatch_workflow_directive",
      {
        input: {
          runId: 10,
          targetMemberId: 2,
          prompt: "@开发 请补充单测",
        },
      },
    );

    const revisionList = { revisions: [{ id: 5, runId: 10 }] };
    invokeCommandMock.mockResolvedValueOnce(revisionList);
    expect(await listWorkflowPlanRevisions({ runId: 10 })).toEqual(
      revisionList,
    );
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "list_workflow_plan_revisions",
      { input: { runId: 10 } },
    );

    const decided = { revision: { id: 5, status: "applied" }, run: { id: 10 } };
    invokeCommandMock.mockResolvedValueOnce(decided);
    expect(
      await decideWorkflowPlanRevision({
        revisionId: 5,
        approve: true,
        reason: "ok",
      }),
    ).toEqual(decided);
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "decide_workflow_plan_revision",
      {
        input: {
          revisionId: 5,
          approve: true,
          reason: "ok",
        },
      },
    );
  });

  it("lists and creates child issues", async () => {
    const listed = { issues: [{ id: 101, parentIssueId: 42, stage: 0 }] };
    invokeCommandMock.mockResolvedValueOnce(listed);
    expect(await listChildIssues({ projectId: 1, parentIssueId: 42 })).toEqual(
      listed,
    );
    expect(invokeCommandMock).toHaveBeenCalledWith("list_child_issues", {
      input: { projectId: 1, parentIssueId: 42 },
    });

    const created = {
      id: 102,
      number: 102,
      projectId: 1,
      title: "子任务",
      description: "详情",
      status: "backlog",
      createdAt: 1000,
      updatedAt: 1000,
      statusChangedAt: 1000,
      parentIssueId: 42,
      stage: 1,
    };
    invokeCommandMock.mockResolvedValueOnce(created);
    const createInput = {
      projectId: 1,
      parentIssueId: 42,
      title: "子任务",
      description: "详情",
      stage: 1,
      attachments: [],
      labelIds: [],
    };
    expect(await createChildIssue(createInput)).toEqual(created);
    expect(invokeCommandMock).toHaveBeenCalledWith("create_child_issue", {
      input: createInput,
    });
  });
});
