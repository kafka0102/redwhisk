import type { AgentSessionListItem } from "../agent-session-commands";
import { isAgentTurnActivelyRunning } from "../agent-session-formatters";
import {
  filterSessionsByProjectScope,
  getSingleWindowSessionStatusTab,
  type SingleWindowProjectScope,
} from "./single-window-session-grouping";

export type ExecutionActiveFilter = "all" | "confirm" | "running";
export type ExecutionCategory = "confirm" | "running" | "completed";
export type ExecutionPanelFocus = "active" | "completed";

export interface ExecutionAttentionContext {
  pendingPermissionSessionIds: ReadonlySet<number>;
  externalWaitingConfirmSessionIds?: ReadonlySet<number>;
}

export interface ExecutionSessionCounts {
  all: number;
  confirm: number;
  running: number;
  completed: number;
}

export interface ExecutionSessionSnapshotState {
  category: ExecutionCategory;
  attention: AgentSessionListItem["attention"];
  externalWaiting: boolean;
}

export const EMPTY_EXECUTION_ATTENTION_CONTEXT: ExecutionAttentionContext = {
  pendingPermissionSessionIds: new Set<number>(),
};

/**
 * 判断单条会话是否处于「待确认」语义：
 * - pendingPermissionSessionIds 命中（未处理权限审批）
 * - session.attention === "requested"
 * - session.issueStatus === "review" 且当前未实际运行 turn（isAgentTurnActivelyRunning 为假；若 agent 仍在跑 turn 如合并冲突追问，则优先按运行态展示）
 * - externalWaitingConfirmSessionIds 命中（供工作流等待确认注入）
 */
export function isSessionWaitingConfirmation(
  session: AgentSessionListItem,
  context: ExecutionAttentionContext,
): boolean {
  if (context.pendingPermissionSessionIds.has(session.sessionId)) {
    return true;
  }
  if (session.attention === "requested") {
    return true;
  }
  if (
    session.issueStatus === "review" &&
    !isAgentTurnActivelyRunning(session)
  ) {
    return true;
  }
  if (context.externalWaitingConfirmSessionIds?.has(session.sessionId)) {
    return true;
  }
  return false;
}

/**
 * 将单条会话映射到执行面板互斥分类：
 * - backlog / planning（由 getSingleWindowSessionStatusTab 返回 null）保持不入列表；
 * - completed 归入 "completed"；
 * - 其余活跃执行命中 isSessionWaitingConfirmation 时归入 "confirm"，否则归入 "running"。
 */
export function getExecutionSessionCategory(
  session: AgentSessionListItem,
  context: ExecutionAttentionContext,
): ExecutionCategory | null {
  const baseTab = getSingleWindowSessionStatusTab(session);
  if (baseTab === null) {
    return null;
  }
  if (baseTab === "completed") {
    return "completed";
  }
  return isSessionWaitingConfirmation(session, context) ? "confirm" : "running";
}

/** 统计指定项目范围内执行面板四个计数（全部活跃、待确认、运行中、已完成）。 */
export function countExecutionSessions(
  sessions: readonly AgentSessionListItem[],
  scope: SingleWindowProjectScope,
  context: ExecutionAttentionContext,
  hiddenProjectIds?: ReadonlySet<number>,
): ExecutionSessionCounts {
  const scoped = filterSessionsByProjectScope(
    sessions,
    scope,
    hiddenProjectIds,
  );
  const counts: ExecutionSessionCounts = {
    all: 0,
    confirm: 0,
    running: 0,
    completed: 0,
  };

  for (const session of scoped) {
    const category = getExecutionSessionCategory(session, context);
    if (category === null) {
      continue;
    }
    if (category === "completed") {
      counts.completed += 1;
      continue;
    }
    counts.all += 1;
    if (category === "confirm") {
      counts.confirm += 1;
    } else {
      counts.running += 1;
    }
  }

  return counts;
}

/** 按项目范围与执行面板筛选器过滤会话。 */
export function filterExecutionSessions(
  sessions: readonly AgentSessionListItem[],
  scope: SingleWindowProjectScope,
  filter: ExecutionActiveFilter | "completed",
  context: ExecutionAttentionContext,
  hiddenProjectIds?: ReadonlySet<number>,
): AgentSessionListItem[] {
  const scoped = filterSessionsByProjectScope(
    sessions,
    scope,
    hiddenProjectIds,
  );
  return scoped.filter((session) => {
    const category = getExecutionSessionCategory(session, context);
    if (category === null) {
      return false;
    }
    if (filter === "all") {
      return category !== "completed";
    }
    return category === filter;
  });
}

