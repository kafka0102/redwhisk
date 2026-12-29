import { describe, expect, it } from "vitest";

import {
  createWorkflowDirectiveCompletedIntent,
  createWorkflowInteractiveTurnCompletedIntent,
  createWorkflowPlanRevisionNotificationIntent,
  createWorkflowRunNotificationIntent,
  getWorkflowRunNotificationToastId,
  isWorkflowProgressDismissalEvent,
  parseDirectiveRoundFromWorkflowNodeId,
  type WorkflowRunNotificationCopy,
} from "./workflow-run-notification-rules";
import type { WorkflowProgressEvent } from "../../../shared/commands/workflow-run-commands";

const TEST_COPY: WorkflowRunNotificationCopy = {
  completedTitle: (projectName) => `${projectName} workflow completed`,
  completedBody: (runId) => `Run #${runId} finished and is ready for review.`,
  waitingTitle: (projectName) => `${projectName} workflow needs confirmation`,
  waitingBody: (runId) =>
    `Run #${runId} needs human intervention or confirmation.`,
  failedTitle: (projectName) => `${projectName} workflow failed`,
  failedBody: (runId) => `Run #${runId} failed. Check node details.`,
  interactiveWaitingTitle: (projectName) =>
    `${projectName} waiting for reply or confirmation`,
  interactiveWaitingBody: (nodeName) =>
    `Node "${nodeName}" finished its turn. Review and reply or advance.`,
  planRevisionTitle: (projectName) =>
    `${projectName} plan revision pending approval`,
  planRevisionBody: (runId) =>
    `Run #${runId} proposed a plan revision. Please review and decide.`,
  planRevisionBodyByMember: (memberName, runId) =>
    `${memberName} proposed a plan revision for run #${runId}. Please review and decide.`,
  directiveCompletedTitle: (projectName) =>
    `${projectName} directive completed`,
  directiveCompletedBody: (runId) =>
    `A directive in run #${runId} has finished.`,
  directiveCompletedBodyByMember: (memberName, runId) =>
    `${memberName} finished a directive in run #${runId}.`,
  fallbackProjectName: "Current project",
};

function makeProgressEvent(
  override: Partial<WorkflowProgressEvent> &
    Pick<WorkflowProgressEvent, "eventType">,
): WorkflowProgressEvent {
  return {
    seq: 10,
    runId: 12,
    issueId: 42,
    projectId: 1,
    nodeId: "plan",
    attempt: 2,
    reworkCount: 0,
    payload: null,
    createdAt: 1_780_638_000_000,
    ...override,
  };
}

