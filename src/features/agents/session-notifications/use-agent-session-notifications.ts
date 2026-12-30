import { useEffect, useRef } from "react";

import { playNotificationSound } from "../../../shared/audio/notification-sound";
import {
  WORKFLOW_PROGRESS_EVENT,
  WORKFLOW_RUN_UPDATED_EVENT,
  type WorkflowProgressEvent,
  type WorkflowRunStatus,
  type WorkflowRunUpdatedEvent,
} from "../../../shared/commands/workflow-run-commands";
import { useAppPreferences, useI18n } from "../../../shared/i18n/i18n";
import { useTauriEvent } from "../../../shared/tauri-event/use-tauri-event";
import { touchLruEntry } from "../../../shared/workspace/lru-map";
import type { AgentSessionListItem } from "../agent-session-commands";
import {
  AGENT_SESSION_CONTROL_EVENT,
  type AgentSessionControlEventEnvelope,
} from "../agent-control-events";
import { parseWorkflowRunId } from "../workflow-run/workflow-run-projection";
import {
  createTuiSessionNotificationCopy,
  createWorkflowRunNotificationCopy,
  DEFAULT_DELIVERY_GUARD,
  deliverNotification,
  deliverSessionStatusNotification,
  MAX_TRACKED_WORKFLOW_RUNS,
  pruneTrackedWorkflowRuns,
  recordNotifiedKey,
  touchTrackedWorkflowRun,
  type WorkflowRunTrackingState,
} from "./agent-session-notification-helpers";
import {
  createAgentSessionNotificationIntent,
  type AgentSessionNotificationIntent,
} from "./agent-session-notification-rules";
import {
  agentSessionNotificationTransport,
  type AgentSessionNotificationTransport,
} from "./agent-session-notification-transport";
import {
  collectTuiSessionNotificationIntents,
  type TuiSessionNotificationSnapshot,
} from "./tui-session-notification-rules";
import {
  createWorkflowDirectiveCompletedIntent,
  createWorkflowInteractiveTurnCompletedIntent,
  createWorkflowPlanRevisionNotificationIntent,
  createWorkflowRunNotificationIntent,
  getWorkflowRunNotificationToastId,
  isWorkflowProgressDismissalEvent,
  parseDirectiveRoundFromWorkflowNodeId,
} from "./workflow-run-notification-rules";

export {
  MAX_NOTIFIED_KEYS,
  MAX_TRACKED_WORKFLOW_RUNS,
  pruneTrackedWorkflowRuns,
  recordNotifiedKey,
  touchTrackedWorkflowRun,
  type WorkflowRunTrackingState,
} from "./agent-session-notification-helpers";

interface AgentSessionNotificationProject {
  id: number;
  name: string;
}

interface SessionNotificationMeta {
  issueNumber: number | null;
  projectName: string;
  sessionKind: AgentSessionListItem["sessionKind"];
  workflowRunNodeId: string | null;
  workflowRunId: number | null;
}

interface InteractiveNodeNotificationTarget {
  runId: number;
  nodeName: string;
}

export interface WorkflowRunNotificationNodeSnapshot {
  nodeId: string;
  name: string;
  nodeType: string;
  sessionId: number | null;
}

export interface WorkflowRunNotificationSnapshot {
  id: number;
  status: WorkflowRunStatus;
  activeNodeId?: string | null;
  nodes?: ReadonlyArray<WorkflowRunNotificationNodeSnapshot>;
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
  const { messages, t } = useI18n();
  const { notificationReminder } = useAppPreferences();
  const notifiedKeysRef = useRef<Set<string>>(new Set());
  const lastWorkflowStatusByRunIdRef = useRef<Map<number, WorkflowRunStatus>>(
    new Map(),
  );
  const hasInitializedWorkflowRunsRef = useRef(false);
  const hasInitializedTuiSessionsRef = useRef(false);
  const tuiSessionSnapshotsRef = useRef<
    Map<number, TuiSessionNotificationSnapshot>
  >(new Map());
  const seenWorkflowRunIdsRef = useRef<Set<number>>(new Set());
  const workflowDeliverySeqByRunIdRef = useRef<Map<number, number>>(new Map());
  const activeWorkflowRunIdsRef = useRef<Set<number>>(new Set());
  const workflowInteractiveNodeBySessionIdRef = useRef<
    Map<number, InteractiveNodeNotificationTarget>
  >(new Map());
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

