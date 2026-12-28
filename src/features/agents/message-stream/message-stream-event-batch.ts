// 消息流 EVENT / EVENT_BATCH 的草稿驱动应用逻辑。
//
// 批内复用单一 TimelineDraft（写时拷贝），仅在批末按需执行一次冷区折叠。

import type {
  AgentStreamEvent,
  AgentTimelineItem,
  AgentUsage,
} from "../agent-stream-types";
import {
  appendTurnBoundaryToDraft,
  closeEndedCollabLaunchesInDraft,
  pushEntry,
  type TimelineDraft,
} from "./message-stream-draft";
import {
  applyTimelineItemToDraft,
  toEntry,
} from "./message-stream-draft-apply";
import { applyTimelineDeltaToDraft } from "./message-stream-draft-delta";
import {
  foldSubagentRosterIntoDraft,
  nextSubagentOrderFromDraft,
} from "./message-stream-draft-subagents";
import { foldColdCollapsibleEntries } from "./message-stream-fold";
import {
  applyWindowBudgetToState,
  estimateEntriesBytes,
  maxValidLogOffset,
} from "./message-stream-memory";
import type {
  MessageStreamEntry,
  MessageStreamState,
} from "./message-stream-types";

/** 视为「正常完成」的 SDK stop_reason。null（后端未上报）也算正常，避免误判。 */
const CLEAN_STOP_REASONS = new Set(["end_turn", "stop_sequence"]);

export function isCleanStopReason(stopReason: string | null): boolean {
  return stopReason === null || CLEAN_STOP_REASONS.has(stopReason);
}

/** 末条 timeline 是否为「已完成的 tool_call」，兜底代理把空响应当 end_turn 上报。 */
function lastEntryIsCompletedToolCall(entries: MessageStreamEntry[]): boolean {
  const last = entries[entries.length - 1];
  return (
    last !== undefined &&
    last.kind === "tool_call" &&
    last.item.type === "tool_call" &&
    last.item.status === "completed"
  );
}

function timelineItemSubagentId(item: AgentTimelineItem): string | null {
  if (
    item.type !== "assistant_message" &&
    item.type !== "reasoning" &&
    item.type !== "tool_call" &&
    item.type !== "compaction"
  ) {
    return null;
  }
  const trimmed = item.subagentId?.trim();
  return trimmed ? trimmed : null;
}

function timelineItemBelongsToSubagent(item: AgentTimelineItem): boolean {
  return timelineItemSubagentId(item) !== null;
}

/** timeline item 是否代表主 agent 正在产出（用于在误判中断后恢复 running）。 */
function timelineItemIndicatesActiveWork(item: AgentTimelineItem): boolean {
  if (
    timelineItemBelongsToSubagent(item) ||
    (item.type === "tool_call" && item.detail.type === "collab_agent")
  ) {
    return false;
  }
  return (
    item.type === "assistant_message" ||
    item.type === "reasoning" ||
    (item.type === "tool_call" && item.status === "running")
  );
}

export interface QueuedStreamEvent {
  event: AgentStreamEvent;
  logOffset?: number;
  replayed?: boolean;
}

export function foldState(state: MessageStreamState): MessageStreamState {
  const entries = foldColdCollapsibleEntries(
    state.entries,
    new Set(state.expandedEntryIds),
  );
  if (entries === state.entries) {
    return state;
  }
  const nextEntries = entries.slice();
  return {
    ...state,
    entries: nextEntries,
    estimatedMemoryBytes: estimateEntriesBytes(nextEntries),
  };
}

function advanceLogSize(
  current: number | undefined,
  offset: number | undefined,
): number | undefined {
  if (offset == null || offset <= 0) {
    return current;
  }
  return current == null ? offset : Math.max(current, offset);
}

function shouldIsolateTimelineFromEntries(
  state: MessageStreamState,
  itemSubagentId: string | null,
): boolean {
  if (state.viewScope === "main") {
    return itemSubagentId !== null;
  }
  if (state.viewScope === "subagent") {
    return itemSubagentId !== (state.subagentId ?? null);
  }
  return false;
}

