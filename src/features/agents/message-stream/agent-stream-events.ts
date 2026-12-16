// 结构化 Agent 事件流的订阅封装。
//
// 委托共享 Tauri 事件总线并按 `sessionId` 二级索引路由：返回 `Promise<() => void>`，
// 事件名与后端 `AGENT_SESSION_STREAM_EVENT`（`agent-session-stream-event`）一致。

import { createKeyedTauriEventSubscriber } from "../../../shared/tauri-event/shared-tauri-event-bus";
import type { AgentStreamEventEnvelope } from "../agent-stream-types";

/** 结构化 Agent 事件流的 Tauri event 名（与后端常量一致）。 */
export const AGENT_SESSION_STREAM_EVENT = "agent-session-stream-event";

export interface SubscribeAgentSessionStreamOptions {
  /** 指定时仅接收该 sessionId 的事件；省略则接收全部事件。 */
  sessionId?: number | null;
}

const subscribeAgentStreamBus = createKeyedTauriEventSubscriber<
  AgentStreamEventEnvelope,
  number
>(AGENT_SESSION_STREAM_EVENT, (envelope) => envelope.sessionId);

/**
 * 订阅结构化 Agent 事件流。
 *
 * handler 收到的是已解包的 envelope（含 projectId/sessionId/seq/epoch/event）。
 * 返回的 unlisten 函数用于取消订阅。
 */
export function subscribeAgentSessionStream(
  handler: (envelope: AgentStreamEventEnvelope) => void,
  options?: SubscribeAgentSessionStreamOptions,
): Promise<() => void> {
  return subscribeAgentStreamBus(handler, { key: options?.sessionId });
}
