// 结构化消息流的返回位置缓存。
//
// 背景：Agents Activity 切到其它菜单（Issues / Code / Changes / …）时会整体卸载，
// 切回时消息流 DOM 重建、滚动位置归零；对已完成 Issue 的只读 session，这会触发
// 「贴底跟随」自动跳到底部，破坏用户来回切窗口复制文本时的阅读位置。
//
// 因此按 sessionId 记录最近一次滚动位置与离开时的运行状态：运行中的 Turn 结束后
// 返回时定位到底部；离开和返回都不在运行时恢复原位置；返回时仍在运行则继续跟随底部。
//
// session 删除时必须调用 `clearMessageStreamReturnState`。清理会使该 session 当前
// owner 失效，阻止已挂载消息流的卸载 cleanup 在删除后把旧状态写回；之后复用同一 id
// 的新消息流会取得新 owner，可正常记录新 session 的返回状态。

import {
  evictLruEntries,
  touchLruEntry,
} from "../../../shared/workspace/lru-map";

export const MAX_MESSAGE_STREAM_RETURN_STATES = 200;
const MAX_MESSAGE_STREAM_RETURN_GENERATIONS = 400;

export interface MessageStreamReturnState {
  scrollOffset: number;
  wasTurnRunning: boolean;
}

export interface MessageStreamReturnStateWriter {
  readonly sessionId: number;
  readonly generation: number;
}

const returnStateBySessionId = new Map<number, MessageStreamReturnState>();
const writerGenerationBySessionId = new Map<number, number>();

/** 为当前挂载的消息流创建写者；session 被清理后，旧写者不能再写入。 */
export function createMessageStreamReturnStateWriter(
  sessionId: number,
): MessageStreamReturnStateWriter {
  return {
    sessionId,
    generation: writerGenerationBySessionId.get(sessionId) ?? 0,
  };
}

function pruneStaleReturnGenerations(): void {
  if (
    writerGenerationBySessionId.size <= MAX_MESSAGE_STREAM_RETURN_GENERATIONS
  ) {
    return;
  }
  evictLruEntries(
    writerGenerationBySessionId,
    MAX_MESSAGE_STREAM_RETURN_GENERATIONS,
    (id) => returnStateBySessionId.has(id),
  );
}

/** 读取某 session 记录的返回状态；从未记录过时返回 null。 */
export function readMessageStreamReturnState(
  sessionId: number,
): MessageStreamReturnState | null {
  const existing = returnStateBySessionId.get(sessionId);
  if (existing === undefined) {
    return null;
  }
  touchLruEntry(returnStateBySessionId, sessionId, existing);
  return existing;
}

/** 记录某 session 的返回状态；来自已清理 session 的旧写者会被忽略。 */
export function writeMessageStreamReturnState(
  writer: MessageStreamReturnStateWriter,
  state: MessageStreamReturnState,
): void {
  if (
    (writerGenerationBySessionId.get(writer.sessionId) ?? 0) !==
    writer.generation
  ) {
    return;
  }
  touchLruEntry(returnStateBySessionId, writer.sessionId, {
    scrollOffset: Math.max(0, state.scrollOffset),
    wasTurnRunning: state.wasTurnRunning,
  });
  evictLruEntries(
    returnStateBySessionId,
    MAX_MESSAGE_STREAM_RETURN_STATES,
    () => false,
  );
}

/** 删除 session 时清理其返回状态，并使当前挂载实例的后续写入失效。 */
export function clearMessageStreamReturnState(sessionId: number): void {
  returnStateBySessionId.delete(sessionId);
  touchLruEntry(
    writerGenerationBySessionId,
    sessionId,
    (writerGenerationBySessionId.get(sessionId) ?? 0) + 1,
  );
  pruneStaleReturnGenerations();
}

/** 仅供测试隔离：module-level 单例会跨用例残留。 */
export function resetMessageStreamReturnStateCacheForTests(): void {
  returnStateBySessionId.clear();
  writerGenerationBySessionId.clear();
}
