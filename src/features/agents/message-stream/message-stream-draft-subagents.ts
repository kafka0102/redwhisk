// 子智能体花名册的草稿级 O(1) 增量折叠与序号维护。
//
// 语义与 `output-source.ts` 的 `foldSubagentRoster` / `nextSubagentOrder` 保持严格一致，
// 但经由 `TimelineDraft.subagentIndexById` 与写时拷贝避免全表 find 和无变更克隆。

import type { AgentTimelineItem } from "../agent-stream-types";
import {
  ensureMutableSubagents,
  ensureSubagentsIndexed,
  type TimelineDraft,
} from "./message-stream-draft";
import {
  outputSourceId,
  type FoldSubagentRosterContext,
} from "./output-source";
import type {
  SubagentRosterEntry,
  SubagentStatus,
} from "./message-stream-types";

export function nextSubagentOrderFromDraft(
  draft: TimelineDraft,
  seq = 0,
): number {
  ensureSubagentsIndexed(draft);
  const candidate = Number.isFinite(seq) ? seq : 0;
  return Math.max(candidate, draft.maxSubagentOrder + 1);
}

interface SubagentPatch {
  prompt?: string;
  title?: string;
  ended?: boolean;
  live?: boolean;
  status?: SubagentStatus;
  latestSummary?: string | null;
  lastActivityOrder?: number;
  endedOrder?: number;
  startedAtMs?: number;
  endedAtMs?: number;
}

