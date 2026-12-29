import type { ReactNode } from "react";

import type {
  WorkflowRunDetail,
  WorkflowRunNodeRecord,
  WorkflowRunNodeStatus,
} from "../../../shared/commands/workflow-run-commands";
import type { AgentSessionListItem } from "../agent-session-commands";
import type {
  SessionWorkspaceMemberTab,
  SessionWorkspaceMemberTabStatus,
} from "../session-workspace/session-workspace-tabs";
import { makeMemberWorkspaceTab } from "../session-workspace/session-workspace-types";
import type { WorkflowGateDialogKind } from "./workflow-gate-dialogs";
import { parseWorkflowRunId } from "./workflow-run-projection";

export const EMPTY_WORKFLOW_NODES: WorkflowRunNodeRecord[] = [];
const EMPTY_SESSIONS: AgentSessionListItem[] = [];

export interface GateDialogState {
  detail: WorkflowRunDetail;
  kind: WorkflowGateDialogKind;
  targetNode: WorkflowRunNodeRecord;
  reviewMode: boolean;
}

export type RecoveryConfirmDialogState =
  | {
      detail: WorkflowRunDetail;
      kind: "skip_failed";
      targetNode: WorkflowRunNodeRecord;
    }
  | {
      detail: WorkflowRunDetail;
      kind: "cancel_run";
      targetNode: WorkflowRunNodeRecord | null;
    };

export interface TeamTopbarGateHandlersInput {
  selectedRun: WorkflowRunDetail | null;
  waitingNode: WorkflowRunNodeRecord | null;
  reviewAnchorNode: WorkflowRunNodeRecord | null;
  runNodeMutation: (
    nodeId: string,
    task: () => Promise<unknown>,
  ) => Promise<void>;
  decideGate: (input: {
    runId: number;
    nodeId: string;
    action: "approve" | "rerun";
    reason?: string | null;
  }) => Promise<unknown>;
  openGateDialog: (next: GateDialogState) => void;
  openRecoveryDialog: (next: RecoveryConfirmDialogState) => void;
}

export function buildTeamTopbarGateHandlers(
  input: TeamTopbarGateHandlersInput,
) {
  const {
    selectedRun,
    waitingNode,
    reviewAnchorNode,
    runNodeMutation,
    decideGate,
    openGateDialog,
    openRecoveryDialog,
  } = input;
  return {
    handleApproveTeamGate:
      selectedRun && waitingNode
        ? () => {
            void runNodeMutation(waitingNode.nodeId, () =>
              decideGate({
                runId: selectedRun.run.id,
                nodeId: waitingNode.nodeId,
                action: "approve",
              }),
            );
          }
        : undefined,
    handleRetryTeamGate:
      selectedRun && waitingNode?.status === "failed"
        ? () => {
            void runNodeMutation(waitingNode.nodeId, () =>
              decideGate({
                runId: selectedRun.run.id,
                nodeId: waitingNode.nodeId,
                action: "rerun",
                reason: null,
              }),
            );
          }
        : undefined,
    handleRerunTeamNote:
      selectedRun && waitingNode
        ? () =>
            openGateDialog({
              detail: selectedRun,
              kind: "rerun",
              targetNode: waitingNode,
              reviewMode: false,
            })
        : undefined,
    handleSkipFailedTeamGate:
      selectedRun && waitingNode?.status === "failed"
        ? () =>
            openRecoveryDialog({
              kind: "skip_failed",
              detail: selectedRun,
              targetNode: waitingNode,
            })
        : undefined,
    handleCancelWorkflow:
      selectedRun &&
      (selectedRun.run.status === "failed" ||
        selectedRun.run.status === "waiting_approval")
        ? () =>
            openRecoveryDialog({
              kind: "cancel_run",
              detail: selectedRun,
              targetNode: waitingNode,
            })
        : undefined,
    handleRerunTeamUpstream:
      selectedRun && waitingNode
        ? () =>
            openGateDialog({
              detail: selectedRun,
              kind: "reject_to",
              targetNode: waitingNode,
              reviewMode: false,
            })
        : undefined,
    handleRerunReviewWorkflow:
      selectedRun && reviewAnchorNode
        ? () =>
            openGateDialog({
              detail: selectedRun,
              kind: "reject_to",
              targetNode: reviewAnchorNode,
              reviewMode: true,
            })
        : undefined,
  };
}

