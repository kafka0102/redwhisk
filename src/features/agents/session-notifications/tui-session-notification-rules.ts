import type { AgentSessionListItem } from "../agent-session-commands";
import { parseWorkflowRunId } from "../workflow-run/workflow-run-projection";
import type { AgentSessionNotificationIntent } from "./agent-session-notification-rules";

export interface TuiSessionNotificationSnapshot {
  status: AgentSessionListItem["status"];
  isTurnRunning: boolean;
  attention: AgentSessionListItem["attention"];
  edgeSeq: number;
}

export interface TuiSessionNotificationCopy {
  attentionRequestedTitle: (projectName: string) => string;
  attentionRequestedBody: (projectName: string, issueNumber?: number) => string;
  turnCompletedTitle: (projectName: string) => string;
  turnCompletedBody: (projectName: string, issueNumber?: number) => string;
}

export interface CollectTuiSessionNotificationIntentsArgs {
  copy: TuiSessionNotificationCopy;
  hasInitialized: boolean;
  previousSnapshots: ReadonlyMap<number, TuiSessionNotificationSnapshot>;
  resolveProjectName: (session: AgentSessionListItem) => string;
  sessions: ReadonlyArray<AgentSessionListItem>;
}

export interface CollectTuiSessionNotificationIntentsResult {
  intents: AgentSessionNotificationIntent[];
  nextSnapshots: Map<number, TuiSessionNotificationSnapshot>;
}

function isEligibleTuiNotificationSession(
  session: AgentSessionListItem,
): boolean {
  if (session.displayMode !== "tui") {
    return false;
  }
  if (session.sessionKind === "workflow_node") {
    return false;
  }
  if (
    session.sessionKind === "subagent" &&
    parseWorkflowRunId(session.workflowRunNodeId) !== null
  ) {
    return false;
  }
  return true;
}

export function createTuiSessionNotificationSnapshotMap(
  sessions: ReadonlyArray<AgentSessionListItem>,
): Map<number, TuiSessionNotificationSnapshot> {
  const snapshots = new Map<number, TuiSessionNotificationSnapshot>();
  for (const session of sessions) {
    if (!isEligibleTuiNotificationSession(session)) {
      continue;
    }
    snapshots.set(session.sessionId, {
      status: session.status,
      isTurnRunning: session.isTurnRunning,
      attention: session.attention,
      edgeSeq: 0,
    });
  }
  return snapshots;
}

export function collectTuiSessionNotificationIntents({
  copy,
  hasInitialized,
  previousSnapshots,
  resolveProjectName,
  sessions,
}: CollectTuiSessionNotificationIntentsArgs): CollectTuiSessionNotificationIntentsResult {
  if (!hasInitialized) {
    return {
      intents: [],
      nextSnapshots: createTuiSessionNotificationSnapshotMap(sessions),
    };
  }

  const intents: AgentSessionNotificationIntent[] = [];
  const nextSnapshots = new Map<number, TuiSessionNotificationSnapshot>();

  for (const session of sessions) {
    if (!isEligibleTuiNotificationSession(session)) {
      continue;
    }

    const previous = previousSnapshots.get(session.sessionId);
    const attentionRequested =
      session.attention === "requested" && previous?.attention !== "requested";
    const turnCompleted =
      previous?.isTurnRunning === true &&
      !session.isTurnRunning &&
      session.status === "running";

    let edgeSeq = previous?.edgeSeq ?? 0;

    if (attentionRequested || turnCompleted) {
      edgeSeq += 1;
      const projectName = resolveProjectName(session);
      const issueNumber = session.issueNumber ?? undefined;
      if (attentionRequested) {
        intents.push({
          key: `tui-session:${session.sessionId}:attention:${edgeSeq}`,
          level: "urgent",
          title: copy.attentionRequestedTitle(projectName),
          body: copy.attentionRequestedBody(projectName, issueNumber),
        });
      } else {
        intents.push({
          key: `tui-session:${session.sessionId}:turn-completed:${edgeSeq}`,
          level: "normal",
          title: copy.turnCompletedTitle(projectName),
          body: copy.turnCompletedBody(projectName, issueNumber),
        });
      }
    }

    nextSnapshots.set(session.sessionId, {
      status: session.status,
      isTurnRunning: session.isTurnRunning,
      attention: session.attention,
      edgeSeq,
    });
  }

  return { intents, nextSnapshots };
}
