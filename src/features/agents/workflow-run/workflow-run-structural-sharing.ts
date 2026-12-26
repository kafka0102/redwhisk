import type {
  WorkflowRunDetail,
  WorkflowRunNodeRecord,
  WorkflowRunRecord,
} from "../../../shared/commands/workflow-run-commands";
import type { AgentSessionListItem } from "../agent-session-commands";
import {
  computeWorkflowRunsProjection,
  type ComputedWorkflowRunsProjection,
  type ProjectWorkflowRunsInput,
  type WorkflowRunsProjectionResult,
} from "./workflow-run-projection";

function areJsonValuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    return true;
  }
  if (
    a === null ||
    b === null ||
    typeof a !== "object" ||
    typeof b !== "object"
  ) {
    return false;
  }
  const aIsArray = Array.isArray(a);
  if (aIsArray || Array.isArray(b)) {
    if (!aIsArray || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i += 1) {
      if (!areJsonValuesEqual(a[i], b[i])) {
        return false;
      }
    }
    return true;
  }
  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  const keysA = Object.keys(recA);
  if (keysA.length !== Object.keys(recB).length) {
    return false;
  }
  for (const key of keysA) {
    if (
      !Object.prototype.hasOwnProperty.call(recB, key) ||
      !areJsonValuesEqual(recA[key], recB[key])
    ) {
      return false;
    }
  }
  return true;
}

function areObjectsEqual(
  prev: object,
  next: object,
  deepKey?: string,
): boolean {
  if (prev === next) {
    return true;
  }
  const prevRec = prev as Record<string, unknown>;
  const nextRec = next as Record<string, unknown>;
  const prevKeys = Object.keys(prevRec);
  if (prevKeys.length !== Object.keys(nextRec).length) {
    return false;
  }
  for (const key of prevKeys) {
    if (!Object.prototype.hasOwnProperty.call(nextRec, key)) {
      return false;
    }
    const equal =
      key === deepKey
        ? areJsonValuesEqual(prevRec[key], nextRec[key])
        : Object.is(prevRec[key], nextRec[key]);
    if (!equal) {
      return false;
    }
  }
  return true;
}

function mergeWorkflowRunNodes(
  prevNodes: WorkflowRunNodeRecord[],
  nextNodes: WorkflowRunNodeRecord[],
): WorkflowRunNodeRecord[] {
  if (prevNodes === nextNodes) {
    return prevNodes;
  }
  const prevByNodeId = new Map<string, WorkflowRunNodeRecord>();
  for (const node of prevNodes) {
    prevByNodeId.set(node.nodeId, node);
  }
  let allSame = prevNodes.length === nextNodes.length;
  const merged = nextNodes.map((nextNode, index) => {
    const prevNode = prevByNodeId.get(nextNode.nodeId);
    const entry =
      prevNode && areObjectsEqual(prevNode, nextNode, "gateResult")
        ? prevNode
        : nextNode;
    if (allSame && entry !== prevNodes[index]) {
      allSame = false;
    }
    return entry;
  });
  return allSame ? prevNodes : merged;
}

function areDetailExtraFieldsEqual(
  prevDetail: WorkflowRunDetail,
  nextDetail: WorkflowRunDetail,
): boolean {
  const prevRec = prevDetail as unknown as Record<string, unknown>;
  const nextRec = nextDetail as unknown as Record<string, unknown>;
  const prevKeys = Object.keys(prevRec);
  if (prevKeys.length !== Object.keys(nextRec).length) {
    return false;
  }
  for (const key of prevKeys) {
    if (key === "run" || key === "nodes") continue;
    if (
      !Object.prototype.hasOwnProperty.call(nextRec, key) ||
      !Object.is(prevRec[key], nextRec[key])
    ) {
      return false;
    }
  }
  return true;
}

function mergeWorkflowRunDetail(
  prevDetail: WorkflowRunDetail,
  nextDetail: WorkflowRunDetail,
): WorkflowRunDetail {
  if (prevDetail === nextDetail) {
    return prevDetail;
  }
  const run: WorkflowRunRecord = areObjectsEqual(
    prevDetail.run,
    nextDetail.run,
    "snapshot",
  )
    ? prevDetail.run
    : nextDetail.run;
  const nodes = mergeWorkflowRunNodes(prevDetail.nodes, nextDetail.nodes);
  if (
    run === prevDetail.run &&
    nodes === prevDetail.nodes &&
    areDetailExtraFieldsEqual(prevDetail, nextDetail)
  ) {
    return prevDetail;
  }
  return { ...nextDetail, run, nodes };
}

/** 按 run.id 对齐并复用未变更的 WorkflowRunDetail、run（含 snapshot 深比较）与 node（含 gateResult 深比较）。 */
export function mergeWorkflowRunsWithStructuralSharing(
  prev: WorkflowRunDetail[],
  next: WorkflowRunDetail[],
): WorkflowRunDetail[] {
  if (prev === next) {
    return prev;
  }
  if (prev.length === 0 && next.length === 0) {
    return prev;
  }
  const prevById = new Map<number, WorkflowRunDetail>();
  for (const detail of prev) {
    prevById.set(detail.run.id, detail);
  }
  let allSame = prev.length === next.length;
  const merged = next.map((nextDetail, index) => {
    const prevDetail = prevById.get(nextDetail.run.id);
    const entry = prevDetail
      ? mergeWorkflowRunDetail(prevDetail, nextDetail)
      : nextDetail;
    if (allSame && entry !== prev[index]) {
      allSame = false;
    }
    return entry;
  });
  return allSame ? prev : merged;
}

