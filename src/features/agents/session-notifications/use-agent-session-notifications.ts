import { useEffect, useRef } from "react";

import { playNotificationSound } from "../../../shared/audio/notification-sound";
import {
  WORKFLOW_RUN_UPDATED_EVENT,
  type WorkflowRunStatus,
  type WorkflowRunUpdatedEvent,
} from "../../../shared/commands/workflow-run-commands";
import { useAppPreferences, useI18n } from "../../../shared/i18n/i18n";
import { useTauriEvent } from "../../../shared/tauri-event/use-tauri-event";
import {
  evictLruEntries,
  touchLruEntry,
} from "../../../shared/workspace/lru-map";
import { readAgentTimeline } from "../agent-session-commands";
import type { AgentSessionListItem } from "../agent-session-commands";
import {
  AGENT_SESSION_CONTROL_EVENT,
  type AgentSessionControlEventEnvelope,
} from "../agent-control-events";
import type {
  AgentTimelineItem,
  TimelineHistoryItem,
} from "../agent-stream-types";
import {
  createAgentSessionNotificationIntent,
  type AgentSessionNotificationIntent,
} from "./agent-session-notification-rules";
import {
  agentSessionNotificationTransport,
  type AgentSessionNotificationTransport,
} from "./agent-session-notification-transport";
import { createAgentSessionStatusNotificationIntent } from "./session-monitor-rules";
import {
  createWorkflowRunNotificationIntent,
  getWorkflowRunNotificationToastId,
  type WorkflowRunNotificationCopy,
} from "./workflow-run-notification-rules";

interface AgentSessionNotificationProject {
  id: number;
  name: string;
}

interface SessionNotificationMeta {
  issueNumber: number | null;
  projectName: string;
  sessionKind: AgentSessionListItem["sessionKind"];
}

function createWorkflowRunNotificationCopy(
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
    fallbackProjectName: t(
      "agentsFeature.workflowRun.notifyFallbackProjectName",
    ),
  };
}

export interface WorkflowRunNotificationSnapshot {
  id: number;
  status: WorkflowRunStatus;
}

interface UseAgentSessionNotificationsArgs {
  projects: ReadonlyArray<AgentSessionNotificationProject>;
  sessions: ReadonlyArray<AgentSessionListItem>;
  workflowRuns?: ReadonlyArray<WorkflowRunNotificationSnapshot>;
  activeWorkflowRunId?: number | null;
  transport?: AgentSessionNotificationTransport;
}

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

