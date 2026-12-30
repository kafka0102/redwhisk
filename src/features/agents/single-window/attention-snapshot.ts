import type {
  AttentionItem,
  AttentionItemKind,
  AttentionUrgency,
  SyncAttentionSnapshotInput,
} from "../../../shared/commands/attention-commands";
import type { WorkflowRunDetail } from "../../../shared/commands/workflow-run-commands";
import type { AgentSessionListItem } from "../agent-session-commands";
import { formatSessionTitle } from "../agent-session-formatters";
import { isSyntheticWorkflowSessionId } from "../workflow-run/workflow-run-projection";
import {
  getExecutionSessionCategory,
  type ExecutionActiveNodeMeta,
  type ExecutionAttentionContext,
} from "./execution-attention";
import {
  filterSessionsByProjectScope,
  type SingleWindowProjectScope,
} from "./single-window-session-grouping";

const URGENCY_BY_KIND: Record<AttentionItemKind, AttentionUrgency> = {
  permission_requested: "urgent",
  workflow_waiting_approval: "urgent",
  workflow_failed: "urgent",
  attention_requested: "normal",
  turn_completed: "normal",
  review_idle: "normal",
  workflow_completed: "normal",
};

export interface BuildAttentionSnapshotInputArgs {
  sessions: readonly AgentSessionListItem[];
  projectScope: SingleWindowProjectScope;
  attentionContext: ExecutionAttentionContext;
  hiddenProjectIds?: ReadonlySet<number>;
  executionMetaBySessionId?: Readonly<
    Record<number, ExecutionActiveNodeMeta & { stageLabel?: string | null }>
  >;
  runsByDisplaySessionId?: Readonly<Record<number, WorkflowRunDetail>>;
  externalWaitingConfirmSessionIds?: ReadonlySet<number>;
  softUnreadSyntheticIds?: ReadonlySet<number>;
  completedSoftTriggerSessionIds?: ReadonlySet<number>;
}

export interface PermissionSessionSets {
  pending: Set<number>;
  suppressed: Set<number>;
}

/**
 * 原子更新事件态 pending 与刚 resolve 抑制集合；无变化时复用原引用。
 */
export function updatePermissionSessionSets(
  current: PermissionSessionSets,
  add: boolean,
  sessionId: number,
): PermissionSessionSets {
  if (
    current.pending.has(sessionId) === add &&
    current.suppressed.has(sessionId) !== add
  ) {
    return current;
  }
  const pending = new Set(current.pending);
  const suppressed = new Set(current.suppressed);
  if (add) {
    pending.add(sessionId);
    suppressed.delete(sessionId);
  } else {
    pending.delete(sessionId);
    suppressed.add(sessionId);
  }
  return { pending, suppressed };
}

/**
 * 合并实时控制事件维护的待审批会话集与后端会话列表水合的 pendingPermissionCount；
 * 跳过处于 suppressedSessionIds（本地刚 resolve 瞬态）的会话，防止旧列表回魂。
 */
export function mergePendingPermissionSessionIds(
  eventPendingIds: ReadonlySet<number>,
  sessions: readonly AgentSessionListItem[],
  suppressedSessionIds?: ReadonlySet<number>,
): ReadonlySet<number> {
  let next: Set<number> | null = null;
  for (const session of sessions) {
    if (
      session.status === "running" &&
      (session.pendingPermissionCount ?? 0) > 0 &&
      !eventPendingIds.has(session.sessionId) &&
      !suppressedSessionIds?.has(session.sessionId)
    ) {
      if (next === null) {
        next = new Set(eventPendingIds);
      }
      next.add(session.sessionId);
    }
  }
  return next ?? eventPendingIds;
}

/**
 * 清理已不再需要抑制的会话 ID：列表缺失、非 running 或 pendingPermissionCount 归零时移出抑制集。
 */
