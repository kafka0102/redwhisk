import type { WorkflowSnapshotMember } from "../../../../shared/commands/workflow-commands";
import type {
  WorkflowRunDetail,
  WorkflowRunEventRecord,
  WorkflowRunNodeRecord,
} from "../../../../shared/commands/workflow-run-commands";
import {
  isPlainRecord,
  readNumber,
  readString,
} from "./team-collab-slot-helpers";
import type {
  TeamCollabDirectiveAction,
  TeamCollabDirectiveItem,
  TeamCollabFeedItem,
} from "./team-collab-types";

export interface SplitFeedAtRunCompletionResult {
  preEvalFeed: TeamCollabFeedItem[];
  postEvalFeed: TeamCollabFeedItem[];
}

interface DirectiveSpan {
  startSeq: number;
  endSeq: number;
  isLeader: boolean;
}

const TECHNICAL_SUMMARY_PATTERNS: readonly RegExp[] = [
  /runId=/,
  /status=/,
  /revision=/,
  /activeNodeId=/,
  /attempt=/,
  /\bnd-[a-z0-9-]+/i,
  /\b(running|stale|succeeded|skipped)\b/i,
];

/**
 * 识别历史 Leader 指令汇报中的原始技术字段拼接文本。
 * 命中至少 2 项独立技术特征时返回 true，自然语言或仅含 0-1 项时返回 false。
 */
export function isTechnicalDirectiveSummary(
  summary: string | null | undefined,
): boolean {
  if (!summary) return false;
  let hits = 0;
  for (const pattern of TECHNICAL_SUMMARY_PATTERNS) {
    if (pattern.test(summary)) {
      hits += 1;
      if (hits >= 2) return true;
    }
  }
  return false;
}

/**
 * 判断相邻两条事件是否为同源、同目标、同归一化原因的 gate_decided(reject_to) + rework(human_reject)，
 * 命中时装配阶段合并为单条 rework 行以消除双行重复提示。
 */
export function shouldMergeRejectAndRework(
  prev: WorkflowRunEventRecord,
  curr: WorkflowRunEventRecord,
): boolean {
  if (prev.eventType !== "gate_decided" || curr.eventType !== "rework") {
    return false;
  }
  const prevPayload = isPlainRecord(prev.payload) ? prev.payload : null;
  const currPayload = isPlainRecord(curr.payload) ? curr.payload : null;
  if (readString(prevPayload, "action") !== "reject_to") return false;
  if (readString(currPayload, "trigger") !== "human_reject") return false;
  if (prev.nodeId !== curr.nodeId) return false;
  if (
    readString(prevPayload, "targetNodeId") !==
    readString(currPayload, "targetNodeId")
  ) {
    return false;
  }
  return (
    (readString(prevPayload, "reason") ?? "") ===
    (readString(currPayload, "reason") ?? "")
  );
}

function getReworkTriggerTarget(evt: WorkflowRunEventRecord): {
  isTrigger: boolean;
  targetNodeId: string | null;
} {
  const payload = isPlainRecord(evt.payload) ? evt.payload : null;
  if (evt.eventType === "rework") {
    return {
      isTrigger: readString(payload, "trigger") === "human_reject",
      targetNodeId: readString(payload, "targetNodeId") ?? evt.nodeId,
    };
  }
  if (evt.eventType === "gate_decided") {
    const action = readString(payload, "action");
    return {
      isTrigger: action === "reject_to" || action === "rerun",
      targetNodeId: readString(payload, "targetNodeId") ?? evt.nodeId,
    };
  }
  return { isTrigger: false, targetNodeId: null };
}