function mapMemberTabStatus(
  status: WorkflowRunNodeStatus | undefined,
): SessionWorkspaceMemberTabStatus {
  if (status === "waiting_approval" || status === "running") return status;
  return status === "succeeded" ? "completed" : "stopped";
}

export function findWaitingNode(
  detail: WorkflowRunDetail,
): WorkflowRunNodeRecord | null {
  return (
    detail.nodes.find(
      (n) => n.status === "waiting_approval" || n.status === "failed",
    ) ?? null
  );
}

export function findReviewAnchorNode(
  detail: WorkflowRunDetail,
): WorkflowRunNodeRecord | null {
  const ordered = [...detail.nodes].sort((a, b) => a.nodeOrder - b.nodeOrder);
  for (let i = ordered.length - 1; i >= 0; i -= 1) {
    if (ordered[i].status !== "skipped") return ordered[i];
  }
  return null;
}

export interface ReadSyntheticIdsStore {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => ReadonlySet<number>;
  sync: (
    waiting: ReadonlySet<number>,
    focusedSyntheticId: number | null,
  ) => void;
  markRead: (sessionId: number) => void;
}

/** 维护合成等待卡已读集合外部 store，避免在 render 或 effect 内直接调用 setState。 */
export function createReadSyntheticIdsStore(): ReadSyntheticIdsStore {
  let snapshot: ReadonlySet<number> = new Set<number>();
  const listeners = new Set<() => void>();

  const emit = (next: ReadonlySet<number>) => {
    snapshot = next;
    for (const listener of listeners) {
      listener();
    }
  };

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    sync: (waiting, focusedSyntheticId) => {
      const next = new Set<number>();
      for (const id of snapshot) {
        if (waiting.has(id)) {
          next.add(id);
        }
      }
      if (focusedSyntheticId !== null && waiting.has(focusedSyntheticId)) {
        next.add(focusedSyntheticId);
      }
      if (next.size === snapshot.size) {
        let changed = false;
        for (const id of next) {
          if (!snapshot.has(id)) {
            changed = true;
            break;
          }
        }
        if (!changed) {
          return;
        }
      }
      emit(next);
    },
    markRead: (sessionId) => {
      if (snapshot.has(sessionId)) {
        return;
      }
      const next = new Set(snapshot);
      next.add(sessionId);
      emit(next);
    },
  };
}

export interface SessionByIdStore {
  subscribeSession: (sessionId: number, listener: () => void) => () => void;
  getSession: (sessionId: number) => AgentSessionListItem | null;
  sync: (nextSessionsById: ReadonlyMap<number, AgentSessionListItem>) => void;
}

/** 按 sessionId 细粒度订阅会话对象，避免无关会话变动触发面板或成员 Tab 重建。 */
export function createSessionByIdStore(
  initial: ReadonlyMap<number, AgentSessionListItem>,
): SessionByIdStore {
  let current = initial;
  const listenersById = new Map<number, Set<() => void>>();

  return {
    subscribeSession: (sessionId, listener) => {
      let bucket = listenersById.get(sessionId);
      if (!bucket) {
        bucket = new Set();
        listenersById.set(sessionId, bucket);
      }
      bucket.add(listener);
      return () => {
        bucket.delete(listener);
        if (bucket.size === 0) {
          listenersById.delete(sessionId);
        }
      };
    },
    getSession: (sessionId) => current.get(sessionId) ?? null,
    sync: (nextSessionsById) => {
      const prev = current;
      if (prev === nextSessionsById) {
        return;
      }
      current = nextSessionsById;
      for (const [sessionId, bucket] of listenersById) {
        if (prev.get(sessionId) !== nextSessionsById.get(sessionId)) {
          for (const listener of bucket) {
            listener();
          }
        }
      }
    },
  };
}

export interface TeamSessionsStore {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => readonly AgentSessionListItem[];
  sync: (nextSessions: readonly AgentSessionListItem[]) => void;
}

/** 仅向当前选中工作流面板发布相关会话列表快照。 */
export function createTeamSessionsStore(
  initial: readonly AgentSessionListItem[],
): TeamSessionsStore {
  let snapshot = initial;
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    sync: (nextSessions) => {
      if (snapshot === nextSessions) {
        return;
      }
      snapshot = nextSessions;
      for (const listener of listeners) {
        listener();
      }
    },
  };
}

