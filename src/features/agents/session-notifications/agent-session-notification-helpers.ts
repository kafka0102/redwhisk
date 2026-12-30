import type { WorkflowRunStatus } from "../../../shared/commands/workflow-run-commands";
import type { useI18n } from "../../../shared/i18n/i18n";
import {
  evictLruEntries,
  touchLruEntry,
} from "../../../shared/workspace/lru-map";
import { readAgentTimeline } from "../agent-session-commands";
import type { AgentSessionListItem } from "../agent-session-commands";
import type {
  AgentTimelineItem,
  TimelineHistoryItem,
} from "../agent-stream-types";
import type { AgentSessionNotificationIntent } from "./agent-session-notification-rules";
import type { AgentSessionNotificationTransport } from "./agent-session-notification-transport";
import { createAgentSessionStatusNotificationIntent } from "./session-monitor-rules";
import type { TuiSessionNotificationCopy } from "./tui-session-notification-rules";
import type { WorkflowRunNotificationCopy } from "./workflow-run-notification-rules";

export const MAX_NOTIFIED_KEYS = 500;
export const MAX_TRACKED_WORKFLOW_RUNS = 500;

export interface WorkflowRunTrackingState {
  lastStatusByRunId: Map<number, WorkflowRunStatus>;
  seenRunIds: Set<number>;
  deliverySeqByRunId: Map<number, number>;
}

/** 刷新指定 runId 在 3 个跟踪容器中的 LRU 顺序（仅更新已存在项）。 */
export function touchTrackedWorkflowRun(
  state: WorkflowRunTrackingState,
  runId: number,
): void {
  state.seenRunIds.delete(runId);
  state.seenRunIds.add(runId);
  const status = state.lastStatusByRunId.get(runId);
  if (status !== undefined) {
    touchLruEntry(state.lastStatusByRunId, runId, status);
  }
  const seq = state.deliverySeqByRunId.get(runId);
  if (seq !== undefined) {
    touchLruEntry(state.deliverySeqByRunId, runId, seq);
  }
}

/** 裁剪 workflow run 跟踪容器至上限，并保护当前活跃与正在处理的 runId。 */
export function pruneTrackedWorkflowRuns(
  state: WorkflowRunTrackingState,
  activeRunIds: ReadonlySet<number>,
  maxSize: number = MAX_TRACKED_WORKFLOW_RUNS,
  protectedRunId?: number,
): void {
  const isProtected = (runId: number) =>
    runId === protectedRunId || activeRunIds.has(runId);
  if (state.seenRunIds.size > maxSize) {
    for (const runId of state.seenRunIds) {
      if (state.seenRunIds.size <= maxSize) {
        break;
      }
      if (isProtected(runId)) {
        continue;
      }
      state.seenRunIds.delete(runId);
      state.lastStatusByRunId.delete(runId);
      state.deliverySeqByRunId.delete(runId);
    }
  }
  evictLruEntries(state.lastStatusByRunId, maxSize, isProtected);
  evictLruEntries(state.deliverySeqByRunId, maxSize, isProtected);
}

/**
 * 将已通知键记入有界 FIFO 集合；若键已存在返回 `false`，否则写入并按上限淘汰最旧键。
 */
export function recordNotifiedKey(
  set: Set<string>,
  key: string,
  maxSize: number = MAX_NOTIFIED_KEYS,
): boolean {
  if (set.has(key)) {
    return false;
  }
  set.add(key);
  if (set.size > maxSize) {
    for (const oldest of set) {
      set.delete(oldest);
      if (set.size <= maxSize) {
        break;
      }
    }
  }
  return true;
}

