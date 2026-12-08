// 运行中的消息流超过 5 分钟没有新输出时，把「正在思考…」换成停滞提示。
// 主会话传入完整流（含子智能体输出），子智能体 Tab 仅传入自身消息流；不自动中断轮次。

import { useEffect, useState } from "react";

import type { ToolCallDetail } from "../agent-stream-types";
import type { MessageStreamEntry } from "./message-stream-types";

export const PARENT_OUTPUT_STALL_MS = 5 * 60 * 1000;

export function parentActivityKey(
  entries: readonly MessageStreamEntry[],
): string {
  let boundaryIndex = -1;
  let boundaryMark = "";
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry.kind === "turn_boundary" || entry.item.type === "user_message") {
      boundaryIndex = index;
      boundaryMark = entry.id;
      break;
    }
  }

  let outputCount = 0;
  let hashA = 0x811c9dc5;
  let hashB = 0x9e3779b9;
  let lastMark = "";
  for (let index = boundaryIndex + 1; index < entries.length; index += 1) {
    const mark = outputMark(entries[index]);
    if (mark.length === 0) {
      continue;
    }
    outputCount += 1;
    lastMark = mark;
    hashA = mixFnv1a(hashA, mark);
    hashB = mixImul(hashB, mark);
  }
  return `${boundaryMark}|${outputCount}|${hashA >>> 0}:${hashB >>> 0}|${lastMark}`;
}

export function useParentOutputStalled(
  entries: readonly MessageStreamEntry[],
  isTurnActive: boolean,
): boolean {
  const activityKey = isTurnActive ? parentActivityKey(entries) : null;
  const [stalledForKey, setStalledForKey] = useState<string | null>(null);

  if (stalledForKey !== null && stalledForKey !== activityKey) {
    setStalledForKey(null);
  }

  useEffect(() => {
    if (activityKey == null) {
      return;
    }
    const timer = window.setTimeout(() => {
      setStalledForKey(activityKey);
    }, PARENT_OUTPUT_STALL_MS);
    return () => window.clearTimeout(timer);
  }, [activityKey]);

  return activityKey !== null && stalledForKey === activityKey;
}

function outputMark(entry: MessageStreamEntry): string {
  const item = entry.item;
  switch (item.type) {
    case "assistant_message":
      return `a:${entry.id}:${item.text.length}`;
    case "reasoning":
      return `r:${entry.id}:${item.text.length}:${item.durationMs ?? ""}`;
    case "tool_call":
      return `t:${entry.id}:${item.status}:${toolDetailSize(item.detail)}`;
    default:
      return "";
  }
}

function mixFnv1a(seed: number, text: string): number {
  let hash = seed ^ 0x1f;
  hash = Math.imul(hash, 0x01000193);
  hash ^= text.length;
  hash = Math.imul(hash, 0x01000193);
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash;
}

function mixImul(seed: number, text: string): number {
  let hash = Math.imul(seed ^ 0x9e, 0x85ebca6b);
  hash = Math.imul(hash ^ text.length, 0xc2b2ae35);
  for (let index = 0; index < text.length; index += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x85ebca6b);
  }
  return hash;
}

function toolDetailSize(detail: ToolCallDetail): number {
  switch (detail.type) {
    case "shell":
      return detail.command.length + (detail.output?.length ?? 0);
    case "read":
      return detail.path.length + (detail.content?.length ?? 0);
    case "edit":
      return detail.path.length + (detail.diff?.length ?? 0);
    case "write":
      return detail.path.length + (detail.content?.length ?? 0);
    case "search":
      return detail.query.length + detail.matches.length;
    case "plan":
      return detail.text.length;
    case "collab_agent":
      return (detail.prompt?.length ?? 0) + detail.receiverThreadIds.length;
    case "sub_agent":
      return detail.childSessionId?.length ?? 0;
    case "unknown":
      return (detail.rawInput?.length ?? 0) + (detail.rawOutput?.length ?? 0);
  }
}
