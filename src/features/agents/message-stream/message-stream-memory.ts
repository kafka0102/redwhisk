// 结构化消息流的内存预算、推理裁剪、双向边界计算与子智能体摘要合并纯函数。

import type { TimelineSubagentSummary } from "../agent-stream-types";
import type {
  MessageStreamEntry,
  MessageStreamState,
  SubagentRosterEntry,
} from "./message-stream-types";

export const MAX_SESSION_WINDOW_ENTRIES = 300;
export const MAX_SESSION_WINDOW_BYTES = 16 * 1024 * 1024;
export const MAX_TOTAL_CACHE_BYTES = 32 * 1024 * 1024;
export const RUNTIME_REASONING_COMPACT_THRESHOLD_BYTES = 10 * 1024 * 1024;
export const RUNTIME_COMPACT_MAX_REASONING_COUNT = 5;
export const RUNTIME_COMPACT_MAX_REASONING_BYTES = 1024 * 1024;

const ENTRY_BASE_OVERHEAD_BYTES = 64;

export interface PruneReasoningOptions {
  readOnly?: boolean;
  logSizeBytes?: number;
}

export interface PruneReasoningResult {
  entries: readonly MessageStreamEntry[];
  omitted: boolean;
}

export interface EnforceBudgetResult {
  entries: readonly MessageStreamEntry[];
  trimmed: boolean;
  boundaryOffset: number | null;
  estimatedBytes: number;
}

function utf16Bytes(value: string | null | undefined): number {
  return value ? value.length * 2 : 0;
}

function estimateToolCallDetailBytes(
  detail: Extract<MessageStreamEntry["item"], { type: "tool_call" }>["detail"],
): number {
  switch (detail.type) {
    case "shell":
      return utf16Bytes(detail.command) + utf16Bytes(detail.output);
    case "read":
    case "write":
      return utf16Bytes(detail.path) + utf16Bytes(detail.content);
    case "edit":
      return utf16Bytes(detail.path) + utf16Bytes(detail.diff);
    case "search": {
      let bytes = utf16Bytes(detail.query) + utf16Bytes(detail.mode);
      for (const match of detail.matches) {
        bytes += utf16Bytes(match);
      }
      return bytes;
    }
    case "plan":
      return utf16Bytes(detail.text);
    case "collab_agent": {
      let bytes = utf16Bytes(detail.prompt) + utf16Bytes(detail.senderThreadId);
      for (const id of detail.receiverThreadIds) {
        bytes += utf16Bytes(id);
      }
      return bytes;
    }
    case "sub_agent":
      return utf16Bytes(detail.childSessionId);
    case "unknown":
      return utf16Bytes(detail.rawInput) + utf16Bytes(detail.rawOutput);
  }
}

/** 按 UTF-16 字符数 × 2 + 基础结构开销估算单条消息流条目内存占用。 */
export function estimateEntryBytes(entry: MessageStreamEntry): number {
  let bytes = ENTRY_BASE_OVERHEAD_BYTES + utf16Bytes(entry.id);
  const item = entry.item;
  switch (item.type) {
    case "user_message":
      bytes += utf16Bytes(item.text);
      if (item.attachments) {
        for (const attachment of item.attachments) {
          bytes +=
            utf16Bytes(attachment.path) + utf16Bytes(attachment.displayName);
        }
      }
      break;
    case "assistant_message":
    case "reasoning":
      bytes += utf16Bytes(item.text);
      break;
    case "tool_call":
      bytes +=
        utf16Bytes(item.name) +
        utf16Bytes(item.callId) +
        utf16Bytes(item.error) +
        estimateToolCallDetailBytes(item.detail);
      break;
    case "todo":
      for (const todo of item.items) {
        bytes += utf16Bytes(todo.text) + 16;
      }
      break;
    case "error":
      bytes += utf16Bytes(item.message);
      break;
    case "subagent_roster":
      bytes += utf16Bytes(item.subagentId);
      break;
    case "compaction":
      break;
  }
  return bytes;
}

/** 估算整个条目列表的总内存字节数。 */
export function estimateEntriesBytes(
  entries: readonly MessageStreamEntry[],
): number {
  let total = 0;
  for (let i = 0; i < entries.length; i += 1) {
    total += estimateEntryBytes(entries[i]);
  }
  return total;
}