/**
 * 基于会话快照跃迁更新未读待确认集合：
 * - 已完成、不再可见（backlog/planning/已删除）或已切回运行态（category !== "confirm"）的会话自动移出未读集合；
 * - 当前聚焦会话自动清出未读集合；
 * - 非当前聚焦会话若由运行态（prev.category === "running"）转入待确认、新出现 attention="requested" 或新加入外部等待集合，则加入未读。
 */
export function reconcileAttentionSnapshot({
  sessions,
  previousSnapshot,
  currentUnreadSessionIds,
  pendingPermissionSessionIds,
  externalWaitingConfirmSessionIds,
  focusedSessionId,
}: {
  sessions: readonly AgentSessionListItem[];
  previousSnapshot: ReadonlyMap<number, ExecutionSessionSnapshotState>;
  currentUnreadSessionIds: ReadonlySet<number>;
  pendingPermissionSessionIds: ReadonlySet<number>;
  externalWaitingConfirmSessionIds?: ReadonlySet<number>;
  focusedSessionId: number | null;
}): {
  nextSnapshot: Map<number, ExecutionSessionSnapshotState>;
  nextUnreadSessionIds: Set<number>;
} {
  const context: ExecutionAttentionContext = {
    pendingPermissionSessionIds,
    externalWaitingConfirmSessionIds,
  };
  const nextSnapshot = new Map<number, ExecutionSessionSnapshotState>();
  const nextUnreadSessionIds = new Set<number>();

  // 会话列表尚为空且无历史快照时，保留流事件预先写入的未读集合，避免首屏竞态丢失角标。
  if (sessions.length === 0 && previousSnapshot.size === 0) {
    for (const id of currentUnreadSessionIds) {
      nextUnreadSessionIds.add(id);
    }
    return { nextSnapshot, nextUnreadSessionIds };
  }

  for (const session of sessions) {
    const category = getExecutionSessionCategory(session, context);
    if (category === null) {
      continue;
    }

    const externalWaiting = Boolean(
      externalWaitingConfirmSessionIds?.has(session.sessionId),
    );
    const prev = previousSnapshot.get(session.sessionId);

    nextSnapshot.set(session.sessionId, {
      category,
      attention: session.attention,
      externalWaiting,
    });

    if (category !== "confirm") {
      continue;
    }

    if (focusedSessionId === session.sessionId) {
      continue;
    }

    if (currentUnreadSessionIds.has(session.sessionId)) {
      nextUnreadSessionIds.add(session.sessionId);
    }

    const transitionedFromRunning =
      prev !== undefined && prev.category === "running";
    const newlyRequestedAttention =
      session.attention === "requested" && prev?.attention !== "requested";
    const newlyExternalWaiting =
      externalWaiting && !(prev?.externalWaiting ?? false);

    if (
      transitionedFromRunning ||
      newlyRequestedAttention ||
      newlyExternalWaiting
    ) {
      nextUnreadSessionIds.add(session.sessionId);
    }
  }

  return { nextSnapshot, nextUnreadSessionIds };
}

/** 统计当前项目范围（含 hiddenProjectIds 过滤）内有效的未读待确认条数。 */
export function countUnreadAttentionForScope(
  sessions: readonly AgentSessionListItem[],
  unreadSessionIds: ReadonlySet<number>,
  scope: SingleWindowProjectScope,
  hiddenProjectIds?: ReadonlySet<number>,
): number {
  if (unreadSessionIds.size === 0) {
    return 0;
  }
  const scoped = filterSessionsByProjectScope(
    sessions,
    scope,
    hiddenProjectIds,
  );
  let count = 0;
  for (const session of scoped) {
    if (!unreadSessionIds.has(session.sessionId)) {
      continue;
    }
    const baseTab = getSingleWindowSessionStatusTab(session);
    if (baseTab === null || baseTab === "completed") {
      continue;
    }
    count += 1;
  }
  return count;
}
