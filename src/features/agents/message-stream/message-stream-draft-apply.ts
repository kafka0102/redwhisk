// 将单条 timeline item 与 HYDRATE 历史序列幂等写入 TimelineDraft。
//
// 所有查找与更新均走 TimelineDraft 的 O(1) 索引和写时拷贝原语，完整保留
// local-{n} 编号、Grok 非尾移尾、乐观替换/双写抑制、reasoning 合并、
// tool_call 终态与名称保护及冷热区折叠语义。

import type {
  AgentTimelineItem,
  TimelineHistoryItem,
} from "../agent-stream-types";
import {
  appendTurnBoundaryToDraft,
  closeEndedCollabLaunchesInDraft,
  createEmptyTimelineDraft,
  ensureEntriesIndexed,
  isColdCollapsibleInDraft,
  moveEntryToTail,
  pushEntry,
  replaceEntryAt,
  scopedEntryKey,
  type TimelineDraft,
} from "./message-stream-draft";
import { foldSubagentRosterIntoDraft } from "./message-stream-draft-subagents";
import { stripToolCallBody } from "./message-stream-fold";
import { asHistoryItem, scopedTimelineId } from "./message-stream-prepend";
import { isEmptyToolCall } from "./message-stream-tool-call-empty";
import { mergeToolCallDetail } from "./message-stream-tool-detail";
import type {
  MessageStreamEntry,
  SubagentRosterEntry,
} from "./message-stream-types";
import {
  normalizeAttachmentSignature,
  normalizeMessageText,
} from "./user-echo-claim";

export function hydrateTimelineDraft(
  rawItems: ReadonlyArray<AgentTimelineItem | TimelineHistoryItem>,
): { entries: MessageStreamEntry[]; subagents: SubagentRosterEntry[] } {
  const draft = createEmptyTimelineDraft();
  let currentTurnId: string | null = null;
  for (let index = 0; index < rawItems.length; index += 1) {
    const historyItem = asHistoryItem(rawItems[index]);
    const item = historyItem.item;
    const markedTurn = historyItem.turnId ?? null;
    const turnId: string | null = markedTurn ?? currentTurnId;
    const startsTurn =
      markedTurn !== null &&
      (currentTurnId === null || markedTurn !== currentTurnId);
    if (startsTurn) {
      appendTurnBoundaryToDraft(draft, turnId);
    }
    if (item.type !== "subagent_roster") {
      // HYDRATE 阶段不传 expandedEntryIds，与既有行为保持一致。
      applyTimelineItemToDraft(draft, item, historyItem.logOffset);
    }
    closeEndedCollabLaunchesInDraft(draft, item);
    foldSubagentRosterIntoDraft(draft, item, { order: index + 1 });
    currentTurnId = turnId;
  }
  return { entries: draft.entries, subagents: draft.subagents };
}

/**
 * 把一条 timeline item 幂等写入草稿。返回 true 表示未被跳过。
 */
