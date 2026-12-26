// 消息流可变草稿（TimelineDraft）与写时拷贝索引维护。
//
// 为 `HYDRATE`（从空数组原地线性构建）与 `EVENT` / `EVENT_BATCH`（写时拷贝复用）
// 提供统一的 O(1) 查找与增量更新原语，避免全数组扫描和逐事件整表拷贝。

import type { AgentTimelineItem } from "../agent-stream-types";
import { FOLD_HOT_TURN_LIMIT } from "./message-stream-fold";
import type {
  MessageStreamEntry,
  SubagentRosterEntry,
} from "./message-stream-types";

const EMPTY_EXPANDED_IDS: ReadonlySet<string> = new Set();

export type IndexedEntryKind =
  | "assistant_message"
  | "user_message"
  | "tool_call";

export interface TimelineDraft {
  entries: MessageStreamEntry[];
  entriesOwned: boolean;
  subagents: SubagentRosterEntry[];
  subagentsOwned: boolean;
  expandedEntryIdSet: ReadonlySet<string>;
  entriesIndexed: boolean;
  subagentsIndexed: boolean;
  indexByScopedId: Map<string, number>;
  hasUserMessage: boolean;
  turnBoundaryPositions: number[];
  runningCollabIndices: Set<number>;
  optimisticUserIndices: number[];
  subagentIndexById: Map<string, number>;
  maxSubagentOrder: number;
}

export function scopedEntryKey(kind: IndexedEntryKind, id: string): string {
  return `${kind}:${id}`;
}

function entryIndexKey(entry: MessageStreamEntry): string | null {
  if (
    entry.kind === "assistant_message" ||
    entry.kind === "user_message" ||
    entry.kind === "tool_call"
  ) {
    return scopedEntryKey(entry.kind, entry.id);
  }
  return null;
}

function isRunningCollabLaunch(entry: MessageStreamEntry): boolean {
  return (
    entry.item.type === "tool_call" &&
    entry.item.status === "running" &&
    entry.item.detail.type === "collab_agent"
  );
}

function isOptimisticUserEntry(entry: MessageStreamEntry): boolean {
  return (
    entry.kind === "user_message" &&
    entry.item.type === "user_message" &&
    entry.id.startsWith("optimistic-")
  );
}

export function createEmptyTimelineDraft(): TimelineDraft {
  return {
    entries: [],
    entriesOwned: true,
    subagents: [],
    subagentsOwned: true,
    expandedEntryIdSet: EMPTY_EXPANDED_IDS,
    entriesIndexed: true,
    subagentsIndexed: true,
    indexByScopedId: new Map(),
    hasUserMessage: false,
    turnBoundaryPositions: [],
    runningCollabIndices: new Set(),
    optimisticUserIndices: [],
    subagentIndexById: new Map(),
    maxSubagentOrder: 0,
  };
}

export function createCopyOnWriteDraft(
  entries: MessageStreamEntry[],
  subagents: SubagentRosterEntry[],
  expandedEntryIds: readonly string[],
): TimelineDraft {
  return {
    entries,
    entriesOwned: false,
    subagents,
    subagentsOwned: false,
    expandedEntryIdSet:
      expandedEntryIds.length > 0
        ? new Set(expandedEntryIds)
        : EMPTY_EXPANDED_IDS,
    entriesIndexed: false,
    subagentsIndexed: false,
    indexByScopedId: new Map(),
    hasUserMessage: false,
    turnBoundaryPositions: [],
    runningCollabIndices: new Set(),
    optimisticUserIndices: [],
    subagentIndexById: new Map(),
    maxSubagentOrder: 0,
  };
}

function ensureMutableEntries(draft: TimelineDraft): void {
  if (!draft.entriesOwned) {
    draft.entries = draft.entries.slice();
    draft.entriesOwned = true;
  }
}

export function ensureMutableSubagents(draft: TimelineDraft): void {
  if (!draft.subagentsOwned) {
    draft.subagents = draft.subagents.slice();
    draft.subagentsOwned = true;
  }
}

