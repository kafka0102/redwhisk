import type { WorkflowSnapshotMember } from "../../../../shared/commands/workflow-commands";
import type {
  ChildIssueRecord,
  WorkflowPlanRevisionRecord,
} from "../../../../shared/commands/workflow-directive-commands";
import type {
  WorkflowRunDetail,
  WorkflowRunEventRecord,
  WorkflowRunNodeRecord,
} from "../../../../shared/commands/workflow-run-commands";
import { resolveMemberAvatarMeta } from "./team-collab-slot-helpers";
import type {
  TeamCollabChildBarrierItem,
  TeamCollabDirectiveItem,
  TeamCollabDirectiveOrigin,
  TeamCollabFeedItem,
} from "./team-collab-types";

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function readStr(
  record: Record<string, unknown> | null,
  key: string,
): string | null {
  if (!record) return null;
  const val = record[key];
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : null;
}

function readNum(
  record: Record<string, unknown> | null,
  key: string,
): number | null {
  if (!record) return null;
  const val = record[key];
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}

function readStringArray(
  record: Record<string, unknown> | null,
  key: string,
): string[] {
  if (!record || !Array.isArray(record[key])) return [];
  return (record[key] as unknown[])
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .map((v) => v.trim());
}

function resolveOrigin(raw: string | null): TeamCollabDirectiveOrigin {
  if (raw === "leader") return "leader";
  if (raw === "member") return "member";
  return "engine";
}

function parseStageFromWaitingReason(reason: string | null): number | null {
  if (!reason) return null;
  const match = /^stage:(\d+)$/.exec(reason.trim());
  return match ? Number.parseInt(match[1], 10) : null;
}

export function isBarrierNodeType(
  node: WorkflowRunNodeRecord | undefined,
): boolean {
  return node?.nodeType === "sub_workflow" || node?.nodeType === "child_issues";
}

export function collectCompletedDirectiveSeqByRound(
  events: readonly WorkflowRunEventRecord[],
): Map<number, number> {
  const maxSeqByRound = new Map<number, number>();
  for (const evt of events) {
    if (evt.eventType !== "directive_completed") continue;
    const payload = isPlainRecord(evt.payload) ? evt.payload : null;
    const round = readNum(payload, "round") ?? evt.attempt;
    const prev = maxSeqByRound.get(round);
    if (prev === undefined || evt.seq > prev) {
      maxSeqByRound.set(round, evt.seq);
    }
  }
  return maxSeqByRound;
}

export interface DirectiveAssemblyContext {
  detail: WorkflowRunDetail;
  memberMap: ReadonlyMap<number, WorkflowSnapshotMember>;
  nodeById: ReadonlyMap<string, WorkflowRunNodeRecord>;
  revisionById: ReadonlyMap<number, WorkflowPlanRevisionRecord>;
  emittedRevisionIds: Set<number>;
  completedDirectiveSeqByRound: ReadonlyMap<number, number>;
  childIssues: readonly ChildIssueRecord[];
  barrierByKey: Map<string, TeamCollabChildBarrierItem>;
  feed: TeamCollabFeedItem[];
}

export function ensureBarrierItem(
  ctx: DirectiveAssemblyContext,
  node: WorkflowRunNodeRecord,
  timestampFallback: number,
): TeamCollabChildBarrierItem {
  const key = `node:${node.nodeId}`;
  const existing = ctx.barrierByKey.get(key);
  if (existing) {
    return existing;
  }
  const barrierKind =
    node.nodeType === "sub_workflow" ? "sub_workflow" : "child_issues";
  const cfgSubWorkflowId =
    ctx.detail.run.snapshot.execution.workflow?.nodes.find(
      (n) => n.id === node.nodeId,
    )?.subWorkflowId ?? null;
  const item: TeamCollabChildBarrierItem = {
    kind: "child_barrier",
    id: `barrier:${node.nodeId}:${node.attempt}`,
    barrierKind,
    node,
    timestamp: node.startedAt ?? timestampFallback,
    childRunId: null,
    subWorkflowId: barrierKind === "sub_workflow" ? cfgSubWorkflowId : null,
    nestingDepth:
      barrierKind === "sub_workflow" ? ctx.detail.run.nestingDepth + 1 : null,
    childRunStatus: null,
    summary: node.summary,
    activeStage: parseStageFromWaitingReason(node.waitingReason),
    totalChildren:
      barrierKind === "child_issues" ? ctx.childIssues.length : null,
    barrierReleased:
      barrierKind === "child_issues" && node.status === "succeeded",
    childIssues: barrierKind === "child_issues" ? [...ctx.childIssues] : [],
  };
  ctx.barrierByKey.set(key, item);
  ctx.feed.push(item);
  return item;
}