export function applyEventsWithDraft(
  state: MessageStreamState,
  draft: TimelineDraft,
  events: ReadonlyArray<QueuedStreamEvent>,
  isBatch: boolean,
): MessageStreamState {
  let acc = state;
  let changed = false;
  let needsFold = false;
  const isHistoricalWindow = state.hasLaterHistory === true;

  const ensureMutableAcc = (): MessageStreamState => {
    if (!changed) {
      acc = { ...state };
      changed = true;
    }
    return acc;
  };

  for (let i = 0; i < events.length; i += 1) {
    const queued = events[i];
    const event = queued.event;
    const envelopeLogOffset = queued.logOffset;
    const replayed = queued.replayed === true;

    if (
      !isHistoricalWindow &&
      isBatch &&
      (event.type === "turn_started" || event.type === "timeline")
    ) {
      needsFold = true;
    }

    switch (event.type) {
      case "thread_started":
      case "session_title_updated":
      case "available_commands_updated":
        break;

      case "turn_started": {
        if (!isHistoricalWindow) {
          appendTurnBoundaryToDraft(draft, event.turnId);
          if (!isBatch) {
            needsFold = true;
          }
        }
        const target = ensureMutableAcc();
        target.turnStatus = "running";
        target.turnInterrupted = false;
        target.interruptedStopReason = null;
        target.subagentInterrupted = false;
        break;
      }

      case "turn_completed": {
        const usage = mergeUsage(acc.usage, event.usage);
        const stopReason = event.stopReason ?? null;
        const reasonAbnormal = !isCleanStopReason(stopReason);
        const interrupted =
          reasonAbnormal ||
          (!isHistoricalWindow && lastEntryIsCompletedToolCall(draft.entries));
        const target = ensureMutableAcc();
        target.turnStatus = "idle";
        target.usage = usage;
        target.turnInterrupted = interrupted;
        // 正常 end_turn 但末条还是已完成工具时也记下 stopReason，
        // 紧随其后的收尾正文据此保持 idle，只清横幅，不恢复执行中。
        target.interruptedStopReason = interrupted ? stopReason : null;
        break;
      }

      case "turn_failed": {
        if (!isHistoricalWindow) {
          const errorEntry = toEntry(
            { type: "error", message: event.error },
            draft.entries.length,
          );
          pushEntry(draft, errorEntry);
        }
        const target = ensureMutableAcc();
        target.turnStatus = "failed";
        target.lastError = event.error;
        break;
      }

      case "turn_canceled": {
        const target = ensureMutableAcc();
        if (event.reason !== "no_interruptible_turn") {
          target.turnStatus = "canceled";
          break;
        }
        // 进程已经没了，把仍在跑的子智能体收口，避免 composer 卡在停止态。
        const liveIds = draft.subagents
          .filter((entry) => entry.live === true && !entry.ended)
          .map((entry) => entry.id);
        for (const subagentId of liveIds) {
          const item: AgentTimelineItem = {
            type: "subagent_roster",
            subagentId,
            status: "ended",
          };
          if (!isHistoricalWindow) {
            closeEndedCollabLaunchesInDraft(draft, item);
          }
          foldSubagentRosterIntoDraft(draft, item, {
            order: nextSubagentOrderFromDraft(draft),
          });
        }
        target.turnStatus = "canceled";
        target.subagentInterrupted =
          liveIds.length > 0 || acc.subagentInterrupted;
        break;
      }

      case "timeline": {
        const itemLogOffset = event.logOffset ?? envelopeLogOffset;
        foldSubagentRosterIntoDraft(draft, event.item, {
          order: nextSubagentOrderFromDraft(draft, event.seq),
          timestampMs: event.timestamp > 0 ? event.timestamp : null,
        });
        const nextLastSeq =
          event.seq > (acc.lastSeq ?? -1) ? event.seq : acc.lastSeq;
        if (event.item.type === "subagent_roster") {
          if (!isHistoricalWindow) {
            closeEndedCollabLaunchesInDraft(draft, event.item);
          }
          const target = ensureMutableAcc();
          target.lastSeq = nextLastSeq;
          target.logSizeBytes = advanceLogSize(
            target.logSizeBytes,
            itemLogOffset,
          );
          break;
        }
        if (
          isHistoricalWindow ||
          shouldIsolateTimelineFromEntries(
            state,
            timelineItemSubagentId(event.item),
          )
        ) {
          const target = ensureMutableAcc();
          target.lastSeq = nextLastSeq;
          target.logSizeBytes = advanceLogSize(
            target.logSizeBytes,
            itemLogOffset,
          );
          break;
        }
        // 仅非补读的产出事件可清除中断态；正常 end_turn 后的迟到收尾保持 idle。
        const activeWorkClearsInterrupt =
          !replayed &&
          (acc.turnInterrupted || acc.subagentInterrupted) &&
          timelineItemIndicatesActiveWork(event.item);

        const prevEntryCount = draft.entries.length;
        const applied = applyTimelineItemToDraft(
          draft,
          event.item,
          itemLogOffset,
        );
        const target = ensureMutableAcc();
        target.lastSeq = nextLastSeq;
        target.logSizeBytes = advanceLogSize(
          target.logSizeBytes,
          itemLogOffset,
        );
        if (activeWorkClearsInterrupt) {
          applyInterruptCleared(acc, target);
        }
        if (!applied) {
          break;
        }
        if (
          !replayed &&
          event.item.type === "user_message" &&
          draft.entries.length > prevEntryCount
        ) {
          const last = draft.entries[draft.entries.length - 1];
          if (last.item.type === "user_message") {
            target.unclaimedUserEchoId = last.id;
          }
        }
        if (
          event.item.type === "tool_call" &&
          event.item.detail.type === "sub_agent" &&
          event.item.status === "canceled"
        ) {
          target.subagentInterrupted = true;
        }
        if (!isBatch) {
          needsFold = true;
        }
        break;
      }

      case "timeline_delta": {
        const deltaSubagentId = event.subagentId?.trim() || null;
        if (
          isHistoricalWindow ||
          shouldIsolateTimelineFromEntries(state, deltaSubagentId)
        ) {
          const nextSize = advanceLogSize(acc.logSizeBytes, envelopeLogOffset);
          if (nextSize !== acc.logSizeBytes) {
            const target = ensureMutableAcc();
            target.logSizeBytes = nextSize;
          }
          break;
        }
        const result = applyTimelineDeltaToDraft(
          draft,
          deltaSubagentId !== (event.subagentId ?? null)
            ? { ...event, subagentId: deltaSubagentId ?? undefined }
            : event,
          envelopeLogOffset,
        );
        const target = ensureMutableAcc();
        target.logSizeBytes = advanceLogSize(
          target.logSizeBytes,
          envelopeLogOffset,
        );
        if (result === "resync") {
          target.needsDeltaResync = true;
          break;
        }
        const clearsInterrupt =
          !replayed &&
          event.delta.length > 0 &&
          !deltaSubagentId &&
          (acc.turnInterrupted || acc.subagentInterrupted);
        if (clearsInterrupt) {
          applyInterruptCleared(acc, target);
        }
        break;
      }

      case "usage_updated": {
        const target = ensureMutableAcc();
        target.usage = mergeUsage(acc.usage, event.usage);
        break;
      }

      case "permission_requested": {
        const exists = acc.pendingPermissions.some(
          (request) => request.id === event.request.id,
        );
        if (exists) {
          break;
        }
        const target = ensureMutableAcc();
        target.pendingPermissions = [...acc.pendingPermissions, event.request];
        break;
      }

      case "permission_resolved": {
        const target = ensureMutableAcc();
        target.pendingPermissions = acc.pendingPermissions.filter(
          (request) => request.id !== event.requestId,
        );
        break;
      }

      case "mode_changed": {
        const target = ensureMutableAcc();
        target.mode = event.currentModeId;
        break;
      }

      case "model_changed": {
        const target = ensureMutableAcc();
        target.model = event.modelId;
        break;
      }

      case "effort_changed": {
        const target = ensureMutableAcc();
        target.effort = event.effort;
        break;
      }
    }
  }

  if (!changed) {
    return state;
  }
  acc.entries = draft.entries;
  acc.subagents = draft.subagents;
  if (isHistoricalWindow) {
    return acc;
  }
  const latestOffset = maxValidLogOffset(draft.entries);
  if (latestOffset !== null) {
    acc.latestLogOffset =
      acc.latestLogOffset == null
        ? latestOffset
        : Math.max(acc.latestLogOffset, latestOffset);
  }
  const folded = needsFold ? foldState(acc) : acc;
  return applyWindowBudgetToState(folded, "trim_head");
}

function applyInterruptCleared(
  acc: MessageStreamState,
  target: MessageStreamState,
): void {
  const interruptedByAbnormalStopReason = !isCleanStopReason(
    acc.interruptedStopReason,
  );
  const settlesCleanLateReply =
    acc.turnStatus === "idle" && !interruptedByAbnormalStopReason;
  if (!settlesCleanLateReply) {
    target.turnStatus = "running";
  }
  target.turnInterrupted = false;
  target.interruptedStopReason = null;
  target.subagentInterrupted = false;
}

/** 合并 usage：新值字段覆盖旧值字段（undefined 不覆盖）。 */
function mergeUsage(
  current: AgentUsage | null,
  next: AgentUsage | null,
): AgentUsage | null {
  if (!next) {
    return current;
  }
  if (!current) {
    return next;
  }
  return {
    inputTokens: next.inputTokens ?? current.inputTokens,
    outputTokens: next.outputTokens ?? current.outputTokens,
    contextWindowMaxTokens:
      next.contextWindowMaxTokens ?? current.contextWindowMaxTokens,
    contextWindowUsedTokens:
      next.contextWindowUsedTokens ?? current.contextWindowUsedTokens,
  };
}
