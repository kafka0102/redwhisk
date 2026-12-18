// 消息流普通工具调用的同轮聚合与外露图片路径提取。
//
// 纯渲染派生层：不改写 `message-stream-reducer.ts` 状态，仅在渲染前把同轮连续
// `>= 2` 条普通工具聚合成 `worklog_group`，同时保留 `subagent_group`、`plan`、
// 单条工具以及尾部运行中工具的可见边界。

import type { ToolCallDetail } from "../agent-stream-types";
import type { MessageStreamEntry } from "./message-stream-types";
import {
  groupMainStreamSubagentBlocks,
  type MainStreamRenderBlock,
} from "./subagent-activity-rows";

export type WorklogStreamEntry = MessageStreamEntry & {
  turnId?: string | null;
};

export type StreamRenderBlock =
  | MainStreamRenderBlock
  | {
      kind: "worklog_group";
      id: string;
      entries: MessageStreamEntry[];
      viewedImagePaths: string[];
    };

const NORMAL_TOOL_DETAIL_TYPES = new Set<ToolCallDetail["type"]>([
  "read",
  "search",
  "shell",
  "edit",
  "write",
  "unknown",
]);

const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "ico",
  "avif",
  "svg",
]);

const IMAGE_PATH_JSON_KEYS = new Set([
  "path",
  "file_path",
  "filePath",
  "image_path",
  "imagePath",
  "viewed_image_path",
  "viewedImagePath",
]);

const MAX_JSON_WALK_DEPTH = 8;

function isNormalToolEntry(entry: MessageStreamEntry): boolean {
  return (
    entry.item.type === "tool_call" &&
    NORMAL_TOOL_DETAIL_TYPES.has(entry.item.detail.type)
  );
}

function isRunningToolEntry(entry: MessageStreamEntry): boolean {
  return entry.item.type === "tool_call" && entry.item.status === "running";
}

