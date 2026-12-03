// 乐观用户消息与后端回显的认领。
//
// 后端 user_message 回显经 requestAnimationFrame 批量 flush，可能先于发送命令的
// invoke 响应到达。乐观插入晚到时，回显之后可能已追加 turn_boundary 或运行中 Turn
// 的流式输出。reducer 记下「没有合并过乐观条目的实时回显」，乐观插入到达时由它
// 认领并跳过，避免同一条消息显示两次。

import type { AgentTimelineItem } from "../agent-stream-types";
import type {
  MessageStreamEntry,
  MessageStreamState,
} from "./message-stream-types";

export function normalizeMessageText(text: string): string {
  return text.trim().replace(/\r\n/g, "\n");
}

/**
 * 乐观插入是否由已到达的回显认领。只看最近一条用户消息：它必须是未认领的
 * 实时回显且文本相同。不扫全量历史，多轮选择题反复回复同一选项（如 "A"）时
 * 每次发送都各自展示。
 */
export function claimsUnclaimedUserEcho(
  state: MessageStreamState,
  text: string,
): boolean {
  if (state.unclaimedUserEchoId === null) {
    return false;
  }
  for (let index = state.entries.length - 1; index >= 0; index -= 1) {
    const entry = state.entries[index];
    if (entry.item.type !== "user_message") {
      continue;
    }
    return (
      entry.id === state.unclaimedUserEchoId &&
      normalizeMessageText(entry.item.text) === normalizeMessageText(text)
    );
  }
  return false;
}

/**
 * 应用一条实时 timeline 条目后的未认领回显 id。新追加的 user_message（没有合并
 * 乐观条目）记为未认领；合并乐观条目、同 id 重发或补读历史时保持原值。
 */
export function nextUnclaimedUserEchoId(
  state: MessageStreamState,
  item: AgentTimelineItem,
  entries: MessageStreamEntry[],
  replayed: boolean,
): string | null {
  if (
    replayed ||
    item.type !== "user_message" ||
    entries.length <= state.entries.length
  ) {
    return state.unclaimedUserEchoId;
  }
  const last = entries[entries.length - 1];
  return last.item.type === "user_message"
    ? last.id
    : state.unclaimedUserEchoId;
}
