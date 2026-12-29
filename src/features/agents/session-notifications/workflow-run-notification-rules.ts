import type {
  WorkflowProgressEvent,
  WorkflowRunUpdatedEvent,
} from "../../../shared/commands/workflow-run-commands";
import type { AgentSessionNotificationIntent } from "./agent-session-notification-rules";
import { DEFAULT_SESSION_STATUS_NOTIFICATION_DURATION_MS } from "./session-monitor-rules";

export interface WorkflowRunNotificationCopy {
  completedTitle: (projectName: string) => string;
  completedBody: (runId: number) => string;
  waitingTitle: (projectName: string) => string;
  waitingBody: (runId: number) => string;
  failedTitle: (projectName: string) => string;
  failedBody: (runId: number) => string;
  interactiveWaitingTitle: (projectName: string) => string;
  interactiveWaitingBody: (nodeName: string) => string;
  planRevisionTitle: (projectName: string) => string;
  planRevisionBody: (runId: number) => string;
  planRevisionBodyByMember: (memberName: string, runId: number) => string;
  directiveCompletedTitle: (projectName: string) => string;
  directiveCompletedBody: (runId: number) => string;
  directiveCompletedBodyByMember: (memberName: string, runId: number) => string;
  fallbackProjectName: string;
}

export interface WorkflowRunNotificationContext {
  copy: WorkflowRunNotificationCopy;
  projectName: string;
}

export interface WorkflowInteractiveTurnCompletedInput {
  runId: number;
  sessionId: number;
  turnKey: string | number;
  nodeName: string;
}

const DIRECTIVE_NODE_ID_RE = /^run:(\d+):directive:(\d+):round:(\d+)$/;

function resolveProjectName(context: WorkflowRunNotificationContext): string {
  return context.projectName.trim() || context.copy.fallbackProjectName;
}

function asPayloadRecord(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readFiniteNumber(
  record: Record<string, unknown> | null,
  key: string,
): number | null {
  const value = record?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readTrimmedString(
  record: Record<string, unknown> | null,
  key: string,
): string | null {
  const value = record?.[key];
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function getWorkflowRunNotificationToastId(runId: number): string {
  return `workflow-run:${runId}`;
}

/**
 * 从 directive 子会话 `workflowRunNodeId`（`run:<runId>:directive:<memberId>:round:<round>`）中解析 round。
 */
export function parseDirectiveRoundFromWorkflowNodeId(
  workflowRunNodeId: string | null,
): number | null {
  if (!workflowRunNodeId) {
    return null;
  }
  const match = DIRECTIVE_NODE_ID_RE.exec(workflowRunNodeId);
  return match ? Number.parseInt(match[3], 10) : null;
}

/**
 * 将工作流状态更新事件映射为通知意图；running / cancelled 不触发通知。
 */
export function createWorkflowRunNotificationIntent(
  event: WorkflowRunUpdatedEvent,
  context: WorkflowRunNotificationContext,
): AgentSessionNotificationIntent | null {
  const projectName = resolveProjectName(context);
  const key = `workflow-run:${event.runId}:${event.status}`;
  const toastId = getWorkflowRunNotificationToastId(event.runId);

  switch (event.status) {
    case "completed":
      return {
        key,
        toastId,
        title: context.copy.completedTitle(projectName),
        body: context.copy.completedBody(event.runId),
        level: "normal",
        durationMs: DEFAULT_SESSION_STATUS_NOTIFICATION_DURATION_MS,
      };
    case "waiting_approval":
      return {
        key,
        toastId,
        title: context.copy.waitingTitle(projectName),
        body: context.copy.waitingBody(event.runId),
        level: "urgent",
        durationMs: DEFAULT_SESSION_STATUS_NOTIFICATION_DURATION_MS,
      };
    case "failed":
      return {
        key,
        toastId,
        title: context.copy.failedTitle(projectName),
        body: context.copy.failedBody(event.runId),
        level: "urgent",
        durationMs: DEFAULT_SESSION_STATUS_NOTIFICATION_DURATION_MS,
      };
    default:
      return null;
  }
}

/**
 * 将 `interactive` 节点完成一轮回复映射为小队级 normal 通知意图。
 */
export function createWorkflowInteractiveTurnCompletedIntent(
  input: WorkflowInteractiveTurnCompletedInput,
  context: WorkflowRunNotificationContext,
): AgentSessionNotificationIntent {
  const projectName = resolveProjectName(context);
  return {
    key: `workflow-interactive:${input.runId}:${input.sessionId}:${input.turnKey}`,
    toastId: getWorkflowRunNotificationToastId(input.runId),
    title: context.copy.interactiveWaitingTitle(projectName),
    body: context.copy.interactiveWaitingBody(input.nodeName),
    level: "normal",
    durationMs: DEFAULT_SESSION_STATUS_NOTIFICATION_DURATION_MS,
  };
}

/**
 * 仅在 `plan_revision_proposed` 时生成小队级 urgent 通知意图。
 */
export function createWorkflowPlanRevisionNotificationIntent(
  event: WorkflowProgressEvent,
  context: WorkflowRunNotificationContext,
): AgentSessionNotificationIntent | null {
  if (event.eventType !== "plan_revision_proposed") {
    return null;
  }
  const payload = asPayloadRecord(event.payload);
  const revisionId = readFiniteNumber(payload, "revisionId");
  const proposedByName = readTrimmedString(payload, "proposedByName");
  const projectName = resolveProjectName(context);
  return {
    key: `workflow-plan-revision:${event.runId}:${revisionId ?? event.seq}`,
    toastId: getWorkflowRunNotificationToastId(event.runId),
    title: context.copy.planRevisionTitle(projectName),
    body: proposedByName
      ? context.copy.planRevisionBodyByMember(proposedByName, event.runId)
      : context.copy.planRevisionBody(event.runId),
    level: "urgent",
    durationMs: DEFAULT_SESSION_STATUS_NOTIFICATION_DURATION_MS,
  };
}

/**
 * 仅在 `directive_completed` 时生成小队级 normal 通知意图。
 */
export function createWorkflowDirectiveCompletedIntent(
  event: WorkflowProgressEvent,
  context: WorkflowRunNotificationContext,
): AgentSessionNotificationIntent | null {
  if (event.eventType !== "directive_completed") {
    return null;
  }
  const payload = asPayloadRecord(event.payload);
  const round = readFiniteNumber(payload, "round") ?? event.attempt;
  const memberName = readTrimmedString(payload, "memberName");
  const projectName = resolveProjectName(context);
  return {
    key: `workflow-directive-completed:${event.runId}:${round}`,
    toastId: getWorkflowRunNotificationToastId(event.runId),
    title: context.copy.directiveCompletedTitle(projectName),
    body: memberName
      ? context.copy.directiveCompletedBodyByMember(memberName, event.runId)
      : context.copy.directiveCompletedBody(event.runId),
    level: "normal",
    durationMs: DEFAULT_SESSION_STATUS_NOTIFICATION_DURATION_MS,
  };
}

/**
 * 判定进度事件是否应递增 `deliverySeq` 并撤回同 `runId` 的应用内通知 toast。
 */
export function isWorkflowProgressDismissalEvent(
  eventType: WorkflowProgressEvent["eventType"],
): boolean {
  return (
    eventType === "plan_revision_applied" ||
    eventType === "plan_revision_rejected" ||
    eventType === "user_steer" ||
    eventType === "directive_dispatched"
  );
}