function normalizeTurnId(turnId: string | null | undefined): string | null {
  if (typeof turnId !== "string") {
    return null;
  }
  const trimmed = turnId.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function hasImageExtension(rawPath: string): boolean {
  const trimmed = rawPath.trim();
  if (trimmed.length === 0 || /^javascript:/i.test(trimmed)) {
    return false;
  }
  const withoutQuery = trimmed.split(/[?#]/, 1)[0] ?? trimmed;
  const normalized = withoutQuery.replace(/\\/g, "/");
  const lastSlash = normalized.lastIndexOf("/");
  const fileName =
    lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized;
  const dotIndex = fileName.lastIndexOf(".");
  if (dotIndex <= 0 || dotIndex === fileName.length - 1) {
    return false;
  }
  const extension = fileName.slice(dotIndex + 1).toLowerCase();
  return IMAGE_EXTENSIONS.has(extension);
}

function collectJsonImagePaths(
  value: unknown,
  depth: number,
  onPath: (candidate: string) => void,
): void {
  if (
    depth > MAX_JSON_WALK_DEPTH ||
    value === null ||
    typeof value !== "object"
  ) {
    return;
  }
  if (Array.isArray(value)) {
    for (const element of value) {
      collectJsonImagePaths(element, depth + 1, onPath);
    }
    return;
  }
  for (const [key, nested] of Object.entries(
    value as Record<string, unknown>,
  )) {
    if (IMAGE_PATH_JSON_KEYS.has(key) && typeof nested === "string") {
      onPath(nested);
    } else {
      collectJsonImagePaths(nested, depth + 1, onPath);
    }
  }
}

type UnknownToolCallDetail = Extract<ToolCallDetail, { type: "unknown" }>;

const unknownDetailImagePathsCache = new WeakMap<
  ToolCallDetail,
  readonly string[]
>();

function appendUniqueImagePath(
  candidate: string,
  seen: Set<string>,
  result: string[],
): void {
  const trimmed = candidate.trim();
  if (!hasImageExtension(trimmed) || seen.has(trimmed)) {
    return;
  }
  seen.add(trimmed);
  result.push(trimmed);
}

function extractPathsFromUnknownRaw(
  raw: string | undefined,
  onPath: (candidate: string) => void,
): void {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    collectJsonImagePaths(parsed, 0, onPath);
  } catch {
    // 非 JSON 载荷静默忽略。
  }
}

function getUnknownDetailImagePaths(
  detail: UnknownToolCallDetail,
): readonly string[] {
  const cached = unknownDetailImagePathsCache.get(detail);
  if (cached !== undefined) {
    return cached;
  }
  const paths: string[] = [];
  const seen = new Set<string>();
  const collectPath = (candidate: string) => {
    appendUniqueImagePath(candidate, seen, paths);
  };
  extractPathsFromUnknownRaw(detail.rawInput, collectPath);
  extractPathsFromUnknownRaw(detail.rawOutput, collectPath);
  unknownDetailImagePathsCache.set(detail, paths);
  return paths;
}

/** 从 WorkLog 条目列表抽取读取/编辑/写入/查看过的图片路径，按首次出现顺序去重。 */
export function extractWorklogImagePaths(
  entries: readonly MessageStreamEntry[],
): string[] {
  const result: string[] = [];
  const seen = new Set<string>();

  for (const entry of entries) {
    if (entry.item.type !== "tool_call") {
      continue;
    }
    const { detail } = entry.item;
    if (
      detail.type === "read" ||
      detail.type === "write" ||
      detail.type === "edit"
    ) {
      appendUniqueImagePath(detail.path, seen, result);
    } else if (detail.type === "unknown") {
      for (const path of getUnknownDetailImagePaths(detail)) {
        appendUniqueImagePath(path, seen, result);
      }
    }
  }

  return result;
}

/**
 * 将主消息流（及子智能体消息流）派生为渲染块：
 * - 保留 `collab_agent` / `sub_agent` 连续聚合的 `subagent_group`；
 * - 同轮连续 `>= 2` 条已完成/已结束普通工具聚合成 `worklog_group`；
 * - 尾部连续 `running` 工具剥离为独立 `entry` 保持可见；
 * - 遇 `plan`、非工具条目、`turn_boundary` 或不同 `turnId` 严格截断。
 */
export function groupMessageStreamBlocks(
  entries: readonly WorklogStreamEntry[],
): StreamRenderBlock[] {
  const subagentGrouped = groupMainStreamSubagentBlocks(entries);
  const blocks: StreamRenderBlock[] = [];
  let pendingGroup: WorklogStreamEntry[] = [];
  let pendingTurnId: string | null = null;

  const flushPending = () => {
    if (pendingGroup.length === 0) {
      return;
    }

    let splitIndex = pendingGroup.length;
    while (splitIndex > 0 && isRunningToolEntry(pendingGroup[splitIndex - 1])) {
      splitIndex -= 1;
    }

    const prefix = pendingGroup.slice(0, splitIndex);
    const trailingRunning = pendingGroup.slice(splitIndex);

    if (prefix.length >= 2) {
      blocks.push({
        kind: "worklog_group",
        id: `worklog-group:${prefix[0].id}`,
        entries: prefix,
        viewedImagePaths: extractWorklogImagePaths(prefix),
      });
    } else {
      for (const entry of prefix) {
        blocks.push({ kind: "entry", entry });
      }
    }

    for (const entry of trailingRunning) {
      blocks.push({ kind: "entry", entry });
    }

    pendingGroup = [];
    pendingTurnId = null;
  };

  for (const block of subagentGrouped) {
    if (block.kind === "subagent_group") {
      flushPending();
      blocks.push(block);
      continue;
    }

    const entry = block.entry as WorklogStreamEntry;
    if (!isNormalToolEntry(entry)) {
      flushPending();
      blocks.push({ kind: "entry", entry });
      continue;
    }

    const entryTurnId = normalizeTurnId(entry.turnId);
    if (
      pendingTurnId !== null &&
      entryTurnId !== null &&
      pendingTurnId !== entryTurnId
    ) {
      flushPending();
    }

    pendingGroup.push(entry);
    if (entryTurnId !== null) {
      pendingTurnId = entryTurnId;
    }
  }

  flushPending();
  return blocks;
}
