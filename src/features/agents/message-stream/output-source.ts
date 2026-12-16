// 输出来源视图：只决定消息流渲染哪些项，不改写已保存的 timeline。
// 选中档由调用方放在视图内存里，不进入可恢复的 MessageStreamState。

import type { AgentTimelineItem } from "../agent-stream-types";
import type {
  MessageStreamEntry,
  MessageStreamState,
  SubagentRosterEntry,
  SubagentStatus,
  TurnStatus,
} from "./message-stream-types";

/** 全部、主智能体，或某一个子智能体 thread id。 */
export type OutputSourceSelection = "all" | "main" | (string & {});

export interface OutputSourceOption {
  value: OutputSourceSelection;
  kind: "all" | "main" | "subagent";
  ordinal?: number;
  status?: "running" | "ended";
  name?: string;
}

export interface OutputSourceLabels {
  all: string;
  main: string;
  subagentName: (ordinal: number) => string;
  running: string;
  ended: string;
}

export interface MessageStreamOutputView {
  entries: MessageStreamEntry[];
  pendingPermissions: MessageStreamState["pendingPermissions"];
  showSourceSelect: boolean;
  options: OutputSourceOption[];
}

export function outputSourceId(item: AgentTimelineItem): string | null {
  if (
    item.type !== "assistant_message" &&
    item.type !== "reasoning" &&
    item.type !== "tool_call" &&
    item.type !== "compaction"
  ) {
    return null;
  }
  const id = item.subagentId?.trim();
  return id ? id : null;
}

export interface FoldSubagentRosterContext {
  order?: number;
  timestampMs?: number | null;
}

export function nextSubagentOrder(
  roster: readonly SubagentRosterEntry[],
  seq = 0,
): number {
  let maxOrder = 0;
  for (const entry of roster) {
    if (entry.lastActivityOrder != null && entry.lastActivityOrder > maxOrder) {
      maxOrder = entry.lastActivityOrder;
    }
    if (entry.endedOrder != null && entry.endedOrder > maxOrder) {
      maxOrder = entry.endedOrder;
    }
  }
  const candidate = Number.isFinite(seq) ? seq : 0;
  return Math.max(candidate, maxOrder + 1);
}