function summarizeSubagentItem(item: AgentTimelineItem): string | null {
  if (item.type === "assistant_message" || item.type === "reasoning") {
    for (const line of item.text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
    return null;
  }
  if (item.type === "tool_call") {
    const name = item.name.trim();
    const detail = item.detail;
    let hint = "";
    if (detail.type === "shell") {
      hint = detail.command.trim().split(/\r?\n/)[0].trim();
    } else if (
      detail.type === "read" ||
      detail.type === "edit" ||
      detail.type === "write"
    ) {
      hint = detail.path.trim();
    } else if (detail.type === "search") {
      hint = detail.query.trim();
    }
    if (name && hint) {
      return `${name}: ${hint}`;
    }
    return name || hint || null;
  }
  return null;
}

function recomputeMaxSubagentOrder(
  subagents: readonly SubagentRosterEntry[],
): number {
  let maxOrder = 0;
  for (const entry of subagents) {
    if (entry.lastActivityOrder != null && entry.lastActivityOrder > maxOrder) {
      maxOrder = entry.lastActivityOrder;
    }
    if (entry.endedOrder != null && entry.endedOrder > maxOrder) {
      maxOrder = entry.endedOrder;
    }
  }
  return maxOrder;
}

function upsertSubagentInDraft(
  draft: TimelineDraft,
  id: string,
  patch: SubagentPatch,
): void {
  const trimmed = id.trim();
  if (!trimmed) {
    return;
  }
  ensureSubagentsIndexed(draft);
  const prompt = patch.prompt?.trim() ? patch.prompt.trim() : null;
  const patchTitle = patch.title?.trim() ? patch.title.trim() : undefined;
  const patchSummary = patch.latestSummary?.trim()
    ? patch.latestSummary.trim()
    : undefined;
  const index = draft.subagentIndexById.get(trimmed);
  if (index === undefined) {
    const ended = patch.ended ?? false;
    const entry: SubagentRosterEntry = {
      id: trimmed,
      prompt,
      ended,
      live: ended ? false : patch.live === true,
      ...(patchTitle !== undefined ? { title: patchTitle } : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patchSummary !== undefined ? { latestSummary: patchSummary } : {}),
      ...(patch.lastActivityOrder !== undefined
        ? { lastActivityOrder: patch.lastActivityOrder }
        : {}),
      ...(ended && patch.endedOrder !== undefined
        ? { endedOrder: patch.endedOrder }
        : {}),
      ...(patch.startedAtMs !== undefined
        ? { startedAtMs: patch.startedAtMs }
        : {}),
      ...(ended && patch.endedAtMs !== undefined
        ? { endedAtMs: patch.endedAtMs }
        : {}),
    };
    ensureMutableSubagents(draft);
    draft.subagentIndexById.set(trimmed, draft.subagents.length);
    draft.subagents.push(entry);
    if (
      entry.lastActivityOrder != null &&
      entry.lastActivityOrder > draft.maxSubagentOrder
    ) {
      draft.maxSubagentOrder = entry.lastActivityOrder;
    }
    return;
  }
  const current = draft.subagents[index];
  const nextPrompt = current.prompt ?? prompt;
  const nextEnded = patch.ended ?? current.ended;
  const nextLive = nextEnded
    ? false
    : patch.live !== undefined
      ? patch.live
      : current.live === true;
  const nextTitle = patchTitle ?? current.title;
  const nextStatus = patch.status ?? current.status;
  const nextSummary = patchSummary ?? current.latestSummary;
  const nextLastActivityOrder =
    patch.lastActivityOrder !== undefined
      ? Math.max(
          current.lastActivityOrder ?? Number.NEGATIVE_INFINITY,
          patch.lastActivityOrder,
        )
      : current.lastActivityOrder;
  const nextEndedOrder = !nextEnded
    ? undefined
    : patch.endedOrder !== undefined
      ? patch.endedOrder
      : current.endedOrder;
  const nextStartedAtMs = current.startedAtMs ?? patch.startedAtMs;
  const nextEndedAtMs = !nextEnded
    ? undefined
    : patch.endedAtMs !== undefined
      ? patch.endedAtMs
      : current.endedAtMs;

  if (
    nextPrompt === current.prompt &&
    nextEnded === current.ended &&
    nextLive === (current.live === true) &&
    nextTitle === current.title &&
    nextStatus === current.status &&
    nextSummary === current.latestSummary &&
    nextLastActivityOrder === current.lastActivityOrder &&
    nextEndedOrder === current.endedOrder &&
    nextStartedAtMs === current.startedAtMs &&
    nextEndedAtMs === current.endedAtMs
  ) {
    return;
  }
  ensureMutableSubagents(draft);
  draft.subagents[index] = {
    id: current.id,
    prompt: nextPrompt,
    ended: nextEnded,
    live: nextLive,
    ...(nextTitle !== undefined ? { title: nextTitle } : {}),
    ...(nextStatus !== undefined ? { status: nextStatus } : {}),
    ...(nextSummary !== undefined ? { latestSummary: nextSummary } : {}),
    ...(nextLastActivityOrder !== undefined
      ? { lastActivityOrder: nextLastActivityOrder }
      : {}),
    ...(nextEndedOrder !== undefined ? { endedOrder: nextEndedOrder } : {}),
    ...(nextStartedAtMs !== undefined ? { startedAtMs: nextStartedAtMs } : {}),
    ...(nextEndedAtMs !== undefined ? { endedAtMs: nextEndedAtMs } : {}),
  };
  if (
    nextLastActivityOrder != null &&
    nextLastActivityOrder > draft.maxSubagentOrder
  ) {
    draft.maxSubagentOrder = nextLastActivityOrder;
  }
  if (
    nextEndedOrder === undefined &&
    current.endedOrder === draft.maxSubagentOrder
  ) {
    draft.maxSubagentOrder = recomputeMaxSubagentOrder(draft.subagents);
  }
}

export function foldSubagentRosterIntoDraft(
  draft: TimelineDraft,
  item: AgentTimelineItem,
  context?: FoldSubagentRosterContext,
): void {
  const order =
    context?.order != null && Number.isFinite(context.order)
      ? context.order
      : undefined;
  const timestampMs =
    context?.timestampMs != null &&
    Number.isFinite(context.timestampMs) &&
    context.timestampMs > 0
      ? context.timestampMs
      : undefined;
  if (item.type === "tool_call" && item.detail.type === "collab_agent") {
    ensureSubagentsIndexed(draft);
    const terminalStatus: SubagentStatus | undefined =
      item.status === "failed"
        ? "failed"
        : item.status === "canceled"
          ? "stopped"
          : undefined;
    for (const id of item.detail.receiverThreadIds) {
      const existingIndex = draft.subagentIndexById.get(id.trim());
      const existing =
        existingIndex !== undefined
          ? draft.subagents[existingIndex]
          : undefined;
      upsertSubagentInDraft(draft, id, {
        prompt: item.detail.prompt,
        lastActivityOrder: order,
        startedAtMs: timestampMs,
        ...(terminalStatus && existing?.ended !== true
          ? {
              ended: true,
              status: terminalStatus,
              endedOrder: order,
              endedAtMs: timestampMs,
            }
          : {}),
      });
    }
  }
  if (item.type === "tool_call" && item.detail.type === "sub_agent") {
    const childSessionId = item.detail.childSessionId?.trim();
    if (childSessionId) {
      ensureSubagentsIndexed(draft);
      const terminalStatus: SubagentStatus | undefined =
        item.status === "failed"
          ? "failed"
          : item.status === "canceled"
            ? "stopped"
            : undefined;
      const existingIndex = draft.subagentIndexById.get(childSessionId);
      const existing =
        existingIndex !== undefined
          ? draft.subagents[existingIndex]
          : undefined;
      upsertSubagentInDraft(draft, childSessionId, {
        title: item.name,
        lastActivityOrder: order,
        startedAtMs: timestampMs,
        ...(terminalStatus && existing?.ended !== true
          ? {
              ended: true,
              status: terminalStatus,
              endedOrder: order,
              endedAtMs: timestampMs,
            }
          : {}),
      });
    }
  }
  if (item.type === "subagent_roster") {
    const ended = item.status === "ended";
    upsertSubagentInDraft(draft, item.subagentId, {
      ended,
      live: !ended,
      status: ended ? "ended" : "running",
      lastActivityOrder: order,
      ...(ended
        ? { endedOrder: order, endedAtMs: timestampMs }
        : { startedAtMs: timestampMs }),
    });
    return;
  }
  const source = outputSourceId(item);
  if (source) {
    upsertSubagentInDraft(draft, source, {
      latestSummary: summarizeSubagentItem(item),
      lastActivityOrder: order,
      startedAtMs: timestampMs,
    });
  }
}