export function useAgentSessionNotifications({
  projects,
  sessions,
  workflowRuns,
  activeWorkflowRunId,
  transport = agentSessionNotificationTransport,
}: UseAgentSessionNotificationsArgs): void {
  const { messages, t } = useI18n();
  const { notificationReminder } = useAppPreferences();
  const notifiedKeysRef = useRef<Set<string>>(new Set());
  const lastWorkflowStatusByRunIdRef = useRef<Map<number, WorkflowRunStatus>>(
    new Map(),
  );
  const seenWorkflowRunIdsRef = useRef<Set<number>>(new Set());
  const workflowDeliverySeqByRunIdRef = useRef<Map<number, number>>(new Map());
  const activeWorkflowRunIdsRef = useRef<Set<number>>(new Set());
  const activeWorkflowRunIdRef = useRef<number | null>(
    activeWorkflowRunId ?? null,
  );
  const projectsByIdRef = useRef<Map<number, string>>(new Map());
  const sessionStatusByIdRef = useRef<
    Map<number, AgentSessionListItem["status"]>
  >(new Map());
  const sessionMetaByIdRef = useRef<Map<number, SessionNotificationMeta>>(
    new Map(),
  );
  const messagesRef = useRef(messages);
  const notificationReminderRef = useRef(notificationReminder);
  const tRef = useRef(t);

  const getWorkflowTrackingState = (): WorkflowRunTrackingState => ({
    lastStatusByRunId: lastWorkflowStatusByRunIdRef.current,
    seenRunIds: seenWorkflowRunIdsRef.current,
    deliverySeqByRunId: workflowDeliverySeqByRunIdRef.current,
  });

  const bumpWorkflowDeliverySeq = (runId: number): number => {
    const next = (workflowDeliverySeqByRunIdRef.current.get(runId) ?? 0) + 1;
    touchLruEntry(workflowDeliverySeqByRunIdRef.current, runId, next);
    return next;
  };

  useEffect(() => {
    activeWorkflowRunIdRef.current = activeWorkflowRunId ?? null;
    if (activeWorkflowRunId != null) {
      transport.dismissInAppNotification(
        getWorkflowRunNotificationToastId(activeWorkflowRunId),
      );
    }
  }, [activeWorkflowRunId, transport]);

  useEffect(() => {
    if (!workflowRuns) {
      return;
    }
    const trackingState = getWorkflowTrackingState();
    const activeRunIds = new Set<number>();
    for (const run of workflowRuns) {
      activeRunIds.add(run.id);
      const alreadySeen = seenWorkflowRunIdsRef.current.has(run.id);
      touchTrackedWorkflowRun(trackingState, run.id);
      if (run.status === "running" || run.status === "cancelled") {
        if (lastWorkflowStatusByRunIdRef.current.delete(run.id)) {
          bumpWorkflowDeliverySeq(run.id);
          transport.dismissInAppNotification(
            getWorkflowRunNotificationToastId(run.id),
          );
        }
        continue;
      }
      if (!alreadySeen) {
        touchLruEntry(lastWorkflowStatusByRunIdRef.current, run.id, run.status);
      }
    }
    activeWorkflowRunIdsRef.current = activeRunIds;
    pruneTrackedWorkflowRuns(trackingState, activeRunIds);
  }, [transport, workflowRuns]);

  useEffect(() => {
    messagesRef.current = messages;
    notificationReminderRef.current = notificationReminder;
    tRef.current = t;
  }, [messages, notificationReminder, t]);

  useEffect(() => {
    const nextProjectsById = new Map<number, string>();
    for (const project of projects) {
      nextProjectsById.set(project.id, project.name);
    }
    projectsByIdRef.current = nextProjectsById;
  }, [projects]);

  useTauriEvent<AgentSessionControlEventEnvelope>(
    AGENT_SESSION_CONTROL_EVENT,
    (envelope) => {
      const sessionMeta = sessionMetaByIdRef.current.get(envelope.sessionId);
      if (
        sessionMeta?.sessionKind === "workflow_node" &&
        envelope.event.type === "turn_completed"
      ) {
        return;
      }
      const projectName =
        projectsByIdRef.current.get(envelope.projectId) ??
        sessionMeta?.projectName ??
        "";
      const intent = createAgentSessionNotificationIntent(envelope, {
        copy: messagesRef.current.agentNotifications,
        issueNumber: sessionMeta?.issueNumber ?? undefined,
        projectName,
      });
      if (!intent) {
        return;
      }
      if (!recordNotifiedKey(notifiedKeysRef.current, intent.key)) {
        return;
      }
      // 每轮 turn 完成播放一次提示音：声音针对 session，不受窗口聚焦门控，
      // 即使用户盯着窗口也能听到；偏好关闭时静默。
      if (
        envelope.event.type === "turn_completed" &&
        notificationReminderRef.current
      ) {
        playNotificationSound();
      }
      void deliverNotification(intent, transport, DEFAULT_DELIVERY_GUARD);
    },
  );

  useTauriEvent<WorkflowRunUpdatedEvent>(
    WORKFLOW_RUN_UPDATED_EVENT,
    (event) => {
      const trackingState = getWorkflowTrackingState();
      touchTrackedWorkflowRun(trackingState, event.runId);
      const projectName = projectsByIdRef.current.get(event.projectId) ?? "";
      const intent = createWorkflowRunNotificationIntent(event, {
        copy: createWorkflowRunNotificationCopy(tRef.current),
        projectName,
      });
      if (!intent) {
        bumpWorkflowDeliverySeq(event.runId);
        lastWorkflowStatusByRunIdRef.current.delete(event.runId);
        pruneTrackedWorkflowRuns(
          trackingState,
          activeWorkflowRunIdsRef.current,
          MAX_TRACKED_WORKFLOW_RUNS,
          event.runId,
        );
        transport.dismissInAppNotification(
          getWorkflowRunNotificationToastId(event.runId),
        );
        return;
      }
      if (
        lastWorkflowStatusByRunIdRef.current.get(event.runId) === event.status
      ) {
        return;
      }
      const deliverySeq = bumpWorkflowDeliverySeq(event.runId);
      touchLruEntry(
        lastWorkflowStatusByRunIdRef.current,
        event.runId,
        event.status,
      );
      pruneTrackedWorkflowRuns(
        trackingState,
        activeWorkflowRunIdsRef.current,
        MAX_TRACKED_WORKFLOW_RUNS,
        event.runId,
      );
      if (notificationReminderRef.current) {
        playNotificationSound();
      }
      void deliverNotification(intent, transport, {
        shouldDeliver: () =>
          workflowDeliverySeqByRunIdRef.current.get(event.runId) ===
          deliverySeq,
        suppressInApp: () => activeWorkflowRunIdRef.current === event.runId,
      });
    },
  );

  useEffect(() => {
    const nextStatusById = new Map<number, AgentSessionListItem["status"]>();
    const nextSessionMetaById = new Map<number, SessionNotificationMeta>();

    for (const session of sessions) {
      const previousStatus = sessionStatusByIdRef.current.get(
        session.sessionId,
      );
      nextStatusById.set(session.sessionId, session.status);
      nextSessionMetaById.set(session.sessionId, {
        issueNumber: session.issueNumber,
        projectName: session.projectName,
        sessionKind: session.sessionKind,
      });

      const isSuppressedWorkflowClose =
        session.sessionKind === "workflow_node" && session.status === "closed";
      if (
        previousStatus === "running" &&
        (session.status === "closed" || session.status === "crashed") &&
        !isSuppressedWorkflowClose
      ) {
        const projectName =
          projectsByIdRef.current.get(session.projectId) ?? session.projectName;
        void deliverSessionStatusNotification({
          messages: messagesRef.current,
          projectId: session.projectId,
          projectName,
          session,
          transport,
        });
      }
    }

    sessionStatusByIdRef.current = nextStatusById;
    sessionMetaByIdRef.current = nextSessionMetaById;
  }, [sessions, transport]);
}

const DEFAULT_DELIVERY_GUARD: DeliveryGuard = {
  shouldDeliver: () => true,
  suppressInApp: () => false,
};

interface DeliveryGuard {
  shouldDeliver: () => boolean;
  suppressInApp: () => boolean;
}

async function deliverNotification(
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

async function deliverSessionStatusNotification({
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