export function pruneResolvedSuppressedSessionIds(
  suppressedSessionIds: Set<number>,
  sessions: readonly AgentSessionListItem[],
): boolean {
  if (suppressedSessionIds.size === 0) {
    return false;
  }
  const activePendingIds = new Set<number>();
  for (const session of sessions) {
    if (
      session.status === "running" &&
      (session.pendingPermissionCount ?? 0) > 0
    ) {
      activePendingIds.add(session.sessionId);
    }
  }
  let changed = false;
  for (const id of suppressedSessionIds) {
    if (!activePendingIds.has(id)) {
      suppressedSessionIds.delete(id);
      changed = true;
    }
  }
  return changed;
}

function hasPendingWorkflowMemberPermission(
  runDetail: WorkflowRunDetail | undefined,
  pendingPermissionSessionIds: ReadonlySet<number>,
): boolean {
  if (!runDetail) {
    return false;
  }
  if (
    runDetail.run.anchorSessionId != null &&
    pendingPermissionSessionIds.has(runDetail.run.anchorSessionId)
  ) {
    return true;
  }
  return runDetail.nodes.some(
    (node) =>
      node.sessionId != null && pendingPermissionSessionIds.has(node.sessionId),
  );
}

function resolveAttentionItemKind({
  session,
  isSynthetic,
  attentionContext,
  executionMeta,
  runDetail,
  externalWaitingConfirmSessionIds,
  completedSoftTriggerSessionIds,
}: {
  session: AgentSessionListItem;
  isSynthetic: boolean;
  attentionContext: ExecutionAttentionContext;
  executionMeta?: ExecutionActiveNodeMeta | null;
  runDetail?: WorkflowRunDetail;
  externalWaitingConfirmSessionIds?: ReadonlySet<number>;
  completedSoftTriggerSessionIds?: ReadonlySet<number>;
}): AttentionItemKind {
  if (
    attentionContext.pendingPermissionSessionIds.has(session.sessionId) ||
    hasPendingWorkflowMemberPermission(
      runDetail,
      attentionContext.pendingPermissionSessionIds,
    )
  ) {
    return "permission_requested";
  }
  if (
    runDetail?.run.status === "failed" ||
    executionMeta?.activeNodeStatus === "failed"
  ) {
    return "workflow_failed";
  }
  if (
    runDetail?.run.status === "waiting_approval" ||
    (runDetail?.pendingPlanRevisionCount ?? 0) > 0 ||
    executionMeta?.activeNodeStatus === "waiting_approval" ||
    externalWaitingConfirmSessionIds?.has(session.sessionId)
  ) {
    return "workflow_waiting_approval";
  }
  if (session.attention === "requested") {
    return "attention_requested";
  }
  if (
    runDetail?.run.status === "completed" ||
    completedSoftTriggerSessionIds?.has(session.sessionId) ||
    isSynthetic
  ) {
    return "workflow_completed";
  }
  if (session.issueStatus === "review") {
    return "review_idle";
  }
  return "turn_completed";
}

function isAttentionTargetSession({
  session,
  isSynthetic,
  attentionContext,
  executionMeta,
  externalWaitingConfirmSessionIds,
  softUnreadSyntheticIds,
}: {
  session: AgentSessionListItem;
  isSynthetic: boolean;
  attentionContext: ExecutionAttentionContext;
  executionMeta?: ExecutionActiveNodeMeta | null;
  externalWaitingConfirmSessionIds?: ReadonlySet<number>;
  softUnreadSyntheticIds?: ReadonlySet<number>;
}): boolean {
  if (isSynthetic) {
    return Boolean(
      externalWaitingConfirmSessionIds?.has(session.sessionId) ||
      softUnreadSyntheticIds?.has(session.sessionId),
    );
  }
  const category = getExecutionSessionCategory(session, attentionContext);
  if (category === null || category === "completed") {
    return false;
  }
  return (
    category === "confirm" ||
    executionMeta?.activeNodeStatus === "waiting_approval" ||
    executionMeta?.activeNodeStatus === "failed"
  );
}

