// 结构化消息流向下分页历史合并纯函数。
//
// 处理 `APPEND_HISTORY`：把较新一页历史安全拼到现有消息流尾部，
// 按 `callId` / `messageId` / `logOffset` 去重合并跨页边界，
// 随后执行推理裁剪与 `trim_head` 窗口内存预算。

import type { AgentTimelineItem } from "../agent-stream-types";
import {
  applyWindowBudgetToState,
  maxValidLogOffset,
  mergeSubagentSummariesIntoRoster,
} from "./message-stream-memory";
import {
  appendTurnBoundary,
  asHistoryItem,
  isEmptyPrependItem,
  messageIdOf,
  scopedTimelineId,
} from "./message-stream-prepend";
import { mergeToolCallDetail } from "./message-stream-tool-detail";
import type {
  MessageStreamAction,
  MessageStreamEntry,
  MessageStreamState,
} from "./message-stream-types";

type AppendHistoryAction = Extract<
  MessageStreamAction,
  { type: "APPEND_HISTORY" }
>;

function deriveEntryId(
  item: AgentTimelineItem,
  logOffset: number | null | undefined,
  index: number,
): string {
  switch (item.type) {
    case "assistant_message":
      return item.messageId
        ? scopedTimelineId(item.messageId, item.subagentId)
        : `later-${logOffset ?? index}`;
    case "user_message":
      return item.messageId ?? `later-${logOffset ?? index}`;
    case "tool_call":
      return scopedTimelineId(item.callId, item.subagentId);
    default:
      return `later-${logOffset ?? index}`;
  }
}

/** 将较新一页历史合并至 `state.entries` 尾部并执行 `trim_head` 预算。 */
export function appendLaterHistoryEntries(
  state: MessageStreamState,
  action: AppendHistoryAction,
): MessageStreamState {
  const entries = state.entries.slice();
  const toolIndexById = new Map<string, number>();
  const messageIndexByKey = new Map<string, number>();
  const offsetKeys = new Set<string>();

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (entry.item.type === "tool_call") {
      toolIndexById.set(entry.id, i);
    } else if (messageIdOf(entry.item) !== null) {
      messageIndexByKey.set(`${entry.kind}:${entry.id}`, i);
    }
    if (entry.logOffset != null) {
      offsetKeys.add(`${entry.kind}:${entry.logOffset}`);
    }
  }

  let currentTurnId: string | null = null;
  let appended: MessageStreamEntry[] = [];
  const lastTailBoundaryId =
    entries[entries.length - 1]?.kind === "turn_boundary"
      ? entries[entries.length - 1].id
      : null;

  for (let index = 0; index < action.items.length; index += 1) {
    const historyItem = asHistoryItem(action.items[index]);
    const item = historyItem.item;
    if (item.type === "subagent_roster" || isEmptyPrependItem(item)) {
      continue;
    }
    const markedTurn = historyItem.turnId ?? null;
    if (markedTurn !== null && markedTurn !== currentTurnId) {
      currentTurnId = markedTurn;
      const boundaryId = `turn:${markedTurn}`;
      if (appended.length > 0 || boundaryId !== lastTailBoundaryId) {
        appended = appendTurnBoundary(appended, markedTurn);
      }
    }

    const logOffset = historyItem.logOffset ?? undefined;
    const entryId = deriveEntryId(item, logOffset, index);
    const getByCombinedIdx = (idx: number): MessageStreamEntry =>
      idx < entries.length ? entries[idx] : appended[idx - entries.length];
    const setByCombinedIdx = (idx: number, value: MessageStreamEntry): void => {
      if (idx < entries.length) {
        entries[idx] = value;
      } else {
        appended[idx - entries.length] = value;
      }
    };

    if (item.type === "tool_call") {
      const existingIdx = toolIndexById.get(entryId);
      if (existingIdx !== undefined) {
        const existing = getByCombinedIdx(existingIdx);
        const existingTool = existing.item as Extract<
          AgentTimelineItem,
          { type: "tool_call" }
        >;
        const nextStatus =
          existingTool.status !== "running" && item.status === "running"
            ? existingTool.status
            : item.status;
        setByCombinedIdx(existingIdx, {
          ...existing,
          logOffset: logOffset ?? existing.logOffset,
          item: {
            ...item,
            status: nextStatus,
            detail: mergeToolCallDetail(existingTool.detail, item.detail),
          },
        });
        continue;
      }
      const nextEntry: MessageStreamEntry = {
        id: entryId,
        kind: "tool_call",
        item,
        ...(logOffset !== undefined ? { logOffset } : {}),
      };
      toolIndexById.set(entryId, entries.length + appended.length);
      appended.push(nextEntry);
      continue;
    }

    if (messageIdOf(item) !== null) {
      const key = `${item.type}:${entryId}`;
      const existingIdx = messageIndexByKey.get(key);
      const nextEntry: MessageStreamEntry = {
        id: entryId,
        kind: item.type,
        item,
        ...(logOffset !== undefined ? { logOffset } : {}),
      };
      if (existingIdx !== undefined) {
        const existing = getByCombinedIdx(existingIdx);
        setByCombinedIdx(existingIdx, {
          ...nextEntry,
          logOffset: logOffset ?? existing.logOffset,
        });
        continue;
      }
      messageIndexByKey.set(key, entries.length + appended.length);
      appended.push(nextEntry);
      continue;
    }

    if (logOffset !== undefined) {
      const offsetKey = `${item.type}:${logOffset}`;
      if (offsetKeys.has(offsetKey)) {
        continue;
      }
      offsetKeys.add(offsetKey);
    }

    appended.push({
      id: entryId,
      kind: item.type,
      item,
      ...(logOffset !== undefined ? { logOffset } : {}),
    });
  }

  const combined = appended.length > 0 ? [...entries, ...appended] : entries;
  const subagents = mergeSubagentSummariesIntoRoster(
    state.subagents,
    action.subagentSummaries,
  );
  const nextLatestOffset =
    action.windowEndOffset ??
    maxValidLogOffset(combined) ??
    state.latestLogOffset ??
    null;

  return applyWindowBudgetToState(
    {
      ...state,
      entries: combined,
      subagents,
      hasEarlierHistory: action.hasEarlier ?? state.hasEarlierHistory,
      earliestLogOffset:
        action.windowStartOffset !== undefined
          ? action.windowStartOffset
          : state.earliestLogOffset,
      hasLaterHistory: action.hasLater === true,
      latestLogOffset: nextLatestOffset,
      isLoadingLater: false,
      loadLaterError: null,
      logSizeBytes: action.logSizeBytes ?? state.logSizeBytes,
      reasoningOmitted:
        action.reasoningOmitted === true || state.reasoningOmitted === true,
    },
    "trim_head",
  );
}
