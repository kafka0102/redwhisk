// 隐藏 JSON 会话的消息流有界缓冲区。
//
// 当会话处于后台保活（`isActive === false`）时，实时流式事件暂存于 ref 缓冲，
// 避免触发 React 状态更新与 Markdown/DOM 重渲染。超限时丢弃 timeline 缓存、
// 置 `overflowed = true` 并保留关键控制事件，待切回后按 `sinceLogOffset` 补读追平。

import type {
  AgentStreamEvent,
  AgentStreamEventEnvelope,
} from "../agent-stream-types";

/** 隐藏会话内存缓冲上限；达到上限后新事件触发 overflow 并转为切回增量补读。 */
export const MAX_HIDDEN_BUFFERED_EVENTS = 200;

export interface BufferedStreamEvent {
  event: AgentStreamEvent;
  logOffset?: number;
}

export interface HiddenStreamBuffer {
  events: BufferedStreamEvent[];
  overflowed: boolean;
  controlEvents: BufferedStreamEvent[];
}

const CONTROL_EVENT_TYPES = new Set<string>([
  "turn_started",
  "turn_completed",
  "turn_failed",
  "turn_canceled",
  "usage_updated",
  "model_changed",
  "mode_changed",
  "effort_changed",
  "error",
  "available_commands_updated",
  "permission_requested",
  "permission_resolved",
]);

const COALESCED_CONTROL_TYPES = new Set<string>([
  "usage_updated",
  "model_changed",
  "mode_changed",
  "effort_changed",
  "available_commands_updated",
]);

/** 创建空的隐藏流缓冲区。 */
export function createHiddenStreamBuffer(): HiddenStreamBuffer {
  return {
    events: [],
    overflowed: false,
    controlEvents: [],
  };
}

/** 清空并重置隐藏流缓冲区。 */
export function resetHiddenStreamBuffer(buffer: HiddenStreamBuffer): void {
  buffer.events = [];
  buffer.overflowed = false;
  buffer.controlEvents = [];
}

/** 取出当前缓冲快照并重置原缓冲区。 */
export function drainHiddenStreamBuffer(
  buffer: HiddenStreamBuffer,
): HiddenStreamBuffer {
  const snapshot: HiddenStreamBuffer = {
    events: buffer.events,
    overflowed: buffer.overflowed,
    controlEvents: buffer.controlEvents,
  };
  resetHiddenStreamBuffer(buffer);
  return snapshot;
}

/** 向隐藏流缓冲区压入一条事件；超限时清空 timeline 并保留控制事件。 */
export function pushHiddenStreamEvent(
  buffer: HiddenStreamBuffer,
  envelope: Pick<AgentStreamEventEnvelope, "event" | "logOffset">,
  limit = MAX_HIDDEN_BUFFERED_EVENTS,
): void {
  const entry: BufferedStreamEvent = {
    event: envelope.event,
    logOffset: envelope.logOffset,
  };

  if (buffer.overflowed) {
    appendControlEvent(buffer.controlEvents, entry, limit);
    return;
  }

  if (buffer.events.length >= limit) {
    for (const existing of buffer.events) {
      appendControlEvent(buffer.controlEvents, existing, limit);
    }
    buffer.events = [];
    buffer.overflowed = true;
    appendControlEvent(buffer.controlEvents, entry, limit);
    return;
  }

  buffer.events.push(entry);
}

function appendControlEvent(
  controlEvents: BufferedStreamEvent[],
  entry: BufferedStreamEvent,
  limit: number,
): void {
  const eventType = entry.event.type;
  if (!CONTROL_EVENT_TYPES.has(eventType)) {
    return;
  }

  if (COALESCED_CONTROL_TYPES.has(eventType)) {
    for (let i = controlEvents.length - 1; i >= 0; i -= 1) {
      if (controlEvents[i].event.type === eventType) {
        controlEvents.splice(i, 1);
      }
    }
    controlEvents.push(entry);
  } else if (entry.event.type === "permission_requested") {
    const requestId = entry.event.request.id;
    const exists = controlEvents.some(
      (item) =>
        item.event.type === "permission_requested" &&
        item.event.request.id === requestId,
    );
    if (!exists) {
      controlEvents.push(entry);
    }
  } else if (entry.event.type === "permission_resolved") {
    const requestId = entry.event.requestId;
    for (let i = controlEvents.length - 1; i >= 0; i -= 1) {
      const item = controlEvents[i].event;
      if (
        (item.type === "permission_requested" &&
          item.request.id === requestId) ||
        (item.type === "permission_resolved" && item.requestId === requestId)
      ) {
        controlEvents.splice(i, 1);
      }
    }
    controlEvents.push(entry);
  } else {
    controlEvents.push(entry);
  }

  const maxControlEvents = Math.max(limit, MAX_HIDDEN_BUFFERED_EVENTS);
  if (controlEvents.length > maxControlEvents) {
    controlEvents.splice(0, controlEvents.length - maxControlEvents);
  }
}
