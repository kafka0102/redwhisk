// 乐观用户消息与后端回显的认领。
//
// 后端 user_message 回显经 requestAnimationFrame 批量 flush，可能先于发送命令的
// invoke 响应到达。乐观插入晚到时，回显之后可能已追加 turn_boundary 或运行中 Turn
// 的流式输出。reducer 记下「没有合并过乐观条目的实时回显」，乐观插入到达时由它
// 认领并跳过，避免同一条消息显示两次。

import type { MessageStreamState } from "./message-stream-types";

export function normalizeMessageText(text: string): string {
  return text.trim().replace(/\r\n/g, "\n");
}

/** 规范化附件路径签名，使顺序或斜杠差异不影响同条用户消息识别。 */
export function normalizeAttachmentSignature(
  attachments?: ReadonlyArray<{ path: string }>,
): string {
  if (!attachments || attachments.length === 0) {
    return "";
  }
  return attachments
    .map((attachment) => attachment.path.trim().replace(/\\/g, "/"))
    .sort()
    .join("\0");
}

/**
 * 乐观插入是否由已到达的回显认领。只看最近一条用户消息：它必须是未认领的
 * 实时回显且文本与附件签名均相同。不扫全量历史，多轮选择题反复回复同一选项
 * （如 "A"）时每次发送都各自展示。
 */
export function claimsUnclaimedUserEcho(
  state: MessageStreamState,
  text: string,
  attachments?: ReadonlyArray<{ path: string }>,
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
      normalizeMessageText(entry.item.text) === normalizeMessageText(text) &&
      normalizeAttachmentSignature(entry.item.attachments) ===
        normalizeAttachmentSignature(attachments)
    );
  }
  return false;
}
