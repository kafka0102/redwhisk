import type { WorkflowRunUpdatedEvent } from "../../../shared/commands/workflow-run-commands";
import type { AgentSessionNotificationIntent } from "./agent-session-notification-rules";
import { DEFAULT_SESSION_STATUS_NOTIFICATION_DURATION_MS } from "./session-monitor-rules";

export interface WorkflowRunNotificationCopy {
  completedTitle: (projectName: string) => string;
  completedBody: (runId: number) => string;
  waitingTitle: (projectName: string) => string;
  waitingBody: (runId: number) => string;
  failedTitle: (projectName: string) => string;
  failedBody: (runId: number) => string;
  fallbackProjectName: string;
}

export interface WorkflowRunNotificationContext {
  copy: WorkflowRunNotificationCopy;
  projectName: string;
}

/**
 * 将工作流状态更新事件映射为通知意图；running / cancelled 不触发通知。
 */
export function createWorkflowRunNotificationIntent(
  event: WorkflowRunUpdatedEvent,
  context: WorkflowRunNotificationContext,
): AgentSessionNotificationIntent | null {
  const projectName =
    context.projectName.trim() || context.copy.fallbackProjectName;
  const key = `workflow-run:${event.runId}:${event.status}`;

  switch (event.status) {
    case "completed":
      return {
        key,
        title: context.copy.completedTitle(projectName),
        body: context.copy.completedBody(event.runId),
        level: "normal",
        durationMs: DEFAULT_SESSION_STATUS_NOTIFICATION_DURATION_MS,
      };
    case "waiting_approval":
      return {
        key,
        title: context.copy.waitingTitle(projectName),
        body: context.copy.waitingBody(event.runId),
        level: "urgent",
        durationMs: DEFAULT_SESSION_STATUS_NOTIFICATION_DURATION_MS,
      };
    case "failed":
      return {
        key,
        title: context.copy.failedTitle(projectName),
        body: context.copy.failedBody(event.runId),
        level: "urgent",
        durationMs: DEFAULT_SESSION_STATUS_NOTIFICATION_DURATION_MS,
      };
    default:
      return null;
  }
}