/** 返回条目区间内最大有效 logOffset。 */
export function maxValidLogOffset(
  entries: readonly MessageStreamEntry[],
): number | null {
  let max: number | null = null;
  for (let i = 0; i < entries.length; i += 1) {
    const offset = entries[i].logOffset;
    if (offset != null && (max === null || offset > max)) {
      max = offset;
    }
  }
  return max;
}

/** 返回条目区间内最小有效 logOffset。 */
function minValidLogOffset(
  entries: readonly MessageStreamEntry[],
): number | null {
  let min: number | null = null;
  for (let i = 0; i < entries.length; i += 1) {
    const offset = entries[i].logOffset;
    if (offset != null && (min === null || offset < min)) {
      min = offset;
    }
  }
  return min;
}

/**
 * 按只读模式与运行态日志体量裁剪 reasoning 条目：
 * - readOnly === true：移除全部 reasoning；
 * - !readOnly && logSizeBytes < 10 MiB：保留全部；
 * - !readOnly && logSizeBytes >= 10 MiB：保留全部活跃 reasoning（durationMs == null）
 *   以及从新到旧最多 5 条且累计估算字节 <= 1 MiB 的已完成 reasoning。
 */
export function pruneRuntimeReasoningEntries(
  entries: readonly MessageStreamEntry[],
  options: PruneReasoningOptions,
): PruneReasoningResult {
  if (options.readOnly === true) {
    const filtered = entries.filter((entry) => entry.kind !== "reasoning");
    if (filtered.length === entries.length) {
      return { entries, omitted: false };
    }
    return { entries: filtered, omitted: true };
  }

  if ((options.logSizeBytes ?? 0) < RUNTIME_REASONING_COMPACT_THRESHOLD_BYTES) {
    return { entries, omitted: false };
  }

  let keptCompletedCount = 0;
  let keptCompletedBytes = 0;
  let omitted = false;
  const keepFlags = new Array<boolean>(entries.length);

  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (entry.item.type !== "reasoning") {
      keepFlags[i] = true;
      continue;
    }
    if (entry.item.durationMs == null) {
      keepFlags[i] = true;
      continue;
    }
    const size = estimateEntryBytes(entry);
    if (
      keptCompletedCount < RUNTIME_COMPACT_MAX_REASONING_COUNT &&
      keptCompletedBytes + size <= RUNTIME_COMPACT_MAX_REASONING_BYTES
    ) {
      keepFlags[i] = true;
      keptCompletedCount += 1;
      keptCompletedBytes += size;
    } else {
      keepFlags[i] = false;
      omitted = true;
    }
  }

  if (!omitted) {
    return { entries, omitted: false };
  }

  const next: MessageStreamEntry[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    if (keepFlags[i]) {
      next.push(entries[i]);
    }
  }
  return { entries: next, omitted: true };
}

/**
 * 强制执行单会话窗口硬上限（300 条 / 16 MiB），保底至少保留 1 条：
 * - `trim_tail`：从尾部移除，返回新区间最大有效 logOffset；
 * - `trim_head`：从头部移除，返回新区间最小有效 logOffset。
 */
export function enforceWindowMemoryBudget(
  entries: readonly MessageStreamEntry[],
  direction: "trim_tail" | "trim_head",
): EnforceBudgetResult {
  const sizes = new Array<number>(entries.length);
  let totalBytes = 0;
  for (let i = 0; i < entries.length; i += 1) {
    const size = estimateEntryBytes(entries[i]);
    sizes[i] = size;
    totalBytes += size;
  }

  if (
    entries.length <= MAX_SESSION_WINDOW_ENTRIES &&
    totalBytes <= MAX_SESSION_WINDOW_BYTES
  ) {
    return {
      entries,
      trimmed: false,
      boundaryOffset: null,
      estimatedBytes: totalBytes,
    };
  }

  if (direction === "trim_tail") {
    let end = entries.length;
    while (
      end > 1 &&
      (end > MAX_SESSION_WINDOW_ENTRIES ||
        totalBytes > MAX_SESSION_WINDOW_BYTES)
    ) {
      end -= 1;
      totalBytes -= sizes[end];
    }
    const next = entries.slice(0, end);
    return {
      entries: next,
      trimmed: true,
      boundaryOffset: maxValidLogOffset(next),
      estimatedBytes: totalBytes,
    };
  }

  let start = 0;
  while (
    entries.length - start > 1 &&
    (entries.length - start > MAX_SESSION_WINDOW_ENTRIES ||
      totalBytes > MAX_SESSION_WINDOW_BYTES)
  ) {
    totalBytes -= sizes[start];
    start += 1;
  }
  const next = entries.slice(start);
  return {
    entries: next,
    trimmed: true,
    boundaryOffset: minValidLogOffset(next),
    estimatedBytes: totalBytes,
  };
}

