// 结构化消息流向上分页历史合并纯函数。
//
// 处理 `PREPEND_HISTORY`：把更早一页的历史条目安全拼到现有消息流头部，
// 避免跨页边界 `tool_call`（如前页 running + 当前页 completed）重复渲染或终态降级，
// 生成不与 `local-*` 冲突的稳定 id，并仅以非破坏方式补全子智能体花名册元数据。

import type {
  AgentTimelineItem,
  TimelineHistoryItem,
} from "../agent-stream-types";
import { stripToolCallBody } from "./message-stream-fold";
import {
  applyWindowBudgetToState,
  maxValidLogOffset,
  mergeSubagentSummariesIntoRoster,
} from "./message-stream-memory";
import { isEmptyToolCall } from "./message-stream-tool-call-empty";
import { mergeToolCallDetail } from "./message-stream-tool-detail";
import type {
  MessageStreamAction,
  MessageStreamEntry,
  MessageStreamState,
  SubagentRosterEntry,
} from "./message-stream-types";

type PrependHistoryAction = Extract<
  MessageStreamAction,
  { type: "PREPEND_HISTORY" }
>;

export function asHistoryItem(
  value: AgentTimelineItem | TimelineHistoryItem,
): TimelineHistoryItem {
  if ("type" in value) {
    return { item: value };
  }
  return value;
}

export function scopedTimelineId(
  id: string,
  subagentId: string | undefined,
): string {
  return subagentId ? `${subagentId}:${id}` : id;
}

function turnBoundaryId(turnId: string | null): string {
  return `turn:${turnId ?? "unknown"}`;
}

export function appendTurnBoundary(
  entries: MessageStreamEntry[],
  turnId: string | null,
): MessageStreamEntry[] {
  const last = entries[entries.length - 1];
  if (last?.kind === "turn_boundary" && last.id === turnBoundaryId(turnId)) {
    return entries;
  }
  return [
    ...entries,
    {
      id: turnBoundaryId(turnId),
      kind: "turn_boundary",
      item: { type: "compaction", status: "completed" },
    },
  ];
}

export function messageIdOf(item: AgentTimelineItem): string | null {
  switch (item.type) {
    case "assistant_message":
    case "user_message":
      return item.messageId ?? null;
    default:
      return null;
  }
}

export function isEmptyPrependItem(item: AgentTimelineItem): boolean {
  switch (item.type) {
    case "user_message":
      return (
        item.text.trim().length === 0 && (item.attachments?.length ?? 0) === 0
      );
    case "assistant_message":
    case "reasoning":
      return item.text.trim().length === 0;
    case "tool_call":
      return isEmptyToolCall(item);
    case "todo":
      return item.items.length === 0;
    case "error":
      return item.message.trim().length === 0;
    default:
      return false;
  }
}

function historyFallbackId(
  logOffset: number | null | undefined,
  index: number,
  usedIds: Set<string>,
): string {
  const base =
    logOffset != null ? `history-${logOffset}` : `history-idx-${index}`;
  if (!usedIds.has(base)) {
    return base;
  }
  let suffix = index;
  let candidate = `${base}-${suffix}`;
  while (usedIds.has(candidate)) {
    suffix += 1;
    candidate = `${base}-${suffix}`;
  }
  return candidate;
}

function deriveHistoryEntryId(
  item: AgentTimelineItem,
  logOffset: number | null | undefined,
  index: number,
  usedIds: Set<string>,
): string {
  switch (item.type) {
    case "assistant_message":
      return item.messageId
        ? scopedTimelineId(item.messageId, item.subagentId)
        : historyFallbackId(logOffset, index, usedIds);
    case "user_message":
      return item.messageId ?? historyFallbackId(logOffset, index, usedIds);
    case "tool_call":
      return scopedTimelineId(item.callId, item.subagentId);
    default:
      return historyFallbackId(logOffset, index, usedIds);
  }
}

function entryWithOptionalOffset(
  entry: MessageStreamEntry,
  logOffset: number | null | undefined,
): MessageStreamEntry {
  return logOffset != null ? { ...entry, logOffset } : entry;
}