export function applyTimelineItemToDraft(
  draft: TimelineDraft,
  item: AgentTimelineItem,
  logOffset?: number | null,
): boolean {
  if (shouldSkipTimelineItemInDraft(draft, item)) {
    return false;
  }

  switch (item.type) {
    case "assistant_message": {
      const messageId = item.messageId;
      if (messageId) {
        const entryId = scopedTimelineId(messageId, item.subagentId);
        const index = draft.indexByScopedId.get(
          scopedEntryKey("assistant_message", entryId),
        );
        if (index !== undefined) {
          const next = entryWithOffset(
            {
              id: entryId,
              kind: item.type,
              item,
            },
            logOffset,
            draft.entries[index]?.logOffset,
          );
          // Grok 整轮共用一个 messageId，reasoning 会插在同一条正文中间；
          // 中间已有别的条目时挪到尾部，保持到达顺序。
          if (index === draft.entries.length - 1) {
            replaceEntryAt(draft, index, next);
          } else {
            moveEntryToTail(draft, index, next);
          }
          return true;
        }
      }
      pushEntry(
        draft,
        entryWithOffset(toEntry(item, draft.entries.length), logOffset),
      );
      return true;
    }

    case "user_message": {
      const messageId = item.messageId;
      if (messageId) {
        const index = draft.indexByScopedId.get(
          scopedEntryKey("user_message", messageId),
        );
        if (index !== undefined) {
          replaceEntryAt(
            draft,
            index,
            entryWithOffset(
              {
                id: messageId,
                kind: item.type,
                item,
              },
              logOffset,
              draft.entries[index]?.logOffset,
            ),
          );
          return true;
        }
      }

      const normalizedIncoming = normalizeMessageText(item.text);
      const incomingAttachmentSignature = normalizeAttachmentSignature(
        item.attachments,
      );
      for (let i = draft.optimisticUserIndices.length - 1; i >= 0; i -= 1) {
        const optimisticIndex = draft.optimisticUserIndices[i];
        const existing = draft.entries[optimisticIndex];
        if (
          existing &&
          existing.kind === "user_message" &&
          existing.id.startsWith("optimistic-") &&
          existing.item.type === "user_message" &&
          normalizeMessageText(existing.item.text) === normalizedIncoming &&
          normalizeAttachmentSignature(existing.item.attachments) ===
            incomingAttachmentSignature
        ) {
          replaceEntryAt(
            draft,
            optimisticIndex,
            entryWithOffset(
              {
                id: messageId ?? existing.id,
                kind: item.type,
                item,
              },
              logOffset,
              existing.logOffset,
            ),
          );
          return true;
        }
      }

      // 无 messageId 时仅抑制「紧邻末条」的同文同附件回显，避免双写。
      const lastEntry = draft.entries[draft.entries.length - 1];
      if (
        !messageId &&
        lastEntry &&
        lastEntry.kind === "user_message" &&
        lastEntry.item.type === "user_message" &&
        normalizeMessageText(lastEntry.item.text) === normalizedIncoming &&
        normalizeAttachmentSignature(lastEntry.item.attachments) ===
          incomingAttachmentSignature
      ) {
        return true;
      }

      pushEntry(
        draft,
        entryWithOffset(toEntry(item, draft.entries.length), logOffset),
      );
      return true;
    }

    case "reasoning": {
      const lastIndex = draft.entries.length - 1;
      const last = draft.entries[lastIndex];
      if (
        last &&
        last.kind === "reasoning" &&
        last.item.type === "reasoning" &&
        (last.item.subagentId ?? undefined) === item.subagentId
      ) {
        const mergedItem: Extract<AgentTimelineItem, { type: "reasoning" }> =
          item.durationMs == null &&
          last.item.durationMs != null &&
          normalizeMessageText(last.item.text) ===
            normalizeMessageText(item.text)
            ? { ...item, durationMs: last.item.durationMs }
            : item;
        replaceEntryAt(
          draft,
          lastIndex,
          entryWithOffset(
            {
              id: last.id,
              kind: "reasoning",
              item: mergedItem,
            },
            logOffset,
            last.logOffset,
          ),
        );
        return true;
      }
      pushEntry(
        draft,
        entryWithOffset(toEntry(item, draft.entries.length), logOffset),
      );
      return true;
    }

    case "tool_call": {
      const callId = scopedTimelineId(item.callId, item.subagentId);
      const index = draft.indexByScopedId.get(
        scopedEntryKey("tool_call", callId),
      );
      if (index !== undefined) {
        const existing = draft.entries[index];
        // indexByScopedId 按 "tool_call:<id>" 索引，同键条目固定为 tool_call。
        const existingTool = existing.item as Extract<
          AgentTimelineItem,
          { type: "tool_call" }
        >;
        // 占位已经丢掉正文；迟到的旧快照不能把空正文再写回来。
        const keepBody =
          draft.expandedEntryIdSet.has(existing.id) ||
          logOffset != null ||
          !isColdCollapsibleInDraft(draft, index);
        const incomingDetail = keepBody
          ? item.detail
          : stripToolCallBody(item.detail);
        const mergedDetail = mergeToolCallDetail(
          existingTool.detail,
          incomingDetail,
        );
        const mergedItem: Extract<AgentTimelineItem, { type: "tool_call" }> = {
          ...item,
          name: shouldPreserveExistingToolName(existingTool.name, item.name)
            ? existingTool.name
            : item.name,
          detail: mergedDetail,
          status: preserveTerminalToolStatus(existingTool.status, item.status),
        };
        replaceEntryAt(
          draft,
          index,
          entryWithOffset(
            {
              id: callId,
              kind: item.type,
              item: mergedItem,
            },
            logOffset,
            existing.logOffset,
          ),
        );
        return true;
      }
      pushEntry(
        draft,
        entryWithOffset(toEntry(item, draft.entries.length), logOffset),
      );
      return true;
    }

    case "todo": {
      const lastIndex = draft.entries.length - 1;
      const last = draft.entries[lastIndex];
      if (last && last.kind === "todo") {
        replaceEntryAt(draft, lastIndex, {
          id: last.id,
          kind: "todo",
          item,
        });
        return true;
      }
      pushEntry(draft, toEntry(item, draft.entries.length));
      return true;
    }

    case "error":
    case "compaction":
      pushEntry(
        draft,
        entryWithOffset(toEntry(item, draft.entries.length), logOffset),
      );
      return true;

    case "subagent_roster":
      return true;
  }
}