function reuseRecordEntries<T extends object>(
  prev: Record<number, T>,
  next: Record<number, T>,
  shallowCompare: boolean,
): Record<number, T> {
  const prevKeys = Object.keys(prev);
  const nextKeys = Object.keys(next);
  let allSame = prevKeys.length === nextKeys.length;
  const merged: Record<number, T> = {};
  for (const key of nextKeys) {
    const numKey = Number(key);
    const nextVal = next[numKey];
    const hasPrev = Object.prototype.hasOwnProperty.call(prev, key);
    const prevVal = hasPrev ? prev[numKey] : undefined;
    const isSame =
      prevVal !== undefined &&
      (shallowCompare
        ? areObjectsEqual(prevVal, nextVal)
        : prevVal === nextVal);
    merged[numKey] = isSame ? prevVal : nextVal;
    if (allSame && (!hasPrev || merged[numKey] !== prevVal)) {
      allSame = false;
    }
  }
  return allSame ? prev : merged;
}

function reuseSet<T>(prev: ReadonlySet<T>, next: Set<T>): Set<T> {
  if (prev.size === next.size) {
    let allSame = true;
    for (const item of next) {
      if (!prev.has(item)) {
        allSame = false;
        break;
      }
    }
    if (allSame) {
      return prev as Set<T>;
    }
  }
  return next;
}

function reuseProjectedSessions(
  prev: AgentSessionListItem[],
  next: AgentSessionListItem[],
): AgentSessionListItem[] {
  const prevById = new Map<number, AgentSessionListItem>();
  for (const item of prev) {
    prevById.set(item.sessionId, item);
  }
  let allSame = prev.length === next.length;
  const merged = next.map((nextItem, index) => {
    const prevItem = prevById.get(nextItem.sessionId);
    const entry =
      prevItem && areObjectsEqual(prevItem, nextItem) ? prevItem : nextItem;
    if (allSame && entry !== prev[index]) {
      allSame = false;
    }
    return entry;
  });
  return allSame ? prev : merged;
}

function areToPrimaryMapsEqual(
  prev: Map<number, { runId: number; displayId: number }>,
  next: Map<number, { runId: number; displayId: number }>,
): boolean {
  if (prev.size !== next.size) {
    return false;
  }
  for (const [sid, nextVal] of next) {
    const prevVal = prev.get(sid);
    if (
      !prevVal ||
      prevVal.runId !== nextVal.runId ||
      prevVal.displayId !== nextVal.displayId
    ) {
      return false;
    }
  }
  return true;
}

function reuseWorkflowRunsProjection(
  previous: ComputedWorkflowRunsProjection,
  computed: ComputedWorkflowRunsProjection,
): WorkflowRunsProjectionResult {
  const prev = previous.result;
  const next = computed.result;
  const projectedSessions = reuseProjectedSessions(
    prev.projectedSessions,
    next.projectedSessions,
  );
  const hiddenSessionIds = reuseSet(
    prev.hiddenSessionIds,
    next.hiddenSessionIds as Set<number>,
  );
  const executionMetaBySessionId = reuseRecordEntries(
    prev.executionMetaBySessionId,
    next.executionMetaBySessionId,
    true,
  );
  const teamMembersBySessionId = reuseRecordEntries(
    prev.teamMembersBySessionId,
    next.teamMembersBySessionId,
    false,
  );
  const externalWaitingConfirmSessionIds = reuseSet(
    prev.externalWaitingConfirmSessionIds,
    next.externalWaitingConfirmSessionIds,
  );
  const runsByDisplaySessionId = reuseRecordEntries(
    prev.runsByDisplaySessionId,
    next.runsByDisplaySessionId,
    false,
  );
  const resolveDisplaySessionId = areToPrimaryMapsEqual(
    previous.toPrimary,
    computed.toPrimary,
  )
    ? prev.resolveDisplaySessionId
    : next.resolveDisplaySessionId;

  if (
    projectedSessions === prev.projectedSessions &&
    hiddenSessionIds === prev.hiddenSessionIds &&
    executionMetaBySessionId === prev.executionMetaBySessionId &&
    teamMembersBySessionId === prev.teamMembersBySessionId &&
    externalWaitingConfirmSessionIds ===
      prev.externalWaitingConfirmSessionIds &&
    runsByDisplaySessionId === prev.runsByDisplaySessionId &&
    resolveDisplaySessionId === prev.resolveDisplaySessionId
  ) {
    return prev;
  }

  return {
    projectedSessions,
    hiddenSessionIds,
    executionMetaBySessionId,
    teamMembersBySessionId,
    externalWaitingConfirmSessionIds,
    runsByDisplaySessionId,
    resolveDisplaySessionId,
  };
}

/** 创建带结构共享缓存的工作流投影器，通过闭包持有上次投影结果与 toPrimary 映射。 */
export function createWorkflowRunsProjector(): (
  input: ProjectWorkflowRunsInput,
) => WorkflowRunsProjectionResult {
  let previous: ComputedWorkflowRunsProjection | null = null;
  return (input: ProjectWorkflowRunsInput): WorkflowRunsProjectionResult => {
    const computed = computeWorkflowRunsProjection(input, previous?.result);
    if (!previous) {
      previous = computed;
      return computed.result;
    }
    const result = reuseWorkflowRunsProjection(previous, computed);
    previous = {
      result,
      toPrimary:
        result.resolveDisplaySessionId ===
        previous.result.resolveDisplaySessionId
          ? previous.toPrimary
          : computed.toPrimary,
    };
    return result;
  };
}