function enrichExistingToolCall(
  existing: MessageStreamEntry,
  existingItem: Extract<AgentTimelineItem, { type: "tool_call" }>,
  olderItem: Extract<AgentTimelineItem, { type: "tool_call" }>,
): MessageStreamEntry {
  const existingDetail = existingItem.detail;
  const mergedDetail = mergeToolCallDetail(
    stripToolCallBody(olderItem.detail),
    existingDetail,
  );
  const existingName = existingItem.name;
  const keepOlderName =
    existingName.trim().length === 0 ||
    existingName.trim().toLowerCase() === "tool";
  const nextName =
    keepOlderName && olderItem.name.trim().length > 0
      ? olderItem.name
      : existingName;
  const detailUnchanged =
    JSON.stringify(mergedDetail) === JSON.stringify(existingDetail);
  if (detailUnchanged && nextName === existingName) {
    return existing;
  }
  return {
    ...existing,
    item: {
      ...existingItem,
      name: nextName,
      detail: mergedDetail,
    },
  };
}

function mergeSubagentMetadataOnly(
  existingRoster: SubagentRosterEntry[],
  item: AgentTimelineItem,
): SubagentRosterEntry[] {
  if (item.type !== "tool_call") {
    return existingRoster;
  }
  let next = existingRoster;
  if (item.detail.type === "collab_agent") {
    const prompt = item.detail.prompt?.trim() ? item.detail.prompt : null;
    if (!prompt) {
      return next;
    }
    for (const rawId of item.detail.receiverThreadIds) {
      const id = rawId.trim();
      if (!id) {
        continue;
      }
      const index = next.findIndex((entry) => entry.id === id);
      if (index < 0 || next[index].prompt) {
        continue;
      }
      const copy = next.slice();
      copy[index] = { ...copy[index], prompt };
      next = copy;
    }
  }
  return next;
}