export function ensureEntriesIndexed(draft: TimelineDraft): void {
  if (draft.entriesIndexed) {
    return;
  }
  const indexByScopedId = draft.indexByScopedId;
  const turnBoundaryPositions = draft.turnBoundaryPositions;
  const runningCollabIndices = draft.runningCollabIndices;
  const optimisticUserIndices = draft.optimisticUserIndices;
  let hasUserMessage = false;
  for (let i = 0; i < draft.entries.length; i += 1) {
    const entry = draft.entries[i];
    const key = entryIndexKey(entry);
    if (key !== null) {
      indexByScopedId.set(key, i);
    }
    if (entry.kind === "user_message") {
      hasUserMessage = true;
      if (isOptimisticUserEntry(entry)) {
        optimisticUserIndices.push(i);
      }
    } else if (entry.kind === "turn_boundary") {
      turnBoundaryPositions.push(i);
    } else if (isRunningCollabLaunch(entry)) {
      runningCollabIndices.add(i);
    }
  }
  draft.hasUserMessage = hasUserMessage;
  draft.entriesIndexed = true;
}

export function ensureSubagentsIndexed(draft: TimelineDraft): void {
  if (draft.subagentsIndexed) {
    return;
  }
  let maxOrder = 0;
  for (let i = 0; i < draft.subagents.length; i += 1) {
    const entry = draft.subagents[i];
    draft.subagentIndexById.set(entry.id, i);
    if (entry.lastActivityOrder != null && entry.lastActivityOrder > maxOrder) {
      maxOrder = entry.lastActivityOrder;
    }
    if (entry.endedOrder != null && entry.endedOrder > maxOrder) {
      maxOrder = entry.endedOrder;
    }
  }
  draft.maxSubagentOrder = maxOrder;
  draft.subagentsIndexed = true;
}

export function pushEntry(
  draft: TimelineDraft,
  entry: MessageStreamEntry,
): void {
  ensureMutableEntries(draft);
  const index = draft.entries.length;
  draft.entries.push(entry);
  if (!draft.entriesIndexed) {
    return;
  }
  const key = entryIndexKey(entry);
  if (key !== null) {
    draft.indexByScopedId.set(key, index);
  }
  if (entry.kind === "user_message") {
    draft.hasUserMessage = true;
    if (isOptimisticUserEntry(entry)) {
      draft.optimisticUserIndices.push(index);
    }
  } else if (entry.kind === "turn_boundary") {
    draft.turnBoundaryPositions.push(index);
  } else if (isRunningCollabLaunch(entry)) {
    draft.runningCollabIndices.add(index);
  }
}

export function replaceEntryAt(
  draft: TimelineDraft,
  index: number,
  entry: MessageStreamEntry,
): void {
  ensureEntriesIndexed(draft);
  const previous = draft.entries[index];
  ensureMutableEntries(draft);
  draft.entries[index] = entry;
  const prevKey = entryIndexKey(previous);
  const nextKey = entryIndexKey(entry);
  if (
    prevKey !== null &&
    prevKey !== nextKey &&
    draft.indexByScopedId.get(prevKey) === index
  ) {
    draft.indexByScopedId.delete(prevKey);
  }
  if (nextKey !== null) {
    draft.indexByScopedId.set(nextKey, index);
  }
  if (entry.kind === "user_message") {
    draft.hasUserMessage = true;
  }
  if (isRunningCollabLaunch(entry)) {
    draft.runningCollabIndices.add(index);
  } else {
    draft.runningCollabIndices.delete(index);
  }
  const wasOpt = isOptimisticUserEntry(previous);
  const isOpt = isOptimisticUserEntry(entry);
  if (wasOpt && !isOpt) {
    const pos = draft.optimisticUserIndices.indexOf(index);
    if (pos >= 0) {
      draft.optimisticUserIndices.splice(pos, 1);
    }
  } else if (!wasOpt && isOpt) {
    let insertAt = draft.optimisticUserIndices.length;
    while (insertAt > 0 && draft.optimisticUserIndices[insertAt - 1] > index) {
      insertAt -= 1;
    }
    draft.optimisticUserIndices.splice(insertAt, 0, index);
  }
}

/**
 * 将非尾条目移至尾部并写入新值，同步维护受影响后缀区间的所有索引。
 */