export function createWorkflowRunNotificationCopy(
  t: ReturnType<typeof useI18n>["t"],
): WorkflowRunNotificationCopy {
  return {
    completedTitle: (projectName) =>
      t("agentsFeature.workflowRun.notifyCompletedTitle", { projectName }),
    completedBody: (runId) =>
      t("agentsFeature.workflowRun.notifyCompletedBody", { runId }),
    waitingTitle: (projectName) =>
      t("agentsFeature.workflowRun.notifyWaitingTitle", { projectName }),
    waitingBody: (runId) =>
      t("agentsFeature.workflowRun.notifyWaitingBody", { runId }),
    failedTitle: (projectName) =>
      t("agentsFeature.workflowRun.notifyFailedTitle", { projectName }),
    failedBody: (runId) =>
      t("agentsFeature.workflowRun.notifyFailedBody", { runId }),
    interactiveWaitingTitle: (projectName) =>
      t("agentsFeature.workflowRun.notifyInteractiveWaitingTitle", {
        projectName,
      }),
    interactiveWaitingBody: (nodeName) =>
      t("agentsFeature.workflowRun.notifyInteractiveWaitingBody", { nodeName }),
    planRevisionTitle: (projectName) =>
      t("agentsFeature.workflowRun.notifyPlanRevisionTitle", { projectName }),
    planRevisionBody: (runId) =>
      t("agentsFeature.workflowRun.notifyPlanRevisionBody", { runId }),
    planRevisionBodyByMember: (memberName, runId) =>
      t("agentsFeature.workflowRun.notifyPlanRevisionBodyByMember", {
        memberName,
        runId,
      }),
    directiveCompletedTitle: (projectName) =>
      t("agentsFeature.workflowRun.notifyDirectiveCompletedTitle", {
        projectName,
      }),
    directiveCompletedBody: (runId) =>
      t("agentsFeature.workflowRun.notifyDirectiveCompletedBody", { runId }),
    directiveCompletedBodyByMember: (memberName, runId) =>
      t("agentsFeature.workflowRun.notifyDirectiveCompletedBodyByMember", {
        memberName,
        runId,
      }),
    fallbackProjectName: t(
      "agentsFeature.workflowRun.notifyFallbackProjectName",
    ),
  };
}

export function createTuiSessionNotificationCopy(
  t: ReturnType<typeof useI18n>["t"],
): TuiSessionNotificationCopy {
  return {
    attentionRequestedTitle: (projectName) =>
      t("agentNotifications.tuiAttentionRequested.title", { projectName }),
    attentionRequestedBody: (projectName, issueNumber) =>
      issueNumber == null
        ? t("agentNotifications.tuiAttentionRequested.body", { projectName })
        : t("agentNotifications.tuiAttentionRequested.bodyWithIssue", {
            projectName,
            issueNumber,
          }),
    turnCompletedTitle: (projectName) =>
      t("agentNotifications.tuiTurnCompleted.title", { projectName }),
    turnCompletedBody: (projectName, issueNumber) =>
      issueNumber == null
        ? t("agentNotifications.tuiTurnCompleted.body", { projectName })
        : t("agentNotifications.tuiTurnCompleted.bodyWithIssue", {
            projectName,
            issueNumber,
          }),
  };
}

export interface DeliveryGuard {
  shouldDeliver: () => boolean;
  suppressInApp: () => boolean;
}

export const DEFAULT_DELIVERY_GUARD: DeliveryGuard = {
  shouldDeliver: () => true,
  suppressInApp: () => false,
};

export async function deliverNotification(
  intent: AgentSessionNotificationIntent,
  transport: AgentSessionNotificationTransport,
  guard: DeliveryGuard,
): Promise<void> {
  let windowFocused: boolean;
  try {
    windowFocused = await transport.isWindowFocused();
  } catch {
    windowFocused = true;
  }

  if (!guard.shouldDeliver()) {
    return;
  }

  if (windowFocused) {
    if (!guard.suppressInApp()) {
      transport.showInAppNotification(intent);
    }
    return;
  }

  await Promise.allSettled([
    transport.requestAttention(intent.level),
    transport.sendSystemNotification(intent),
  ]);
}

function timelineItemOf(
  entry: TimelineHistoryItem | AgentTimelineItem,
): AgentTimelineItem {
  return "item" in entry ? entry.item : entry;
}

export async function deliverSessionStatusNotification({
  messages,
  projectId,
  projectName,
  session,
  transport,
}: {
  messages: ReturnType<typeof useI18n>["messages"];
  projectId: number;
  projectName: string;
  session: AgentSessionListItem;
  transport: AgentSessionNotificationTransport;
}): Promise<void> {
  let timelineItems: AgentTimelineItem[];

  try {
    const timeline = await readAgentTimeline({
      projectId,
      sessionId: session.sessionId,
    });
    timelineItems = timeline.items.map(timelineItemOf);
  } catch {
    timelineItems = [];
  }

  const intent = createAgentSessionStatusNotificationIntent(
    session,
    timelineItems,
    {
      copy: messages.agentNotifications,
      projectName,
    },
  );

  if (!intent) {
    return;
  }

  const closedAndFocused =
    session.status === "closed" && (await transport.isWindowFocused());
  if (closedAndFocused) {
    return;
  }

  await deliverNotification(intent, transport, DEFAULT_DELIVERY_GUARD);
}
