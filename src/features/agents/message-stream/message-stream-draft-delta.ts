// 将实时 `timeline_delta` 按 UTF-16 偏移追加到 TimelineDraft。
//
// 专设 `reasoning` 分支以放行 `delta === "" && durationMs != null`，不被 `isEmptyTimelineItem` 过滤。

import type {
  AgentTimelineDelta,
  AgentTimelineItem,
} from "../agent-stream-types";
import {
  ensureEntriesIndexed,
  moveEntryToTail,
  replaceEntryAt,
  scopedEntryKey,
  type TimelineDraft,
} from "./message-stream-draft";
import { scopedTimelineId } from "./message-stream-prepend";
import type { MessageStreamEntry } from "./message-stream-types";

function entryWithOffset(
  entry: MessageStreamEntry,
  logOffset: number | null | undefined,
  previous?: number,
): MessageStreamEntry {
  const offset = logOffset ?? previous;
  return offset == null ? entry : { ...entry, logOffset: offset };
}

/**
 * 把一条实时 `timeline_delta` 按 UTF-16 偏移追加到草稿。
 */
export function applyTimelineDeltaToDraft(
  draft: TimelineDraft,
  delta: AgentTimelineDelta,
  logOffset?: number | null,
): "applied" | "resync" {
  ensureEntriesIndexed(draft);
  if (delta.kind === "assistant_message") {
    if (!delta.messageId) {
      return "resync";
    }
    const entryId = scopedTimelineId(delta.messageId, delta.subagentId);
    const index = draft.indexByScopedId.get(
      scopedEntryKey("assistant_message", entryId),
    );
    if (index === undefined) {
      return "resync";
    }
    const existing = draft.entries[index];
    // indexByScopedId 按 "assistant_message:<id>" 索引，同键条目固定为 assistant_message。
    const existingMsg = existing.item as Extract<
      AgentTimelineItem,
      { type: "assistant_message" }
    >;
    if (existingMsg.text.length !== delta.baseUtf16Len) {
      return "resync";
    }
    const next = entryWithOffset(
      {
        id: entryId,
        kind: "assistant_message",
        item: {
          ...existingMsg,
          text: existingMsg.text + delta.delta,
        },
      },
      logOffset,
      existing.logOffset,
    );
    if (index === draft.entries.length - 1) {
      replaceEntryAt(draft, index, next);
    } else {
      moveEntryToTail(draft, index, next);
    }
    return "applied";
  }

  const lastIndex = draft.entries.length - 1;
  const last = draft.entries[lastIndex];
  if (!last || last.kind !== "reasoning") {
    return "resync";
  }
  const lastReasoning = last.item as Extract<
    AgentTimelineItem,
    { type: "reasoning" }
  >;
  if (
    (lastReasoning.subagentId ?? undefined) !==
      (delta.subagentId ?? undefined) ||
    lastReasoning.text.length !== delta.baseUtf16Len
  ) {
    return "resync";
  }
  const nextText =
    delta.delta.length > 0
      ? lastReasoning.text + delta.delta
      : lastReasoning.text;
  const nextDurationMs = delta.durationMs ?? lastReasoning.durationMs;
  replaceEntryAt(
    draft,
    lastIndex,
    entryWithOffset(
      {
        id: last.id,
        kind: "reasoning",
        item: {
          ...lastReasoning,
          text: nextText,
          durationMs: nextDurationMs,
        },
      },
      logOffset,
      last.logOffset,
    ),
  );
  return "applied";
}
