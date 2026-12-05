// 将主消息流中的子智能体拉起工具条目展开并按 `sortSubagents` 排序。

import type { ToolCallStatus } from "../agent-stream-types";
import type {
  MessageStreamEntry,
  SubagentStatus,
} from "./message-stream-types";
import { sortSubagents, type SubagentDisplayItem } from "./subagent-roster";

export type MainStreamRenderBlock =
  | { kind: "entry"; entry: MessageStreamEntry }
  | { kind: "subagent_group"; id: string; entries: MessageStreamEntry[] };

export interface SubagentActivityRow extends SubagentDisplayItem {
  rowKey: string;
  clickableId: string | null;
}

function isMainStreamSubagentEntry(entry: MessageStreamEntry): boolean {
  return (
    entry.item.type === "tool_call" &&
    (entry.item.detail.type === "collab_agent" ||
      entry.item.detail.type === "sub_agent")
  );
}

/** 将主消息流中连续出现的子智能体调用聚合成紧凑分组块，保留其余条目原序。 */
export function groupMainStreamSubagentBlocks(
  entries: readonly MessageStreamEntry[],
): MainStreamRenderBlock[] {
  const blocks: MainStreamRenderBlock[] = [];
  let pendingGroup: MessageStreamEntry[] = [];

  const flush = () => {
    if (pendingGroup.length === 0) return;
    blocks.push({
      kind: "subagent_group",
      id: `subagent-group:${pendingGroup[0].id}`,
      entries: pendingGroup,
    });
    pendingGroup = [];
  };

  for (const entry of entries) {
    if (isMainStreamSubagentEntry(entry)) {
      pendingGroup.push(entry);
    } else {
      flush();
      blocks.push({ kind: "entry", entry });
    }
  }
  flush();
  return blocks;
}

function mapToolStatusToSubagentStatus(status: ToolCallStatus): SubagentStatus {
  if (status === "running") return "running";
  if (status === "failed") return "failed";
  if (status === "canceled") return "stopped";
  return "completed";
}

function firstNonEmptyLine(value: string | null | undefined): string {
  if (!value) return "";
  for (const line of value.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return "";
}

/** 展开分组内 `collab_agent` / `sub_agent` 条目，并结合花名册排序。 */
export function buildSubagentActivityRows(
  entries: readonly MessageStreamEntry[],
  subagents: readonly SubagentDisplayItem[],
): SubagentActivityRow[] {
  const rosterById = new Map(subagents.map((item) => [item.subagentId, item]));
  const rows: SubagentActivityRow[] = [];
  const indexById = new Map<string, number>();

  const pushOrMerge = (row: SubagentActivityRow) => {
    if (row.clickableId) {
      const existing = indexById.get(row.clickableId);
      if (existing !== undefined) {
        rows[existing] = row;
        return;
      }
      indexById.set(row.clickableId, rows.length);
    }
    rows.push(row);
  };

  entries.forEach((entry, entryIndex) => {
    if (entry.item.type !== "tool_call") return;
    const { item } = entry;
    const fallbackStatus = mapToolStatusToSubagentStatus(item.status);
    const order = entryIndex + 1;

    if (item.detail.type === "collab_agent") {
      const rawPrompt = item.detail.prompt?.trim() ?? "";
      const promptLine = firstNonEmptyLine(rawPrompt);
      const ids =
        item.detail.receiverThreadIds.length > 0
          ? item.detail.receiverThreadIds
          : [""];
      ids.forEach((rawId, threadIndex) => {
        const clickableId = rawId.trim() || null;
        const roster = clickableId ? rosterById.get(clickableId) : undefined;
        const status = roster?.status ?? fallbackStatus;
        const rowKey = clickableId ?? `${entry.id}:collab:${threadIndex}`;
        const title = roster?.title || promptLine || item.name;
        const fallbackSummary =
          rawPrompt && rawPrompt !== title ? rawPrompt : null;
        pushOrMerge({
          rowKey,
          clickableId,
          subagentId: rowKey,
          title,
          status,
          isRunning: roster?.isRunning ?? fallbackStatus === "running",
          latestSummary: roster?.latestSummary ?? fallbackSummary,
          lastActivityOrder: roster?.lastActivityOrder ?? order,
          endedOrder:
            roster?.endedOrder ?? (status === "running" ? null : order),
          startedAtMs: roster?.startedAtMs ?? null,
          endedAtMs: roster?.endedAtMs ?? null,
          ordinal: roster?.ordinal ?? entryIndex + threadIndex + 1,
        });
      });
      return;
    }

    if (item.detail.type === "sub_agent") {
      const clickableId = item.detail.childSessionId?.trim() || null;
      const roster = clickableId ? rosterById.get(clickableId) : undefined;
      const status = roster?.status ?? fallbackStatus;
      const rowKey = clickableId ?? `${entry.id}:subagent`;
      pushOrMerge({
        rowKey,
        clickableId,
        subagentId: rowKey,
        title: roster?.title || item.name,
        status,
        isRunning: roster?.isRunning ?? fallbackStatus === "running",
        latestSummary: roster?.latestSummary ?? null,
        lastActivityOrder: roster?.lastActivityOrder ?? order,
        endedOrder: roster?.endedOrder ?? (status === "running" ? null : order),
        startedAtMs: roster?.startedAtMs ?? null,
        endedAtMs: roster?.endedAtMs ?? null,
        ordinal: roster?.ordinal ?? order,
      });
    }
  });

  const rowByKey = new Map(rows.map((row) => [row.subagentId, row]));
  return sortSubagents(rows).flatMap((sorted) => {
    const row = rowByKey.get(sorted.subagentId);
    return row ? [row] : [];
  });
}