/** 将更早一页历史合并至 `state.entries` 头部，保持跨页去重且不回退已有终态。 */
export function prependEarlierHistory(
  state: MessageStreamState,
  action: PrependHistoryAction,
): MessageStreamState {
  const earliestLogOffset =
    action.hasEarlier === true && action.windowStartOffset != null
      ? action.windowStartOffset
      : null;
  const hasEarlier = earliestLogOffset !== null;
  const currentEntries = state.entries.slice();
  const existingToolIndexById = new Map<
    string,
    { index: number; item: Extract<AgentTimelineItem, { type: "tool_call" }> }
  >();
  const existingMessageIds = new Set<string>();
  const usedIds = new Set<string>();

  for (let index = 0; index < currentEntries.length; index += 1) {
    const entry = currentEntries[index];
    usedIds.add(entry.id);
    if (entry.item.type === "tool_call") {
      existingToolIndexById.set(entry.id, { index, item: entry.item });
    } else if (messageIdOf(entry.item) !== null) {
      existingMessageIds.add(`${entry.kind}:${entry.id}`);
    }
  }

  let subagents = state.subagents;
  let prepended: MessageStreamEntry[] = [];
  const prependedToolIndexById = new Map<string, number>();
  const prependedMessageIndexByKey = new Map<string, number>();
  let currentTurnId: string | null = null;

  for (let index = 0; index < action.items.length; index += 1) {
    const historyItem = asHistoryItem(action.items[index]);
    const item = historyItem.item;
    if (item.type === "subagent_roster") {
      continue;
    }
    subagents = mergeSubagentMetadataOnly(subagents, item);
    if (isEmptyPrependItem(item)) {
      continue;
    }
    const markedTurn = historyItem.turnId ?? null;
    if (markedTurn !== null && markedTurn !== currentTurnId) {
      currentTurnId = markedTurn;
      prepended = appendTurnBoundary(prepended, markedTurn);
    }

    const entryId = deriveHistoryEntryId(
      item,
      historyItem.logOffset,
      index,
      usedIds,
    );
    if (item.type === "tool_call") {
      const existingTool = existingToolIndexById.get(entryId);
      if (existingTool !== undefined) {
        currentEntries[existingTool.index] = enrichExistingToolCall(
          currentEntries[existingTool.index],
          existingTool.item,
          item,
        );
        continue;
      }
      const prevIdx = prependedToolIndexById.get(entryId);
      if (prevIdx !== undefined) {
        const previous = prepended[prevIdx];
        if (previous.item.type === "tool_call") {
          const mergedDetail = mergeToolCallDetail(
            previous.item.detail,
            item.detail,
          );
          prepended[prevIdx] = {
            ...previous,
            item: { ...item, detail: mergedDetail },
            logOffset: historyItem.logOffset ?? previous.logOffset,
          };
        }
        continue;
      }
      usedIds.add(entryId);
      prependedToolIndexById.set(entryId, prepended.length);
      prepended.push(
        entryWithOptionalOffset(
          { id: entryId, kind: "tool_call", item },
          historyItem.logOffset,
        ),
      );
      continue;
    }

    if (messageIdOf(item) !== null) {
      const messageKey = `${item.type}:${entryId}`;
      if (existingMessageIds.has(messageKey)) {
        continue;
      }
      const prevIdx = prependedMessageIndexByKey.get(messageKey);
      if (prevIdx !== undefined) {
        prepended[prevIdx] = entryWithOptionalOffset(
          { id: entryId, kind: item.type, item },
          historyItem.logOffset,
        );
        continue;
      }
      usedIds.add(entryId);
      prependedMessageIndexByKey.set(messageKey, prepended.length);
      prepended.push(
        entryWithOptionalOffset(
          { id: entryId, kind: item.type, item },
          historyItem.logOffset,
        ),
      );
      continue;
    }

    usedIds.add(entryId);
    prepended.push(
      entryWithOptionalOffset(
        { id: entryId, kind: item.type, item },
        historyItem.logOffset,
      ),
    );
  }

  // 若历史页中最后一个 turn_boundary 与现有流头部为同一边界（含多 Turn 跨页），去掉现有流头部重复边界。
  const existingHeadBoundaryId =
    currentEntries[0]?.kind === "turn_boundary" ? currentEntries[0].id : null;
  if (existingHeadBoundaryId !== null) {
    let lastPrependedBoundaryId: string | null = null;
    for (let index = prepended.length - 1; index >= 0; index -= 1) {
      if (prepended[index].kind === "turn_boundary") {
        lastPrependedBoundaryId = prepended[index].id;
        break;
      }
    }
    if (lastPrependedBoundaryId === existingHeadBoundaryId) {
      currentEntries.shift();
    }
  }

  const nextEntries =
    prepended.length > 0 ? [...prepended, ...currentEntries] : currentEntries;
  const mergedSubagents = mergeSubagentSummariesIntoRoster(
    subagents,
    action.subagentSummaries,
  );
  const nextLogSizeBytes = action.logSizeBytes ?? state.logSizeBytes;
  const nextReasoningOmitted =
    action.reasoningOmitted === true || state.reasoningOmitted === true;
  const nextHasLater = action.hasLater ?? state.hasLaterHistory;
  const candidateLatestOffset =
    action.windowEndOffset ?? maxValidLogOffset(nextEntries);
  const nextLatestOffset =
    state.latestLogOffset == null
      ? candidateLatestOffset
      : candidateLatestOffset == null
        ? state.latestLogOffset
        : Math.max(state.latestLogOffset, candidateLatestOffset);

  return applyWindowBudgetToState(
    {
      ...state,
      entries: nextEntries,
      subagents: mergedSubagents,
      hasEarlierHistory: hasEarlier,
      earliestLogOffset,
      hasLaterHistory: nextHasLater,
      latestLogOffset: nextLatestOffset,
      isLoadingEarlier: false,
      loadEarlierError: null,
      logSizeBytes: nextLogSizeBytes,
      reasoningOmitted: nextReasoningOmitted,
    },
    "trim_tail",
  );
}
