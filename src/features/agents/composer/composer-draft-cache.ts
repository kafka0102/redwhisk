// Session 输入草稿与排队追问的内存缓存封装。
//
// 作为 JS 模块单例存活于 AgentsActivity 生命周期之外，使切走工作台页面再切回、
// 或切 Session 再切回时未发送的文本仍保留；关闭应用即丢失（有意取舍，详见 ADR 0006）。
//
// 非显然约束：
// - agent_sessions.id 无 AUTOINCREMENT，删除后可能被复用，因此 Session 删除流程必须调用
//   {@link clearComposerDraft} 清除该项，否则旧草稿会串入复用该 id 的新 Session。
// - composerDraftCache 限制最大条目数为 150 并保护当前活跃会话与存在排队追问的会话；
//   queuedFollowUpCache 绝不淘汰，防止丢失已提交待发的追问。

import {
  evictLruEntries,
  touchLruEntry,
} from "../../../shared/workspace/lru-map";
import type { ComposerAttachment } from "./composer-types";

/** 排队追问 payload：文本 + 已保存附件。同一 Session 只保留一条。 */
export interface QueuedFollowUp {
  message: string;
  attachments: ComposerAttachment[];
}

export const MAX_COMPOSER_DRAFT_ENTRIES = 150;

const composerDraftCache = new Map<number, string>();
const queuedFollowUpCache = new Map<number, QueuedFollowUp>();

export function readComposerDraft(sessionId: number): string {
  const draft = composerDraftCache.get(sessionId);
  if (draft === undefined) {
    return "";
  }
  touchLruEntry(composerDraftCache, sessionId, draft);
  return draft;
}

export function writeComposerDraft(
  sessionId: number,
  value: string,
  activeSessionId?: number,
): void {
  if (value === "") {
    composerDraftCache.delete(sessionId);
    return;
  }
  touchLruEntry(composerDraftCache, sessionId, value);
  evictLruEntries(
    composerDraftCache,
    MAX_COMPOSER_DRAFT_ENTRIES,
    (id) => id === activeSessionId || queuedFollowUpCache.has(id),
  );
}

export function deleteComposerDraftText(sessionId: number): void {
  composerDraftCache.delete(sessionId);
}

export function readQueuedFollowUp(
  sessionId: number,
): QueuedFollowUp | undefined {
  return queuedFollowUpCache.get(sessionId);
}

export function writeQueuedFollowUp(
  sessionId: number,
  queued: QueuedFollowUp,
): void {
  queuedFollowUpCache.set(sessionId, queued);
}

export function deleteQueuedFollowUp(sessionId: number): void {
  queuedFollowUpCache.delete(sessionId);
}

/**
 * 清除指定 sessionId 的输入草稿与排队追问。
 *
 * 供 Session 删除流程在 deleteAgentSession 成功后调用（见 ADR 0006：id 复用必须清理）。
 */
export function clearComposerDraft(sessionId: number): void {
  composerDraftCache.delete(sessionId);
  queuedFollowUpCache.delete(sessionId);
}

/**
 * 清空全部输入草稿缓存。仅供测试隔离使用：module-level 单例会跨用例残留，
 * 命名参照 message-stream 的 clearAgentMessageStreamCacheForTest 先例。
 */
export function clearComposerDraftCacheForTest(): void {
  composerDraftCache.clear();
  queuedFollowUpCache.clear();
}
