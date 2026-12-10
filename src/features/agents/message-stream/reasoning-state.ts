// 思考块活跃态与末尾去重的纯判定函数。
//
// 供 `AgentMessageCards` 与 `AgentMessageStreamView` 共享，保证卡片收敛与底部
// 运行指示行去重使用完全一致的「末尾活跃且无时长 reasoning」事实判定。

import type { MessageStreamEntry } from "./message-stream-types";
import type { StreamRenderBlock } from "./worklog-blocks";

function isActiveReasoningEntry(entry: MessageStreamEntry): boolean {
  return (
    entry.kind === "reasoning" &&
    entry.item.type === "reasoning" &&
    entry.item.durationMs == null
  );
}

/**
 * 判定渲染块列表中指定下标是否为「当前唯一活跃的末尾思考块」。
 * 仅当轮次仍在运行、处于 `blocks` 末尾、块类型为普通 `entry`、条目为无
 * `durationMs` 的 `reasoning` 时返回 `true`。
 */
export function isTrailingActiveReasoningBlock(
  blocks: readonly StreamRenderBlock[],
  blockIndex: number,
  reasoningInProgress: boolean,
): boolean {
  if (!reasoningInProgress || blockIndex !== blocks.length - 1) {
    return false;
  }
  const block = blocks[blockIndex];
  return (
    block !== undefined &&
    block.kind === "entry" &&
    isActiveReasoningEntry(block.entry)
  );
}

/**
 * 判定原始消息流末尾是否已有一张活跃的无时长思考卡，用于避免在流底部重复
 * 渲染「正在思考…」提示行。
 */
export function hasTrailingActiveReasoning(
  entries: readonly MessageStreamEntry[],
  isTurnActive: boolean,
): boolean {
  if (!isTurnActive || entries.length === 0) {
    return false;
  }
  return isActiveReasoningEntry(entries[entries.length - 1]);
}