export function foldSubagentRoster(
  roster: SubagentRosterEntry[],
  item: AgentTimelineItem,
  context?: FoldSubagentRosterContext,
): SubagentRosterEntry[] {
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
  let next = roster;
  if (item.type === "tool_call" && item.detail.type === "collab_agent") {
    const terminalStatus: SubagentStatus | undefined =
      item.status === "failed"
        ? "failed"
        : item.status === "canceled"
          ? "stopped"
          : undefined;
    for (const id of item.detail.receiverThreadIds) {
      const existing = next.find((entry) => entry.id === id.trim());
      next = upsertSubagent(next, id, {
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
      const terminalStatus: SubagentStatus | undefined =
        item.status === "failed"
          ? "failed"
          : item.status === "canceled"
            ? "stopped"
            : undefined;
      const existing = next.find((entry) => entry.id === childSessionId);
      next = upsertSubagent(next, childSessionId, {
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
    return upsertSubagent(next, item.subagentId, {
      ended,
      live: !ended,
      status: ended ? "ended" : "running",
      lastActivityOrder: order,
      ...(ended
        ? { endedOrder: order, endedAtMs: timestampMs }
        : { startedAtMs: timestampMs }),
    });
  }
  const source = outputSourceId(item);
  if (source) {
    next = upsertSubagent(next, source, {
      latestSummary: summarizeSubagentItem(item),
      lastActivityOrder: order,
      startedAtMs: timestampMs,
    });
  }
  return next;
}

/**
 * 花名册已结束时，把仍停在 running 的拉起记录收成 canceled。
 *
 * `SubAgentActivity` 的 interrupted 以前被丢掉，日志里只剩 running 的拉起记录
 * 和后来的 roster ended。重开时按花名册收口，避免这一路看起来还在跑。
 */
export function closeEndedCollabLaunches(
  entries: readonly MessageStreamEntry[],
  item: AgentTimelineItem,
): MessageStreamEntry[] {
  if (item.type !== "subagent_roster" || item.status !== "ended") {
    return entries as MessageStreamEntry[];
  }
  const subagentId = item.subagentId;
  let changed = false;
  const next = entries.map((entry) => {
    if (
      entry.item.type !== "tool_call" ||
      entry.item.status !== "running" ||
      entry.item.detail.type !== "collab_agent" ||
      !entry.item.detail.receiverThreadIds.includes(subagentId)
    ) {
      return entry;
    }
    changed = true;
    return {
      ...entry,
      item: { ...entry.item, status: "canceled" as const },
    };
  });
  return changed ? next : (entries as MessageStreamEntry[]);
}

export function formatOutputSourceOption(
  option: OutputSourceOption,
  labels: OutputSourceLabels,
): string {
  if (option.kind === "all") {
    return labels.all;
  }
  if (option.kind === "main") {
    return labels.main;
  }
  const name = option.name ?? labels.subagentName(option.ordinal ?? 1);
  const status = option.status === "ended" ? labels.ended : labels.running;
  return `${name} · ${status}`;
}

export function projectMessageStream(
  state: MessageStreamState,
  selection: OutputSourceSelection,
  turnRunning = state.turnStatus === "running",
): MessageStreamOutputView {
  const options = outputSourceOptions(state.subagents ?? [], turnRunning);
  const baseEntries = state.entries.filter(
    (entry) =>
      entry.kind !== "turn_boundary" && entry.item.type !== "subagent_roster",
  );
  const visibleEntries =
    selection === "all"
      ? baseEntries
      : baseEntries.filter((entry) => entryVisible(entry, selection));
  return {
    entries:
      visibleEntries.length === state.entries.length
        ? state.entries
        : visibleEntries,
    pendingPermissions: state.pendingPermissions,
    showSourceSelect: options.length > 0,
    options,
  };
}

/** 父 Turn 已结束但花名册仍标明子智能体在跑时，停止按钮保持可停止。思考占位不跟这个走。 */
export function turnStatusForComposer(
  turnStatus: TurnStatus,
  subagents: readonly SubagentRosterEntry[],
): TurnStatus {
  if (
    turnStatus !== "running" &&
    subagents.some((entry) => entry.live === true && !entry.ended)
  ) {
    return "running";
  }
  return turnStatus;
}

function outputSourceOptions(
  roster: readonly SubagentRosterEntry[],
  turnRunning: boolean,
): OutputSourceOption[] {
  if (roster.length === 0) {
    return [];
  }
  return [
    { value: "all", kind: "all" },
    { value: "main", kind: "main" },
    ...roster.map((entry, index) => {
      const status: "running" | "ended" = entry.ended
        ? "ended"
        : entry.live
          ? "running"
          : turnRunning
            ? "running"
            : "ended";
      return {
        value: entry.id,
        kind: "subagent" as const,
        ordinal: index + 1,
        status,
        name: subagentOptionName(entry, index, roster),
      };
    }),
  ];
}

function subagentOptionName(
  entry: SubagentRosterEntry,
  index: number,
  roster: readonly SubagentRosterEntry[],
): string | undefined {
  const prompt = entry.prompt?.trim() ?? "";
  if (!prompt) {
    return undefined;
  }
  const prior = roster
    .slice(0, index)
    .filter((other) => (other.prompt?.trim() ?? "") === prompt).length;
  return prior === 0 ? prompt : `${prompt} ${prior + 1}`;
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
      hint = detail.command.trim().split(/\r?\n/)[0]?.trim() ?? "";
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

function upsertSubagent(
  roster: readonly SubagentRosterEntry[],
  id: string,
  patch: SubagentPatch,
): SubagentRosterEntry[] {
  const trimmed = id.trim();
  if (!trimmed) {
    return [...roster];
  }
  const prompt = patch.prompt?.trim() ? patch.prompt.trim() : null;
  const patchTitle = patch.title?.trim() ? patch.title.trim() : undefined;
  const patchSummary = patch.latestSummary?.trim()
    ? patch.latestSummary.trim()
    : undefined;
  const index = roster.findIndex((entry) => entry.id === trimmed);
  if (index < 0) {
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
    return [...roster, entry];
  }
  const current = roster[index];
  const nextPrompt = current.prompt ?? prompt;
  const nextEnded = patch.ended ?? current.ended;
  const nextLive = nextEnded
    ? false
    : patch.live !== undefined
      ? patch.live
      : current.live === true;
  const nextTitle = patchTitle ?? current.title;
  const nextStatus =
    patch.status !== undefined
      ? patch.status
      : !nextEnded && current.ended
        ? "running"
        : current.status;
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
    return [...roster];
  }
  const copy = [...roster];
  copy[index] = {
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
  return copy;
}

function entryVisible(
  entry: MessageStreamEntry,
  selection: OutputSourceSelection,
): boolean {
  const source = outputSourceId(entry.item);
  if (selection === "main") {
    return source === null;
  }
  return source === selection;
}

/** 计算 effective turnStatus：reducer 已 running 直接 running；否则在 grace 期维持 running。 */
export function computeEffectiveTurnStatus(
  turnStatus: TurnStatus,
  isTurnRunning: boolean,
  canUseExternalTurnRunning: boolean,
): TurnStatus {
  return turnStatus === "running" ||
    (canUseExternalTurnRunning && isTurnRunning)
    ? "running"
    : turnStatus;
}