/** 将后端 subagentSummaries 无损合并至本地花名册，不丢失既有标题/prompt/更新摘要。 */
export function mergeSubagentSummariesIntoRoster(
  roster: readonly SubagentRosterEntry[],
  summaries: readonly TimelineSubagentSummary[] | undefined,
): SubagentRosterEntry[] {
  if (!summaries || summaries.length === 0) {
    return roster as SubagentRosterEntry[];
  }
  const next = roster.slice();
  const indexById = new Map<string, number>();
  for (let i = 0; i < next.length; i += 1) {
    indexById.set(next[i].id, i);
  }

  for (const summary of summaries) {
    const id = summary.subagentId.trim();
    if (!id) {
      continue;
    }
    const summaryOrder = summary.lastActivityOrder ?? undefined;
    const summaryEnded = summary.status === "ended";
    const summaryText = summary.latestSummary?.trim() || undefined;
    const summaryStartedAt = summary.startedAtMs ?? undefined;
    const summaryEndedAt = summary.endedAtMs ?? undefined;
    const existingIndex = indexById.get(id);

    if (existingIndex === undefined) {
      indexById.set(id, next.length);
      next.push({
        id,
        prompt: null,
        ended: summaryEnded,
        live: !summaryEnded,
        status: summary.status,
        latestSummary: summaryText,
        lastActivityOrder: summaryOrder,
        startedAtMs: summaryStartedAt,
        endedAtMs: summaryEnded ? summaryEndedAt : undefined,
      });
      continue;
    }

    const current = next[existingIndex];
    const ended = current.ended || summaryEnded;
    const live = ended ? false : current.live === true;
    const status = ended ? "ended" : summary.status;
    const hasNewerLocalSummary =
      current.latestSummary != null &&
      current.latestSummary.trim().length > 0 &&
      (current.lastActivityOrder ?? Number.NEGATIVE_INFINITY) >
        (summaryOrder ?? Number.NEGATIVE_INFINITY);
    const latestSummary = hasNewerLocalSummary
      ? current.latestSummary
      : (summaryText ?? current.latestSummary);
    const lastActivityOrder =
      summaryOrder !== undefined
        ? Math.max(
            current.lastActivityOrder ?? Number.NEGATIVE_INFINITY,
            summaryOrder,
          )
        : current.lastActivityOrder;
    const startedAtMs = current.startedAtMs ?? summaryStartedAt;
    const endedAtMs = ended ? (current.endedAtMs ?? summaryEndedAt) : undefined;

    next[existingIndex] = {
      ...current,
      ended,
      live,
      status,
      latestSummary,
      lastActivityOrder,
      startedAtMs,
      endedAtMs,
    };
  }

  return next;
}

/** 统一应用推理裁剪 + 窗口字节/条数预算并更新边界与估算内存。 */
export function applyWindowBudgetToState(
  state: MessageStreamState,
  direction: "trim_tail" | "trim_head",
): MessageStreamState {
  const pruned = pruneRuntimeReasoningEntries(state.entries, {
    readOnly: state.readOnly,
    logSizeBytes: state.logSizeBytes,
  });
  const budgeted = enforceWindowMemoryBudget(pruned.entries, direction);
  const nextEntries =
    budgeted.entries === state.entries
      ? state.entries
      : budgeted.entries.slice();
  const nextReasoningOmitted =
    state.reasoningOmitted === true || pruned.omitted;

  if (!budgeted.trimmed) {
    return {
      ...state,
      entries: nextEntries,
      reasoningOmitted: nextReasoningOmitted,
      estimatedMemoryBytes: budgeted.estimatedBytes,
    };
  }

  if (direction === "trim_tail") {
    return {
      ...state,
      entries: nextEntries,
      hasLaterHistory: budgeted.boundaryOffset != null,
      latestLogOffset: budgeted.boundaryOffset,
      reasoningOmitted: nextReasoningOmitted,
      estimatedMemoryBytes: budgeted.estimatedBytes,
    };
  }

  return {
    ...state,
    entries: nextEntries,
    hasEarlierHistory: budgeted.boundaryOffset != null,
    earliestLogOffset: budgeted.boundaryOffset,
    reasoningOmitted: nextReasoningOmitted,
    estimatedMemoryBytes: budgeted.estimatedBytes,
  };
}