describe("createWorkflowRunNotificationIntent", () => {
  it("getWorkflowRunNotificationToastId 按 runId 生成稳定 toastId", () => {
    expect(getWorkflowRunNotificationToastId(12)).toBe("workflow-run:12");
  });

  it("completed 映射为 normal 级通知且包含 key、toastId、title、body、durationMs", () => {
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
      toastId: "workflow-run:12",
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
      toastId: "workflow-run:13",
      title: "RedWhisk workflow needs confirmation",
      body: "Run #13 needs human intervention or confirmation.",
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
      toastId: "workflow-run:14",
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

describe("小队工作流通知规则", () => {
  it("parseDirectiveRoundFromWorkflowNodeId 仅解析合法 directive round nodeId", () => {
    expect(
      parseDirectiveRoundFromWorkflowNodeId("run:12:directive:5:round:3"),
    ).toBe(3);
    expect(
      parseDirectiveRoundFromWorkflowNodeId("run:1:directive:2:round:0"),
    ).toBe(0);
    for (const invalid of [
      null,
      "",
      "run:12:node:n1:attempt:1",
      "run:12:member:5:round:3",
      "run:abc:directive:5:round:3",
      "run:12:directive:5:round:abc",
      "run:12:directive:5:round:3:extra",
    ]) {
      expect(parseDirectiveRoundFromWorkflowNodeId(invalid)).toBeNull();
    }
  });

  it("createWorkflowInteractiveTurnCompletedIntent 生成 normal 意图并回退空白 projectName", () => {
    expect(
      createWorkflowInteractiveTurnCompletedIntent(
        {
          runId: 12,
          sessionId: 501,
          turnKey: "turn-1",
          nodeName: "需求澄清",
        },
        { copy: TEST_COPY, projectName: "RedWhisk" },
      ),
    ).toEqual({
      key: "workflow-interactive:12:501:turn-1",
      toastId: "workflow-run:12",
      title: "RedWhisk waiting for reply or confirmation",
      body: 'Node "需求澄清" finished its turn. Review and reply or advance.',
      level: "normal",
      durationMs: 300_000,
    });

    expect(
      createWorkflowInteractiveTurnCompletedIntent(
        {
          runId: 12,
          sessionId: 501,
          turnKey: 9,
          nodeName: "方案确认",
        },
        { copy: TEST_COPY, projectName: "   " },
      ),
    ).toMatchObject({
      key: "workflow-interactive:12:501:9",
      title: "Current project waiting for reply or confirmation",
    });
  });

  it("createWorkflowPlanRevisionNotificationIntent 处理成员名、revisionId 回退与非目标事件", () => {
    expect(
      createWorkflowPlanRevisionNotificationIntent(
        makeProgressEvent({
          eventType: "plan_revision_proposed",
          seq: 10,
          payload: { revisionId: 77, proposedByName: "  架构师  " },
        }),
        { copy: TEST_COPY, projectName: "RedWhisk" },
      ),
    ).toEqual({
      key: "workflow-plan-revision:12:77",
      toastId: "workflow-run:12",
      title: "RedWhisk plan revision pending approval",
      body: "架构师 proposed a plan revision for run #12. Please review and decide.",
      level: "urgent",
      durationMs: 300_000,
    });

    for (const payload of [
      null,
      [],
      "invalid",
      { revisionId: Number.NaN, proposedByName: "   " },
      { revisionId: "77", proposedByName: 123 },
    ]) {
      expect(
        createWorkflowPlanRevisionNotificationIntent(
          makeProgressEvent({
            eventType: "plan_revision_proposed",
            seq: 21,
            payload,
          }),
          { copy: TEST_COPY, projectName: "" },
        ),
      ).toEqual({
        key: "workflow-plan-revision:12:21",
        toastId: "workflow-run:12",
        title: "Current project plan revision pending approval",
        body: "Run #12 proposed a plan revision. Please review and decide.",
        level: "urgent",
        durationMs: 300_000,
      });
    }

    expect(
      createWorkflowPlanRevisionNotificationIntent(
        makeProgressEvent({ eventType: "plan_revision_applied" }),
        { copy: TEST_COPY, projectName: "RedWhisk" },
      ),
    ).toBeNull();
  });

  it("createWorkflowDirectiveCompletedIntent 处理成员名、round 回退与非目标事件", () => {
    expect(
      createWorkflowDirectiveCompletedIntent(
        makeProgressEvent({
          eventType: "directive_completed",
          attempt: 2,
          payload: { round: 4, memberName: "  开发者  " },
        }),
        { copy: TEST_COPY, projectName: "RedWhisk" },
      ),
    ).toEqual({
      key: "workflow-directive-completed:12:4",
      toastId: "workflow-run:12",
      title: "RedWhisk directive completed",
      body: "开发者 finished a directive in run #12.",
      level: "normal",
      durationMs: 300_000,
    });

    for (const payload of [
      null,
      [],
      { round: Number.POSITIVE_INFINITY, memberName: "   " },
      { round: "4", memberName: 99 },
    ]) {
      expect(
        createWorkflowDirectiveCompletedIntent(
          makeProgressEvent({
            eventType: "directive_completed",
            attempt: 3,
            payload,
          }),
          { copy: TEST_COPY, projectName: "  " },
        ),
      ).toEqual({
        key: "workflow-directive-completed:12:3",
        toastId: "workflow-run:12",
        title: "Current project directive completed",
        body: "A directive in run #12 has finished.",
        level: "normal",
        durationMs: 300_000,
      });
    }

    expect(
      createWorkflowDirectiveCompletedIntent(
        makeProgressEvent({ eventType: "directive_dispatched" }),
        { copy: TEST_COPY, projectName: "RedWhisk" },
      ),
    ).toBeNull();
  });

  it("isWorkflowProgressDismissalEvent 仅命中四类撤回事件", () => {
    for (const evt of [
      "plan_revision_applied",
      "plan_revision_rejected",
      "user_steer",
      "directive_dispatched",
    ] as const) {
      expect(isWorkflowProgressDismissalEvent(evt)).toBe(true);
    }
    for (const evt of [
      "plan_revision_proposed",
      "directive_completed",
      "node_started",
      "node_succeeded",
      "rework",
      "child_stage_advanced",
      "run_started",
    ] as const) {
      expect(isWorkflowProgressDismissalEvent(evt)).toBe(false);
    }
  });
});