export function processExtendedWorkflowEvent(
  evt: WorkflowRunEventRecord,
  ctx: DirectiveAssemblyContext,
): boolean {
  const payload = isPlainRecord(evt.payload) ? evt.payload : null;
  const node = evt.nodeId ? ctx.nodeById.get(evt.nodeId) : undefined;
  const memberNameById = (id: number | null): string | null =>
    id != null ? (ctx.memberMap.get(id)?.member.name ?? null) : null;

  switch (evt.eventType) {
    case "directive_dispatched": {
      const fromId = readNum(payload, "fromMemberId");
      const targetId = readNum(payload, "targetMemberId");
      const targetName =
        readStr(payload, "targetMemberName") ?? memberNameById(targetId);
      const avatar = resolveMemberAvatarMeta(
        targetId,
        targetName,
        ctx.memberMap,
        true,
      );
      const round = readNum(payload, "round") ?? evt.attempt;
      const item: TeamCollabDirectiveItem = {
        kind: "directive",
        id: `directive:${evt.seq}`,
        eventType: "directive_dispatched",
        seq: evt.seq,
        timestamp: evt.createdAt,
        origin: resolveOrigin(readStr(payload, "origin")),
        fromMemberId: fromId,
        fromMemberName: memberNameById(fromId),
        targetMemberId: targetId,
        targetMemberName: targetName,
        memberAbbr: avatar.abbr,
        memberAvatarColor: avatar.avatarColor,
        sessionId: readNum(payload, "sessionId"),
        round,
        isCompleted:
          (ctx.completedDirectiveSeqByRound.get(round) ?? -1) > evt.seq,
        prompt: readStr(payload, "prompt"),
        summary: null,
        artifacts: [],
        tripReason: null,
        roundsUsed: null,
        maxDispatchRounds: null,
        consecutivePairRounds: readNum(payload, "consecutivePairRounds"),
      };
      ctx.feed.push(item);
      return true;
    }
    case "directive_completed": {
      const memberId = readNum(payload, "memberId");
      const memberName =
        readStr(payload, "memberName") ?? memberNameById(memberId);
      const avatar = resolveMemberAvatarMeta(
        memberId,
        memberName,
        ctx.memberMap,
        false,
      );
      const item: TeamCollabDirectiveItem = {
        kind: "directive",
        id: `directive:${evt.seq}`,
        eventType: "directive_completed",
        seq: evt.seq,
        timestamp: evt.createdAt,
        origin: "member",
        fromMemberId: memberId,
        fromMemberName: memberName,
        targetMemberId: memberId,
        targetMemberName: memberName,
        memberAbbr: avatar.abbr,
        memberAvatarColor: avatar.avatarColor,
        sessionId: null,
        round: readNum(payload, "round") ?? evt.attempt,
        prompt: null,
        summary: readStr(payload, "summary"),
        artifacts: readStringArray(payload, "artifacts"),
        tripReason: null,
        roundsUsed: null,
        maxDispatchRounds: null,
        consecutivePairRounds: null,
      };
      ctx.feed.push(item);
      return true;
    }
    case "circuit_breaker_tripped": {
      const fromId = readNum(payload, "fromMemberId");
      const toId = readNum(payload, "toMemberId");
      const item: TeamCollabDirectiveItem = {
        kind: "directive",
        id: `directive:${evt.seq}`,
        eventType: "circuit_breaker_tripped",
        seq: evt.seq,
        timestamp: evt.createdAt,
        origin: "engine",
        fromMemberId: fromId,
        fromMemberName: memberNameById(fromId),
        targetMemberId: toId,
        targetMemberName: memberNameById(toId),
        sessionId: null,
        round: evt.attempt,
        prompt: null,
        summary: null,
        artifacts: [],
        tripReason: readStr(payload, "tripReason"),
        roundsUsed: readNum(payload, "roundsUsed"),
        maxDispatchRounds: readNum(payload, "maxDispatchRounds"),
        consecutivePairRounds: readNum(payload, "consecutivePairRounds"),
      };
      ctx.feed.push(item);
      return true;
    }
    case "plan_revision_proposed": {
      const revId = readNum(payload, "revisionId");
      if (revId != null && !ctx.emittedRevisionIds.has(revId)) {
        const rev = ctx.revisionById.get(revId);
        if (rev) {
          ctx.emittedRevisionIds.add(revId);
          ctx.feed.push({
            kind: "plan_revision",
            id: `plan-rev:${revId}`,
            revision: rev,
            timestamp: evt.createdAt,
          });
        }
      }
      return true;
    }
    case "plan_revision_applied":
    case "plan_revision_rejected":
      return true;
    case "subworkflow_started": {
      if (!node) return true;
      const item = ensureBarrierItem(ctx, node, evt.createdAt);
      item.childRunId = readNum(payload, "childRunId") ?? item.childRunId;
      item.subWorkflowId =
        readNum(payload, "subWorkflowId") ?? item.subWorkflowId;
      item.nestingDepth = readNum(payload, "nestingDepth") ?? item.nestingDepth;
      return true;
    }
    case "subworkflow_finished": {
      if (!node) return true;
      const item = ensureBarrierItem(ctx, node, evt.createdAt);
      item.childRunId = readNum(payload, "childRunId") ?? item.childRunId;
      item.childRunStatus = readStr(payload, "status") ?? item.childRunStatus;
      item.summary = readStr(payload, "summary") ?? item.summary;
      return true;
    }
    case "child_stage_advanced": {
      if (!node) return true;
      const item = ensureBarrierItem(ctx, node, evt.createdAt);
      item.activeStage = readNum(payload, "stage") ?? item.activeStage;
      return true;
    }
    case "child_barrier_released": {
      if (!node) return true;
      const item = ensureBarrierItem(ctx, node, evt.createdAt);
      item.barrierReleased = true;
      item.totalChildren =
        readNum(payload, "totalChildren") ?? item.totalChildren;
      return true;
    }
    case "child_issue_created":
      return true;
    default:
      return false;
  }
}

export function finalizeExtendedCollabFeed(
  ctx: DirectiveAssemblyContext,
): void {
  for (const node of [...ctx.detail.nodes].sort(
    (a, b) => a.nodeOrder - b.nodeOrder,
  )) {
    if (!isBarrierNodeType(node)) continue;
    const isActiveOrDecided =
      node.status === "running" ||
      node.status === "waiting_approval" ||
      node.status === "waiting_children" ||
      node.status === "failed" ||
      node.status === "succeeded";
    if (isActiveOrDecided || node.attempt > 0) {
      ensureBarrierItem(ctx, node, node.updatedAt);
    }
  }

  for (const rev of ctx.revisionById.values()) {
    if (ctx.emittedRevisionIds.has(rev.id)) continue;
    ctx.emittedRevisionIds.add(rev.id);
    ctx.feed.push({
      kind: "plan_revision",
      id: `plan-rev:${rev.id}`,
      revision: rev,
      timestamp: rev.createdAt,
    });
  }
}