function shouldSkipTimelineItemInDraft(
  draft: TimelineDraft,
  item: AgentTimelineItem,
): boolean {
  ensureEntriesIndexed(draft);
  if (
    item.type === "tool_call" &&
    item.status !== "running" &&
    draft.indexByScopedId.has(
      scopedEntryKey(
        "tool_call",
        scopedTimelineId(item.callId, item.subagentId),
      ),
    )
  ) {
    return false;
  }
  if (isEmptyTimelineItem(item)) {
    return true;
  }
  if (draft.hasUserMessage) {
    return false;
  }
  if (item.type !== "assistant_message") {
    return false;
  }
  return isStartupNoise(item.text);
}

function isEmptyTimelineItem(item: AgentTimelineItem): boolean {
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

function isStartupNoise(text: string): boolean {
  const normalized = text.trim().toLowerCase();
  return (
    normalized === "codeance ready" ||
    normalized === "codex ready" ||
    normalized === "ready" ||
    normalized.startsWith("codeance started") ||
    normalized.startsWith("codex started")
  );
}

export function toEntry(
  item: AgentTimelineItem,
  localId: number,
): MessageStreamEntry {
  return {
    id: deriveEntryId(item, localId),
    kind: item.type,
    item,
  };
}

function deriveEntryId(item: AgentTimelineItem, localId: number): string {
  switch (item.type) {
    case "assistant_message":
      return item.messageId
        ? scopedTimelineId(item.messageId, item.subagentId)
        : `local-${localId}`;
    case "user_message":
      return item.messageId ?? `local-${localId}`;
    case "tool_call":
      return scopedTimelineId(item.callId, item.subagentId);
    default:
      return `local-${localId}`;
  }
}

function preserveTerminalToolStatus(
  previous: Extract<AgentTimelineItem, { type: "tool_call" }>["status"],
  incoming: Extract<AgentTimelineItem, { type: "tool_call" }>["status"],
): Extract<AgentTimelineItem, { type: "tool_call" }>["status"] {
  if (previous !== "running" && incoming === "running") {
    return previous;
  }
  return incoming;
}

function shouldPreserveExistingToolName(
  existingName: string,
  incomingName: string,
): boolean {
  return (
    !isGenericToolName(existingName) &&
    (incomingName.trim().length === 0 || isGenericToolName(incomingName))
  );
}

function isGenericToolName(name: string): boolean {
  return name.trim().toLowerCase() === "tool";
}

function entryWithOffset(
  entry: MessageStreamEntry,
  logOffset: number | null | undefined,
  previous?: number,
): MessageStreamEntry {
  const offset = logOffset ?? previous;
  if (offset == null) {
    return entry;
  }
  return { ...entry, logOffset: offset };
}
