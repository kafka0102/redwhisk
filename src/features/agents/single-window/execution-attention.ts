import type { AgentSessionListItem } from "../agent-session-commands";
import { isAgentTurnActivelyRunning } from "../agent-session-formatters";
import {
  filterSessionsByProjectScope,
  getSingleWindowSessionStatusTab,
  type SingleWindowProjectScope,
} from "./single-window-session-grouping";

export type ExecutionActiveFilter = "all" | "running" | "review";
export type ExecutionCategory = "confirm" | "running" | "completed";
export type ExecutionFilterBucket = "running" | "review" | "completed";
export type ExecutionPanelFocus = "active" | "completed";

export interface ExecutionActiveNodeMeta {
  activeNodeStatus?: string | null;
  teamActivelyRunning?: boolean | null;
}

export interface ExecutionAttentionContext {
  pendingPermissionSessionIds: ReadonlySet<number>;
  externalWaitingConfirmSessionIds?: ReadonlySet<number>;
  unreadSoftConfirmSessionIds?: ReadonlySet<number>;
}

export interface ExecutionSessionCounts {
  all: number;
  running: number;
  review: number;
  confirm: number;
  completed: number;
}

export interface ExecutionSessionSnapshotState {
  category: ExecutionCategory;
  attention: AgentSessionListItem["attention"];
  externalWaiting: boolean;
  externalSoftTriggered?: boolean;
  pendingPermission: boolean;
  isTurnActivelyRunning: boolean;
  issueStatus: AgentSessionListItem["issueStatus"];
}

export const EMPTY_EXECUTION_ATTENTION_CONTEXT: ExecutionAttentionContext = {
  pendingPermissionSessionIds: new Set<number>(),
};

const EMPTY_SESSION_ID_SET: ReadonlySet<number> = new Set<number>();

/**
 * 判断单条会话是否处于「硬阻塞待确认」语义（未处理权限审批或工作流外部等待确认）。
 */
export function isHardConfirmSession(
  session: AgentSessionListItem,
  context: ExecutionAttentionContext,
): boolean {
  if (context.pendingPermissionSessionIds.has(session.sessionId)) {
    return true;
  }
  return Boolean(
    context.externalWaitingConfirmSessionIds?.has(session.sessionId),
  );
}

/**
 * 判断单条会话是否处于「待确认」语义：
 * - 硬阻塞：pendingPermissionSessionIds 或 externalWaitingConfirmSessionIds 命中；
 * - 若传入 unreadSoftConfirmSessionIds：当未在活跃运行 turn（除非 attention === "requested"）时按是否未读软待确认判定；
 * - 省略 unreadSoftConfirmSessionIds 时兼容无状态判定（attention === "requested" 或空闲 review）。
 */