/** 筛选属于指定 Run 的会话并在成员引用未变时复用 prev 数组引用。 */
export function selectTeamCollabSessions(
  run: WorkflowRunDetail | null,
  sessionsById: ReadonlyMap<number, AgentSessionListItem>,
  prev: readonly AgentSessionListItem[],
): readonly AgentSessionListItem[] {
  if (!run) {
    return EMPTY_SESSIONS;
  }
  const ownedSessionIds = new Set<number>();
  if (run.run.anchorSessionId != null) {
    ownedSessionIds.add(run.run.anchorSessionId);
  }
  for (const node of run.nodes) {
    if (node.sessionId != null) {
      ownedSessionIds.add(node.sessionId);
    }
  }
  const matched: AgentSessionListItem[] = [];
  for (const session of sessionsById.values()) {
    if (
      ownedSessionIds.has(session.sessionId) ||
      session.issueId === run.run.issueId ||
      parseWorkflowRunId(session.workflowRunNodeId) === run.run.id
    ) {
      matched.push(session);
    }
  }
  if (matched.length === 0) {
    return EMPTY_SESSIONS;
  }
  if (matched.length === prev.length) {
    let allSame = true;
    for (let i = 0; i < matched.length; i += 1) {
      if (matched[i] !== prev[i]) {
        allSame = false;
        break;
      }
    }
    if (allSame) {
      return prev;
    }
  }
  return matched;
}

/** 按 runId 缓存并复用未变更的成员 Tab 对象、数组与外层 Record。 */
export function createMemberTabsProjector(): (
  runsByDisplaySessionId: Readonly<Record<number, WorkflowRunDetail>>,
  openMemberSessionIdsByRunId: Readonly<Record<number, number[]>>,
  renderContent: (memberSessionId: number) => ReactNode,
) => Record<number, SessionWorkspaceMemberTab[]> {
  let prevResult: Record<number, SessionWorkspaceMemberTab[]> = {};
  const prevByRunId = new Map<
    number,
    { displayId: number; tabs: SessionWorkspaceMemberTab[] }
  >();

  return (
    runsByDisplaySessionId,
    openMemberSessionIdsByRunId,
    renderContent,
  ) => {
    const nextResult: Record<number, SessionWorkspaceMemberTab[]> = {};
    const seenRunIds = new Set<number>();
    const prevResultKeys = Object.keys(prevResult);
    let nextResultKeyCount = 0;
    let allRunsSame = true;

    for (const [key, detail] of Object.entries(runsByDisplaySessionId)) {
      const openIds = openMemberSessionIdsByRunId[detail.run.id];
      if (!openIds || openIds.length === 0) continue;

      const displayId = Number(key);
      seenRunIds.add(detail.run.id);
      nextResultKeyCount += 1;
      const prevRunEntry = prevByRunId.get(detail.run.id);
      const prevTabsById = new Map<number, SessionWorkspaceMemberTab>();
      if (prevRunEntry) {
        for (const tab of prevRunEntry.tabs) {
          prevTabsById.set(tab.sessionId, tab);
        }
      }

      let tabsSame =
        prevRunEntry !== undefined &&
        prevRunEntry.displayId === displayId &&
        prevRunEntry.tabs.length === openIds.length;
      const nextTabs = openIds.map((memberId, index) => {
        const node = detail.nodes.find((n) => n.sessionId === memberId);
        const label = node?.memberNameSnapshot ?? `#${memberId}`;
        const status = mapMemberTabStatus(node?.status);
        const prevTab = prevTabsById.get(memberId);
        const tab =
          prevTab && prevTab.label === label && prevTab.status === status
            ? prevTab
            : {
                id: makeMemberWorkspaceTab(memberId),
                sessionId: memberId,
                label,
                status,
                content: renderContent(memberId),
              };
        if (tabsSame && tab !== prevRunEntry?.tabs[index]) {
          tabsSame = false;
        }
        return tab;
      });

      const resolvedTabs =
        tabsSame && prevRunEntry ? prevRunEntry.tabs : nextTabs;
      prevByRunId.set(detail.run.id, { displayId, tabs: resolvedTabs });
      nextResult[displayId] = resolvedTabs;
      if (
        allRunsSame &&
        (!Object.prototype.hasOwnProperty.call(prevResult, key) ||
          prevResult[displayId] !== resolvedTabs)
      ) {
        allRunsSame = false;
      }
    }

    for (const runId of prevByRunId.keys()) {
      if (!seenRunIds.has(runId)) {
        prevByRunId.delete(runId);
      }
    }

    if (allRunsSame && nextResultKeyCount === prevResultKeys.length) {
      return prevResult;
    }
    prevResult = nextResult;
    return nextResult;
  };
}