function extractDirectiveAction(
  evt: WorkflowRunEventRecord,
  nodeById: ReadonlyMap<string, WorkflowRunNodeRecord>,
  memberMap: ReadonlyMap<number, WorkflowSnapshotMember>,
): TeamCollabDirectiveAction | null {
  const payload = isPlainRecord(evt.payload) ? evt.payload : null;
  if (evt.eventType === "gate_decided") {
    const action = readString(payload, "action");
    if (action !== "reject_to" && action !== "rerun") return null;
  }
  if (evt.eventType === "gate_decided" || evt.eventType === "rework") {
    const targetNodeId = readString(payload, "targetNodeId");
    const targetNodeName = targetNodeId
      ? (nodeById.get(targetNodeId)?.name ?? null)
      : null;
    const nodeName = evt.nodeId
      ? (nodeById.get(evt.nodeId)?.name ?? null)
      : null;
    return {
      kind: "rerun_node",
      targetLabel: targetNodeName ?? nodeName ?? targetNodeId ?? "",
    };
  }
  if (evt.eventType === "directive_dispatched") {
    const origin = readString(payload, "origin");
    if (origin !== "leader" && origin !== "member") return null;
    const targetId = readNumber(payload, "targetMemberId");
    const targetLabel =
      readString(payload, "targetMemberName") ??
      (targetId != null
        ? (memberMap.get(targetId)?.member.name ?? null)
        : null) ??
      "";
    return { kind: "dispatch_member", targetLabel };
  }
  if (evt.eventType === "plan_revision_proposed") {
    return {
      kind: "plan_revision",
      targetLabel: readString(payload, "reason") ?? "",
    };
  }
  if (evt.eventType === "child_issue_created") {
    const num = readNumber(payload, "number");
    const title = readString(payload, "title");
    const targetLabel =
      num != null ? (title ? `#${num} ${title}` : `#${num}`) : (title ?? "");
    return { kind: "child_issue", targetLabel };
  }
  return null;
}

function collectDirectiveActions(
  sortedEvents: readonly WorkflowRunEventRecord[],
  startSeq: number,
  endSeq: number,
  nodeById: ReadonlyMap<string, WorkflowRunNodeRecord>,
  memberMap: ReadonlyMap<number, WorkflowSnapshotMember>,
): TeamCollabDirectiveAction[] {
  const actions: TeamCollabDirectiveAction[] = [];
  const seen = new Set<string>();
  for (const evt of sortedEvents) {
    if (evt.seq <= startSeq || evt.seq >= endSeq) continue;
    const action = extractDirectiveAction(evt, nodeById, memberMap);
    if (!action) continue;
    const key = `${action.kind}\0${action.targetLabel}`;
    if (seen.has(key)) continue;
    seen.add(key);
    actions.push(action);
  }
  return actions;
}

function collectSuppressedSlotKeys(
  sortedEvents: readonly WorkflowRunEventRecord[],
  spans: readonly DirectiveSpan[],
): Set<string> {
  const suppressed = new Set<string>();
  for (const span of spans) {
    if (!span.isLeader) continue;
    for (const evt of sortedEvents) {
      if (evt.seq <= span.startSeq || evt.seq >= span.endSeq) continue;
      const trigger = getReworkTriggerTarget(evt);
      if (!trigger.isTrigger || !trigger.targetNodeId) continue;
      for (const nextEvt of sortedEvents) {
        if (nextEvt.seq <= evt.seq || nextEvt.seq >= span.endSeq) continue;
        if (
          nextEvt.eventType === "node_started" &&
          nextEvt.nodeId === trigger.targetNodeId
        ) {
          suppressed.add(`${nextEvt.nodeId}:${nextEvt.attempt}`);
          break;
        }
      }
    }
  }
  return suppressed;
}

function isLeaderDirective(
  item: TeamCollabDirectiveItem,
  leaderMemberId?: number | null,
): boolean {
  return (
    item.origin === "leader" ||
    (leaderMemberId != null && item.targetMemberId === leaderMemberId)
  );
}

/**
 * 将 directive_completed 配对置前至同 round 最近未配对的 directive_dispatched 下方，
 * 聚合跨度内的确定性动作 actions，并标记由 Leader 指令重跑触发的新槽位 suppressReworkPrompt。
 */