function resolveAttentionSummary(
  session: AgentSessionListItem,
  executionMeta?: ExecutionActiveNodeMeta & { stageLabel?: string | null },
): string {
  const stageLabel = executionMeta?.stageLabel?.trim();
  if (stageLabel) {
    return stageLabel;
  }
  const latestOutput = session.latestOutput?.trim();
  if (latestOutput) {
    return latestOutput;
  }
  return session.issueTitle?.trim() ?? "";
}

function compareAttentionItems(a: AttentionItem, b: AttentionItem): number {
  const urgencyDiff =
    (a.urgency === "urgent" ? 0 : 1) - (b.urgency === "urgent" ? 0 : 1);
  if (urgencyDiff !== 0) {
    return urgencyDiff;
  }
  if (a.updatedAt !== b.updatedAt) {
    return b.updatedAt - a.updatedAt;
  }
  return a.sessionId - b.sessionId;
}

function buildScopedAttentionItems(
  scopedSessions: readonly AgentSessionListItem[],
  args: BuildAttentionSnapshotInputArgs,
): AttentionItem[] {
  const externalWaiting =
    args.externalWaitingConfirmSessionIds ??
    args.attentionContext.externalWaitingConfirmSessionIds;
  const softUnreadSynthetic =
    args.softUnreadSyntheticIds ??
    args.attentionContext.unreadSoftConfirmSessionIds;
  const items: AttentionItem[] = [];

  for (const session of scopedSessions) {
    const isSynthetic = isSyntheticWorkflowSessionId(session.sessionId);
    const executionMeta = args.executionMetaBySessionId?.[session.sessionId];
    if (
      !isAttentionTargetSession({
        session,
        isSynthetic,
        attentionContext: args.attentionContext,
        executionMeta,
        externalWaitingConfirmSessionIds: externalWaiting,
        softUnreadSyntheticIds: softUnreadSynthetic,
      })
    ) {
      continue;
    }
    const kind = resolveAttentionItemKind({
      session,
      isSynthetic,
      attentionContext: args.attentionContext,
      executionMeta,
      runDetail: args.runsByDisplaySessionId?.[session.sessionId],
      externalWaitingConfirmSessionIds: externalWaiting,
      completedSoftTriggerSessionIds: args.completedSoftTriggerSessionIds,
    });
    items.push({
      sessionId: session.sessionId,
      projectId: session.projectId,
      projectName: session.projectName,
      title: formatSessionTitle(session),
      kind,
      urgency: URGENCY_BY_KIND[kind],
      summary: resolveAttentionSummary(session, executionMeta),
      updatedAt: session.lastActiveAt,
      isSyntheticWorkflow: isSynthetic,
    });
  }

  items.sort(compareAttentionItems);
  return items;
}

/**
 * 构建双口径 AttentionSnapshot 同步输入，与 countExecutionSessions / 合成待确认角标同源。
 */
export function buildAttentionSnapshotInput(
  args: BuildAttentionSnapshotInputArgs,
): SyncAttentionSnapshotInput {
  const scopedSessions = filterSessionsByProjectScope(
    args.sessions,
    args.projectScope,
    args.hiddenProjectIds,
  );
  const items = buildScopedAttentionItems(scopedSessions, args);
  const globalItems =
    args.projectScope === "all"
      ? items
      : buildScopedAttentionItems(
          filterSessionsByProjectScope(
            args.sessions,
            "all",
            args.hiddenProjectIds,
          ),
          args,
        );
  return {
    scopeKind: args.projectScope === "all" ? "all" : "project",
    scopeProjectId: args.projectScope === "all" ? null : args.projectScope,
    badgeCount: items.length,
    items,
    globalBadgeCount: globalItems.length,
    globalItems,
  };
}

/**
 * 生成稳定去重签名，避免相同双口径快照重复跨 IPC 调用 sync_attention_snapshot。
 */
export function serializeAttentionSnapshotSignature(
  input: SyncAttentionSnapshotInput,
): string {
  return JSON.stringify({
    scopeKind: input.scopeKind,
    scopeProjectId: input.scopeProjectId,
    badgeCount: input.badgeCount,
    items: input.items,
    globalBadgeCount: input.globalBadgeCount,
    globalItems: input.globalItems,
  });
}