  const dispatchWorkflowIntent = (
    runId: number,
    intent: AgentSessionNotificationIntent,
  ): void => {
    const trackingState = getWorkflowTrackingState();
    touchTrackedWorkflowRun(trackingState, runId);
    const deliverySeq = bumpWorkflowDeliverySeq(runId);
    pruneTrackedWorkflowRuns(
      trackingState,
      activeWorkflowRunIdsRef.current,
      MAX_TRACKED_WORKFLOW_RUNS,
      runId,
    );
    if (notificationReminderRef.current) {
      void playNotificationSound(intent.level);
    }
    void deliverNotification(intent, transport, {
      shouldDeliver: () =>
        workflowDeliverySeqByRunIdRef.current.get(runId) === deliverySeq,
      suppressInApp: () => activeWorkflowRunIdRef.current === runId,
    });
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
    const isInitialBaseline = !hasInitializedWorkflowRunsRef.current;
    hasInitializedWorkflowRunsRef.current = true;
    const activeRunIds = new Set<number>();
    const nextInteractiveBySessionId = new Map<
      number,
      InteractiveNodeNotificationTarget
    >();
    for (const run of workflowRuns) {
      activeRunIds.add(run.id);
      if (run.nodes) {
        for (const node of run.nodes) {
          if (node.nodeType === "interactive" && node.sessionId != null) {
            nextInteractiveBySessionId.set(node.sessionId, {
              runId: run.id,
              nodeName: node.name,
            });
          }
        }
      }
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
      if (isInitialBaseline && !alreadySeen) {
        touchLruEntry(lastWorkflowStatusByRunIdRef.current, run.id, run.status);
      }
    }
    activeWorkflowRunIdsRef.current = activeRunIds;
    workflowInteractiveNodeBySessionIdRef.current = nextInteractiveBySessionId;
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
      const projectName =
        projectsByIdRef.current.get(envelope.projectId) ??
        sessionMeta?.projectName ??
        "";
      if (
        sessionMeta?.sessionKind === "subagent" &&
        sessionMeta.workflowRunId !== null
      ) {
        if (envelope.event.type === "turn_completed") {
          return;
        }
        if (envelope.event.type === "turn_failed") {
          const round = parseDirectiveRoundFromWorkflowNodeId(
            sessionMeta.workflowRunNodeId,
          );
          if (round !== null) {
            recordNotifiedKey(
              notifiedKeysRef.current,
              `workflow-directive-completed:${sessionMeta.workflowRunId}:${round}`,
            );
          }
        }
      }
      if (
        sessionMeta?.sessionKind === "workflow_node" &&
        envelope.event.type === "turn_completed"
      ) {
        const interactiveNode =
          workflowInteractiveNodeBySessionIdRef.current.get(envelope.sessionId);
        if (!interactiveNode) {
          return;
        }
        const intent = createWorkflowInteractiveTurnCompletedIntent(
          {
            runId: interactiveNode.runId,
            sessionId: envelope.sessionId,
            turnKey: envelope.event.turnId ?? envelope.seq,
            nodeName: interactiveNode.nodeName,
          },
          {
            copy: createWorkflowRunNotificationCopy(tRef.current),
            projectName,
          },
        );
        if (!recordNotifiedKey(notifiedKeysRef.current, intent.key)) {
          return;
        }
        dispatchWorkflowIntent(interactiveNode.runId, intent);
        return;
      }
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
      // 有效通知意图按 level 播放提示音：声音针对 session，不受窗口聚焦门控，
      // 即使用户盯着窗口也能听到；偏好关闭时静默。
      if (notificationReminderRef.current) {
        void playNotificationSound(intent.level);
      }
      void deliverNotification(intent, transport, DEFAULT_DELIVERY_GUARD);
    },
  );

  useTauriEvent<WorkflowProgressEvent>(WORKFLOW_PROGRESS_EVENT, (event) => {
    if (isWorkflowProgressDismissalEvent(event.eventType)) {
      bumpWorkflowDeliverySeq(event.runId);
      transport.dismissInAppNotification(
        getWorkflowRunNotificationToastId(event.runId),
      );
      return;
    }
    const context = {
      copy: createWorkflowRunNotificationCopy(tRef.current),
      projectName: projectsByIdRef.current.get(event.projectId) ?? "",
    };
    const intent =
      createWorkflowPlanRevisionNotificationIntent(event, context) ??
      createWorkflowDirectiveCompletedIntent(event, context);
    if (!intent) {
      return;
    }
    if (!recordNotifiedKey(notifiedKeysRef.current, intent.key)) {
      return;
    }
    dispatchWorkflowIntent(event.runId, intent);
  });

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
        void playNotificationSound(intent.level);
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
      const workflowRunId = parseWorkflowRunId(session.workflowRunNodeId);
      nextStatusById.set(session.sessionId, session.status);
      nextSessionMetaById.set(session.sessionId, {
        issueNumber: session.issueNumber,
        projectName: session.projectName,
        sessionKind: session.sessionKind,
        workflowRunNodeId: session.workflowRunNodeId,
        workflowRunId,
      });

      const isSuppressedWorkflowClose =
        session.status === "closed" &&
        (session.sessionKind === "workflow_node" ||
          (session.sessionKind === "subagent" && workflowRunId !== null));
      if (
        previousStatus === "running" &&
        (session.status === "closed" || session.status === "crashed") &&
        !isSuppressedWorkflowClose
      ) {
        if (session.status === "crashed" && notificationReminderRef.current) {
          void playNotificationSound("urgent");
        }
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

    const tuiResult = collectTuiSessionNotificationIntents({
      copy: createTuiSessionNotificationCopy(tRef.current),
      hasInitialized: hasInitializedTuiSessionsRef.current,
      previousSnapshots: tuiSessionSnapshotsRef.current,
      resolveProjectName: (session) =>
        projectsByIdRef.current.get(session.projectId) ?? session.projectName,
      sessions,
    });
    hasInitializedTuiSessionsRef.current = true;
    tuiSessionSnapshotsRef.current = tuiResult.nextSnapshots;
    for (const intent of tuiResult.intents) {
      if (!recordNotifiedKey(notifiedKeysRef.current, intent.key)) {
        continue;
      }
      if (notificationReminderRef.current) {
        void playNotificationSound(intent.level);
      }
      void deliverNotification(intent, transport, DEFAULT_DELIVERY_GUARD);
    }

    sessionStatusByIdRef.current = nextStatusById;
    sessionMetaByIdRef.current = nextSessionMetaById;
  }, [sessions, transport]);
}