export function moveEntryToTail(
  draft: TimelineDraft,
  index: number,
  entry: MessageStreamEntry,
): void {
  ensureEntriesIndexed(draft);
  const last = draft.entries.length - 1;
  if (index === last) {
    replaceEntryAt(draft, index, entry);
    return;
  }
  const previous = draft.entries[index];
  ensureMutableEntries(draft);
  for (let pos = index; pos < last; pos += 1) {
    draft.entries[pos] = draft.entries[pos + 1];
  }
  draft.entries[last] = entry;

  const prevKey = entryIndexKey(previous);
  const nextKey = entryIndexKey(entry);
  if (
    prevKey !== null &&
    prevKey !== nextKey &&
    draft.indexByScopedId.get(prevKey) === index
  ) {
    draft.indexByScopedId.delete(prevKey);
  }
  for (let pos = index; pos < last; pos += 1) {
    const moved = draft.entries[pos];
    const key = entryIndexKey(moved);
    if (key !== null && draft.indexByScopedId.get(key) === pos + 1) {
      draft.indexByScopedId.set(key, pos);
    }
  }
  if (nextKey !== null) {
    draft.indexByScopedId.set(nextKey, last);
  }
  if (entry.kind === "user_message") {
    draft.hasUserMessage = true;
  }

  for (let i = draft.turnBoundaryPositions.length - 1; i >= 0; i -= 1) {
    if (draft.turnBoundaryPositions[i] <= index) {
      break;
    }
    draft.turnBoundaryPositions[i] -= 1;
  }

  const nextIsRunningCollab = isRunningCollabLaunch(entry);
  if (draft.runningCollabIndices.size > 0 || nextIsRunningCollab) {
    let needsRebuild = nextIsRunningCollab;
    if (!needsRebuild) {
      for (const idx of draft.runningCollabIndices) {
        if (idx >= index) {
          needsRebuild = true;
          break;
        }
      }
    }
    if (needsRebuild) {
      const updated = new Set<number>();
      for (const idx of draft.runningCollabIndices) {
        if (idx < index) {
          updated.add(idx);
        } else if (idx > index) {
          updated.add(idx - 1);
        }
      }
      if (nextIsRunningCollab) {
        updated.add(last);
      }
      draft.runningCollabIndices = updated;
    }
  }

  const nextIsOpt = isOptimisticUserEntry(entry);
  if (draft.optimisticUserIndices.length > 0 || nextIsOpt) {
    let write = 0;
    for (let i = 0; i < draft.optimisticUserIndices.length; i += 1) {
      const idx = draft.optimisticUserIndices[i];
      if (idx === index) {
        continue;
      }
      draft.optimisticUserIndices[write] = idx > index ? idx - 1 : idx;
      write += 1;
    }
    draft.optimisticUserIndices.length = write;
    if (nextIsOpt) {
      draft.optimisticUserIndices.push(last);
    }
  }
}

export function appendTurnBoundaryToDraft(
  draft: TimelineDraft,
  turnId: string | null,
): void {
  const id = `turn:${turnId ?? "unknown"}`;
  const last = draft.entries[draft.entries.length - 1];
  if (last?.kind === "turn_boundary" && last.id === id) {
    return;
  }
  pushEntry(draft, {
    id,
    kind: "turn_boundary",
    item: { type: "compaction", status: "completed" },
  });
}

export function isColdCollapsibleInDraft(
  draft: TimelineDraft,
  entryIndex: number,
): boolean {
  const turns = draft.turnBoundaryPositions.length;
  if (turns <= FOLD_HOT_TURN_LIMIT) {
    return false;
  }
  const hotStart = draft.turnBoundaryPositions[turns - FOLD_HOT_TURN_LIMIT];
  return entryIndex < hotStart;
}

export function closeEndedCollabLaunchesInDraft(
  draft: TimelineDraft,
  item: AgentTimelineItem,
): void {
  if (item.type !== "subagent_roster" || item.status !== "ended") {
    return;
  }
  if (draft.entries.length === 0) {
    return;
  }
  ensureEntriesIndexed(draft);
  if (draft.runningCollabIndices.size === 0) {
    return;
  }
  const subagentId = item.subagentId;
  const toClose: Array<{
    index: number;
    entry: MessageStreamEntry;
    item: Extract<AgentTimelineItem, { type: "tool_call" }>;
  }> = [];
  for (const index of draft.runningCollabIndices) {
    const entry = draft.entries[index];
    if (
      entry.item.type === "tool_call" &&
      entry.item.status === "running" &&
      entry.item.detail.type === "collab_agent" &&
      entry.item.detail.receiverThreadIds.includes(subagentId)
    ) {
      toClose.push({ index, entry, item: entry.item });
    }
  }
  if (toClose.length === 0) {
    return;
  }
  ensureMutableEntries(draft);
  for (const { index, entry, item: toolItem } of toClose) {
    draft.entries[index] = {
      ...entry,
      item: { ...toolItem, status: "canceled" },
    };
    draft.runningCollabIndices.delete(index);
  }
}
