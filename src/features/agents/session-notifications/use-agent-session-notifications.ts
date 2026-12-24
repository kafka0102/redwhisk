import { useEffect, useRef } from "react";

import { playNotificationSound } from "../../../shared/audio/notification-sound";
import {
  WORKFLOW_RUN_UPDATED_EVENT,
  type WorkflowRunStatus,
  type WorkflowRunUpdatedEvent,
} from "../../../shared/commands/workflow-run-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import { useTauriEvent } from "../../../shared/tauri-event/use-tauri-event";
import { readAgentTimeline } from "../agent-session-commands";
import type { AgentSessionListItem } from "../agent-session-commands";
import type {
  AgentStreamEventEnvelope,
  AgentTimelineItem,
  TimelineHistoryItem,
} from "../agent-stream-types";
import { AGENT_SESSION_STREAM_EVENT } from "../message-stream/agent-stream-events";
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

export function useAgentSessionNotifications({
  projects,
  sessions,
  workflowRuns,
  activeWorkflowRunId,
  transport = agentSessionNotificationTransport,
}: UseAgentSessionNotificationsArgs): void {
  const { messages, notificationReminder, t } = useI18n();
  const notifiedKeysRef = useRef<Set<string>>(new Set());
  const lastWorkflowStatusByRunIdRef = useRef<Map<number, WorkflowRunStatus>>(
    new Map(),
  );
  const seenWorkflowRunIdsRef = useRef<Set<number>>(new Set());
  const workflowDeliverySeqByRunIdRef = useRef<Map<number, number>>(new Map());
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

  const bumpWorkflowDeliverySeq = (runId: number): number => {
    const next = (workflowDeliverySeqByRunIdRef.current.get(runId) ?? 0) + 1;
    workflowDeliverySeqByRunIdRef.current.set(runId, next);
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
    for (const run of workflowRuns) {
      const alreadySeen = seenWorkflowRunIdsRef.current.has(run.id);
      seenWorkflowRunIdsRef.current.add(run.id);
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
        lastWorkflowStatusByRunIdRef.current.set(run.id, run.status);
      }
    }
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

  useTauriEvent<AgentStreamEventEnvelope>(
    AGENT_SESSION_STREAM_EVENT,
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
      // [notify] 诊断：流式通知事件（turn_completed/turn_failed/permission_requested）。
      if (notifiedKeysRef.current.has(intent.key)) {
        console.info(
          `[notify] stream 重复跳过 type=${envelope.event.type} key=${intent.key}`,
        );
        return;
      }

      notifiedKeysRef.current.add(intent.key);
      console.info(
        `[notify] stream 命中 type=${envelope.event.type} key=${intent.key}`,
      );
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
      seenWorkflowRunIdsRef.current.add(event.runId);
      const projectName = projectsByIdRef.current.get(event.projectId) ?? "";
      const intent = createWorkflowRunNotificationIntent(event, {
        copy: createWorkflowRunNotificationCopy(tRef.current),
        projectName,
      });
      if (!intent) {
        bumpWorkflowDeliverySeq(event.runId);
        lastWorkflowStatusByRunIdRef.current.delete(event.runId);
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
      lastWorkflowStatusByRunIdRef.current.set(event.runId, event.status);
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

      // [notify] 诊断：打印所有 running 切出转换；若落到 stopped 等未覆盖状态，
      // 命中门控=false 会被静默跳过（当前只认 closed/crashed）。
      if (previousStatus === "running" && session.status !== "running") {
        const matched =
          session.status === "closed" || session.status === "crashed";
        console.info(
          `[notify] status 转换 session=${session.sessionId} running->${session.status} 命中门控=${matched}`,
        );
      }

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
    // [notify] 诊断：窗口聚焦时只走应用内 toast，不发系统通知（无声）；离开窗口才发系统通知+声音。
    console.info(
      `[notify] deliver key=${intent.key} level=${intent.level} windowFocused=${windowFocused}`,
    );
  } catch (error) {
    console.info("[notify] deliver 异常，回落 in-app toast", error);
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
    // [notify] 诊断：状态规则未生成通知意图。
    console.info(
      `[notify] status intent 为空 session=${session.sessionId} status=${session.status}`,
    );
    return;
  }

  const closedAndFocused =
    session.status === "closed" && (await transport.isWindowFocused());
  if (closedAndFocused) {
    // [notify] 诊断：closed 且窗口聚焦，按设计跳过通知。
    console.info(
      `[notify] status closed 且窗口聚焦，跳过 session=${session.sessionId}`,
    );
    return;
  }

  await deliverNotification(intent, transport, DEFAULT_DELIVERY_GUARD);
}