export function isSessionWaitingConfirmation(
  session: AgentSessionListItem,
  context: ExecutionAttentionContext,
): boolean {
  if (isHardConfirmSession(session, context)) {
    return true;
  }
  if (context.unreadSoftConfirmSessionIds !== undefined) {
    if (
      isAgentTurnActivelyRunning(session) &&
      session.attention !== "requested"
    ) {
      return false;
    }
    return context.unreadSoftConfirmSessionIds.has(session.sessionId);
  }
  if (session.attention === "requested") {
    return true;
  }
  return (
    session.issueStatus === "review" && !isAgentTurnActivelyRunning(session)
  );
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

/**
 * 统一判定活跃会话是否正在实际运行（与卡片绿点 100% 同源）：
 * - 小队活跃节点处于 running / waiting_children 时返回 true；
 * - 小队活跃节点处于 waiting_approval 时返回 false；
 * - 其余回退到 isAgentTurnActivelyRunning(session)。
 */
export function isExecutionSessionActivelyRunning(
  session: AgentSessionListItem,
  executionMeta?: ExecutionActiveNodeMeta | null,
): boolean {
  if (executionMeta?.teamActivelyRunning != null) {
    return executionMeta.teamActivelyRunning;
  }
  const activeNodeStatus = executionMeta?.activeNodeStatus;
  if (
    activeNodeStatus === "running" ||
    activeNodeStatus === "waiting_children"
  ) {
    return true;
  }
  if (
    activeNodeStatus === "waiting_approval" ||
    activeNodeStatus === "failed"
  ) {
    return false;
  }
  return isAgentTurnActivelyRunning(session);
}

interface ExecutionBucketClassification {
  bucket: ExecutionFilterBucket;
  isConfirm: boolean;
}

function classifyExecutionBucket(
  session: AgentSessionListItem,
  context: ExecutionAttentionContext,
  executionMeta?: ExecutionActiveNodeMeta | null,
): ExecutionBucketClassification | null {
  const category = getExecutionSessionCategory(session, context);
  if (category === null) {
    return null;
  }
  if (category === "completed") {
    return { bucket: "completed", isConfirm: false };
  }
  if (
    category === "confirm" ||
    executionMeta?.activeNodeStatus === "waiting_approval" ||
    executionMeta?.activeNodeStatus === "failed"
  ) {
    return { bucket: "review", isConfirm: true };
  }
  return {
    bucket: isExecutionSessionActivelyRunning(session, executionMeta)
      ? "running"
      : "review",
    isConfirm: false,
  };
}

/**
 * 将单条会话映射到侧栏三态分桶（running / review / completed）或 null（不入列）。
 */
export function getExecutionFilterBucket(
  session: AgentSessionListItem,
  context: ExecutionAttentionContext,
  executionMeta?: ExecutionActiveNodeMeta | null,
): ExecutionFilterBucket | null {
  return (
    classifyExecutionBucket(session, context, executionMeta)?.bucket ?? null
  );
}

/** 统计指定项目范围内执行面板计数（全部活跃、运行中、Review、待确认、已完成）。 */
export function countExecutionSessions(
  sessions: readonly AgentSessionListItem[],
  scope: SingleWindowProjectScope,
  context: ExecutionAttentionContext,
  hiddenProjectIds?: ReadonlySet<number>,
  executionMetaBySessionId?: Readonly<Record<number, ExecutionActiveNodeMeta>>,
): ExecutionSessionCounts {
  const scoped = filterSessionsByProjectScope(
    sessions,
    scope,
    hiddenProjectIds,
  );
  const counts: ExecutionSessionCounts = {
    all: 0,
    running: 0,
    review: 0,
    confirm: 0,
    completed: 0,
  };

  for (const session of scoped) {
    const classified = classifyExecutionBucket(
      session,
      context,
      executionMetaBySessionId?.[session.sessionId],
    );
    if (classified === null) {
      continue;
    }
    if (classified.bucket === "completed") {
      counts.completed += 1;
      continue;
    }
    counts.all += 1;
    if (classified.bucket === "running") {
      counts.running += 1;
    } else {
      counts.review += 1;
      if (classified.isConfirm) {
        counts.confirm += 1;
      }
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
  executionMetaBySessionId?: Readonly<Record<number, ExecutionActiveNodeMeta>>,
): AgentSessionListItem[] {
  const scoped = filterSessionsByProjectScope(
    sessions,
    scope,
    hiddenProjectIds,
  );
  return scoped.filter((session) => {
    const bucket = getExecutionFilterBucket(
      session,
      context,
      executionMetaBySessionId?.[session.sessionId],
    );
    if (bucket === null) {
      return false;
    }
    if (filter === "all") {
      return bucket !== "completed";
    }
    return bucket === filter;
  });
}

/**
 * 基于会话快照跃迁更新扫光未读集合与软待确认未读集合：
 * - hiddenSessionIds 或不可见（backlog/planning）的会话直接跳过不追踪、不入未读；
 * - 已完成（completed）会话写入快照但清空所有未读集；
 * - 活跃会话分别维护软待确认（turnEndedToIdle / newlyRequestedAttention / enteredReviewIdle）与硬阻塞扫光状态。
 */
export function reconcileAttentionSnapshot({
  sessions,
  previousSnapshot,
  currentUnreadSessionIds,
  currentUnreadSoftConfirmSessionIds = EMPTY_SESSION_ID_SET,
  pendingPermissionSessionIds,
  externalWaitingConfirmSessionIds,
  externalSoftConfirmTriggerSessionIds,
  hiddenSessionIds,
  focusedSessionId,
  previousFocusedSessionId,
  isWindowFocused = true,
  previousIsWindowFocused,
}: {
  sessions: readonly AgentSessionListItem[];
  previousSnapshot: ReadonlyMap<number, ExecutionSessionSnapshotState>;
  currentUnreadSessionIds: ReadonlySet<number>;
  currentUnreadSoftConfirmSessionIds?: ReadonlySet<number>;
  pendingPermissionSessionIds: ReadonlySet<number>;
  externalWaitingConfirmSessionIds?: ReadonlySet<number>;
  externalSoftConfirmTriggerSessionIds?: ReadonlySet<number>;
  hiddenSessionIds?: ReadonlySet<number>;
  focusedSessionId: number | null;
  previousFocusedSessionId?: number | null;
  isWindowFocused?: boolean;
  previousIsWindowFocused?: boolean;
}): {
  nextSnapshot: Map<number, ExecutionSessionSnapshotState>;
  nextUnreadSessionIds: Set<number>;
  nextUnreadSoftConfirmSessionIds: Set<number>;
} {
  const nextSnapshot = new Map<number, ExecutionSessionSnapshotState>();
  const nextUnreadSessionIds = new Set<number>();
  const nextUnreadSoftConfirmSessionIds = new Set<number>();

  // 会话列表尚为空且无历史快照时，保留流事件预先写入的未读集合，避免首屏竞态丢失角标。
  if (sessions.length === 0 && previousSnapshot.size === 0) {
    for (const id of currentUnreadSessionIds) {
      nextUnreadSessionIds.add(id);
    }
    for (const id of currentUnreadSoftConfirmSessionIds) {
      nextUnreadSoftConfirmSessionIds.add(id);
    }
    return {
      nextSnapshot,
      nextUnreadSessionIds,
      nextUnreadSoftConfirmSessionIds,
    };
  }

  for (const session of sessions) {
    if (hiddenSessionIds?.has(session.sessionId)) {
      continue;
    }
    const baseTab = getSingleWindowSessionStatusTab(session);
    if (baseTab === null) {
      continue;
    }

    const turnRunning = isAgentTurnActivelyRunning(session);
    const pendingPermission = pendingPermissionSessionIds.has(
      session.sessionId,
    );
    const externalWaiting = Boolean(
      externalWaitingConfirmSessionIds?.has(session.sessionId),
    );
    const prev = previousSnapshot.get(session.sessionId);

    if (baseTab === "completed") {
      nextSnapshot.set(session.sessionId, {
        category: "completed",
        attention: session.attention,
        externalWaiting,
        pendingPermission,
        isTurnActivelyRunning: turnRunning,
        issueStatus: session.issueStatus,
      });
      continue;
    }

    const hardConfirm = pendingPermission || externalWaiting;
    const isFocused = focusedSessionId === session.sessionId;
    const isEffectivelyFocused = isFocused && isWindowFocused;
    const clearedByFocus =
      previousFocusedSessionId === undefined
        ? isEffectivelyFocused
        : isEffectivelyFocused &&
          (previousFocusedSessionId !== session.sessionId ||
            previousIsWindowFocused === false);
    const externalSoftTriggered = Boolean(
      externalSoftConfirmTriggerSessionIds?.has(session.sessionId),
    );
    const newlyExternalSoftTriggered =
      externalSoftTriggered && !(prev?.externalSoftTriggered ?? false);
    const externalSoftCleared =
      (prev?.externalSoftTriggered ?? false) && !externalSoftTriggered;
    const turnEndedToIdle =
      prev !== undefined &&
      prev.isTurnActivelyRunning &&
      session.status === "running" &&
      !turnRunning &&
      session.sessionKind !== "workflow_node";
    const newlyRequestedAttention =
      session.attention === "requested" && prev?.attention !== "requested";
    const enteredReviewIdle =
      prev !== undefined &&
      prev.issueStatus !== "review" &&
      session.issueStatus === "review" &&
      !turnRunning;
    const attentionExternallyCleared =
      prev?.attention === "requested" && session.attention !== "requested";
    const clearedByTurnResume =
      turnRunning && session.attention !== "requested";
    const wasSoftUnread = currentUnreadSoftConfirmSessionIds.has(
      session.sessionId,
    );
    const keepExistingSoftUnread =
      wasSoftUnread &&
      !clearedByFocus &&
      !attentionExternallyCleared &&
      !externalSoftCleared &&
      !clearedByTurnResume;
    const softTriggered =
      !clearedByFocus &&
      (turnEndedToIdle ||
        newlyRequestedAttention ||
        enteredReviewIdle ||
        newlyExternalSoftTriggered);
    const isUnreadSoftConfirm = keepExistingSoftUnread || softTriggered;
    const category: ExecutionCategory =
      hardConfirm || isUnreadSoftConfirm ? "confirm" : "running";

    nextSnapshot.set(session.sessionId, {
      category,
      attention: session.attention,
      externalWaiting,
      externalSoftTriggered,
      pendingPermission,
      isTurnActivelyRunning: turnRunning,
      issueStatus: session.issueStatus,
    });

    if (isUnreadSoftConfirm) {
      nextUnreadSoftConfirmSessionIds.add(session.sessionId);
    }

    const newlyHardConfirm =
      (pendingPermission && !(prev?.pendingPermission ?? false)) ||
      (externalWaiting && !(prev?.externalWaiting ?? false));

    const keepExistingShimmer =
      !clearedByFocus &&
      (isUnreadSoftConfirm || currentUnreadSessionIds.has(session.sessionId));
    const triggerNewHardShimmer = !isEffectivelyFocused && newlyHardConfirm;
    if (
      category === "confirm" &&
      (keepExistingShimmer || triggerNewHardShimmer)
    ) {
      nextUnreadSessionIds.add(session.sessionId);
    }
  }

  return {
    nextSnapshot,
    nextUnreadSessionIds,
    nextUnreadSoftConfirmSessionIds,
  };
}