export function reconcileDirectivePairingAndActions(
  feed: readonly TeamCollabFeedItem[],
  events: readonly WorkflowRunEventRecord[],
  nodeById: ReadonlyMap<string, WorkflowRunNodeRecord>,
  memberMap: ReadonlyMap<number, WorkflowSnapshotMember>,
  leaderMemberId?: number | null,
): TeamCollabFeedItem[] {
  const sortedEvents = [...events].sort((a, b) => a.seq - b.seq);
  const dispatchedPool: Array<{
    item: TeamCollabDirectiveItem;
    used: boolean;
  }> = [];
  const pairedCompletedByDispatchedSeq = new Map<
    number,
    TeamCollabDirectiveItem
  >();
  const movedCompletedIds = new Set<string>();
  const spans: DirectiveSpan[] = [];

  for (const item of feed) {
    if (item.kind !== "directive") continue;
    if (item.eventType === "directive_dispatched") {
      dispatchedPool.push({ item, used: false });
      continue;
    }
    if (item.eventType !== "directive_completed") continue;
    let matched: { item: TeamCollabDirectiveItem; used: boolean } | undefined;
    for (let i = dispatchedPool.length - 1; i >= 0; i -= 1) {
      const candidate = dispatchedPool[i];
      if (
        !candidate.used &&
        candidate.item.round === item.round &&
        candidate.item.seq < item.seq
      ) {
        matched = candidate;
        break;
      }
    }
    if (!matched) continue;
    matched.used = true;
    const actions = collectDirectiveActions(
      sortedEvents,
      matched.item.seq,
      item.seq,
      nodeById,
      memberMap,
    );
    const updatedCompleted: TeamCollabDirectiveItem =
      actions.length > 0 ? { ...item, actions } : item;
    pairedCompletedByDispatchedSeq.set(matched.item.seq, updatedCompleted);
    movedCompletedIds.add(item.id);
    spans.push({
      startSeq: matched.item.seq,
      endSeq: item.seq,
      isLeader: isLeaderDirective(matched.item, leaderMemberId),
    });
  }

  for (const entry of dispatchedPool) {
    if (entry.used) continue;
    spans.push({
      startSeq: entry.item.seq,
      endSeq: Number.POSITIVE_INFINITY,
      isLeader: isLeaderDirective(entry.item, leaderMemberId),
    });
  }

  const suppressedSlotKeys = collectSuppressedSlotKeys(sortedEvents, spans);
  const reordered: TeamCollabFeedItem[] = [];
  for (const item of feed) {
    if (
      item.kind === "directive" &&
      item.eventType === "directive_completed" &&
      movedCompletedIds.has(item.id)
    ) {
      continue;
    }
    if (
      item.kind === "member_slot" &&
      suppressedSlotKeys.has(`${item.nodeId}:${item.attempt}`)
    ) {
      reordered.push({ ...item, suppressReworkPrompt: true });
      continue;
    }
    reordered.push(item);
    if (
      item.kind === "directive" &&
      item.eventType === "directive_dispatched"
    ) {
      const paired = pairedCompletedByDispatchedSeq.get(item.seq);
      if (paired) {
        reordered.push(paired);
      }
    }
  }
  return reordered;
}

/**
 * 按 run_finished 事件（无则回退 detail.run.finishedAt）将时间轴切分为评分卡前/后两段，
 * 仅将终态锚点之后的 directive（及与其紧邻配对的 directive_completed）放入 postEvalFeed。
 */
export function splitFeedAtRunCompletion(
  feed: readonly TeamCollabFeedItem[],
  events: readonly WorkflowRunEventRecord[],
  detail: WorkflowRunDetail,
): SplitFeedAtRunCompletionResult {
  let lastFinishedEvent: WorkflowRunEventRecord | null = null;
  for (const evt of events) {
    if (evt.eventType !== "run_finished") continue;
    if (!lastFinishedEvent || evt.seq > lastFinishedEvent.seq) {
      lastFinishedEvent = evt;
    }
  }

  let anchorSeq: number | null = null;
  let anchorTs: number | null = null;
  if (lastFinishedEvent) {
    anchorSeq = lastFinishedEvent.seq;
  } else if (detail.run.finishedAt != null) {
    anchorTs = detail.run.finishedAt;
  } else {
    return { preEvalFeed: [...feed], postEvalFeed: [] };
  }

  const preEvalFeed: TeamCollabFeedItem[] = [];
  const postEvalFeed: TeamCollabFeedItem[] = [];
  let prevItem: TeamCollabFeedItem | null = null;
  let prevDirectiveInPost = false;

  for (const item of feed) {
    if (item.kind !== "directive") {
      preEvalFeed.push(item);
      prevItem = item;
      prevDirectiveInPost = false;
      continue;
    }
    const isPairedCompletedFollowUp =
      item.eventType === "directive_completed" &&
      prevItem?.kind === "directive" &&
      prevItem.eventType === "directive_dispatched" &&
      prevItem.round === item.round &&
      prevItem.seq < item.seq;
    const goesPost: boolean = isPairedCompletedFollowUp
      ? prevDirectiveInPost
      : anchorSeq != null
        ? item.seq > anchorSeq
        : item.timestamp > (anchorTs as number);
    if (goesPost) {
      postEvalFeed.push(item);
    } else {
      preEvalFeed.push(item);
    }
    prevItem = item;
    prevDirectiveInPost = goesPost;
  }

  return { preEvalFeed, postEvalFeed };
}
