import { describe, expect, it } from "vitest";

import {
  createWorkflowRunNotificationIntent,
  type WorkflowRunNotificationCopy,
} from "./workflow-run-notification-rules";

const TEST_COPY: WorkflowRunNotificationCopy = {
  completedTitle: (projectName) => `${projectName} workflow completed`,
  completedBody: (runId) => `Run #${runId} finished and is ready for review.`,
  waitingTitle: (projectName) => `${projectName} workflow needs approval`,
  waitingBody: (runId) =>
    `Run #${runId} is waiting for human approval or confirmation.`,
  failedTitle: (projectName) => `${projectName} workflow failed`,
  failedBody: (runId) => `Run #${runId} failed. Check node details.`,
  fallbackProjectName: "Current project",
};

describe("createWorkflowRunNotificationIntent", () => {
  it("completed 映射为 normal 级通知且包含 key、title、body、durationMs", () => {
    const intent = createWorkflowRunNotificationIntent(
      {
        projectId: 1,
        issueId: 42,
        runId: 12,
        status: "completed",
        activeNodeId: null,
        anchorSessionId: 101,
      },
      { copy: TEST_COPY, projectName: "RedWhisk" },
    );

    expect(intent).toEqual({
      key: "workflow-run:12:completed",
      title: "RedWhisk workflow completed",
      body: "Run #12 finished and is ready for review.",
      level: "normal",
      durationMs: 300_000,
    });
  });

  it("waiting_approval 映射为 urgent 级通知", () => {
    const intent = createWorkflowRunNotificationIntent(
      {
        projectId: 1,
        issueId: 42,
        runId: 13,
        status: "waiting_approval",
        activeNodeId: "gate",
        anchorSessionId: null,
      },
      { copy: TEST_COPY, projectName: "RedWhisk" },
    );

    expect(intent).toEqual({
      key: "workflow-run:13:waiting_approval",
      title: "RedWhisk workflow needs approval",
      body: "Run #13 is waiting for human approval or confirmation.",
      level: "urgent",
      durationMs: 300_000,
    });
  });

  it("failed 映射为 urgent 级通知", () => {
    const intent = createWorkflowRunNotificationIntent(
      {
        projectId: 1,
        issueId: 42,
        runId: 14,
        status: "failed",
        activeNodeId: "impl",
        anchorSessionId: 101,
      },
      { copy: TEST_COPY, projectName: "RedWhisk" },
    );

    expect(intent).toEqual({
      key: "workflow-run:14:failed",
      title: "RedWhisk workflow failed",
      body: "Run #14 failed. Check node details.",
      level: "urgent",
      durationMs: 300_000,
    });
  });

  it("running 与 cancelled 返回 null", () => {
    for (const status of ["running", "cancelled"] as const) {
      const intent = createWorkflowRunNotificationIntent(
        {
          projectId: 1,
          issueId: 42,
          runId: 15,
          status,
          activeNodeId: null,
          anchorSessionId: null,
        },
        { copy: TEST_COPY, projectName: "RedWhisk" },
      );
      expect(intent).toBeNull();
    }
  });

  it("projectName 缺省或全空白时回退到 fallbackProjectName", () => {
    for (const projectName of ["", "   "]) {
      const intent = createWorkflowRunNotificationIntent(
        {
          projectId: 9,
          issueId: 42,
          runId: 16,
          status: "completed",
          activeNodeId: null,
          anchorSessionId: null,
        },
        { copy: TEST_COPY, projectName },
      );
      expect(intent?.title).toBe("Current project workflow completed");
    }
  });
});
