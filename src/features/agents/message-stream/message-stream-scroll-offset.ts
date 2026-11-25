// 结构化消息流的返回位置缓存。
//
// 背景：Agents Activity 切到其它菜单（Issues / Code / Changes / …）时会整体卸载，
// 切回时消息流 DOM 重建、滚动位置归零；对已完成 Issue 的只读 session，这会触发
// 「贴底跟随」自动跳到底部，破坏用户来回切窗口复制文本时的阅读位置。
//
// 因此按 sessionId 记录最近一次滚动位置与离开时的运行状态：运行中的 Turn 结束后
// 返回时定位到底部；离开和返回都不在运行时恢复原位置；返回时仍在运行则继续跟随底部。
//
// 键与 `sessionStateCache` 一致用 sessionId（单库内唯一）；session 删除时必须调用
// `clearMessageStreamScrollOffset`，避免 agent_sessions.id 复用后旧位置串入新 session。

export interface MessageStreamReturnState {
  scrollOffset: number;
  wasTurnRunning: boolean;
}

const returnStateBySessionId = new Map<number, MessageStreamReturnState>();

/** 读取某 session 记录的返回状态；从未记录过时返回 null。 */
export function readMessageStreamReturnState(
  sessionId: number,
): MessageStreamReturnState | null {
  return returnStateBySessionId.get(sessionId) ?? null;
}

/** 记录某 session 的返回状态。 */
export function writeMessageStreamReturnState(
  sessionId: number,
  state: MessageStreamReturnState,
): void {
  returnStateBySessionId.set(sessionId, {
    scrollOffset: Math.max(0, state.scrollOffset),
    wasTurnRunning: state.wasTurnRunning,
  });
}

/** 读取某 session 记录的滚动位置；从未记录过时返回 null（表示不需要恢复）。 */
export function readMessageStreamScrollOffset(
  sessionId: number,
): number | null {
  return readMessageStreamReturnState(sessionId)?.scrollOffset ?? null;
}

/**
 * 记录某 session 的滚动位置（负数按 0 处理）。
 *
 * 旧调用方未显式提供运行状态时沿用已有状态；没有已有状态则按非运行处理。
 */
export function writeMessageStreamScrollOffset(
  sessionId: number,
  offset: number,
  wasTurnRunning?: boolean,
): void {
  writeMessageStreamReturnState(sessionId, {
    scrollOffset: offset,
    wasTurnRunning:
      wasTurnRunning ??
      readMessageStreamReturnState(sessionId)?.wasTurnRunning ??
      false,
  });
}

/** 删除 session 时清理其返回状态。 */
export function clearMessageStreamScrollOffset(sessionId: number): void {
  returnStateBySessionId.delete(sessionId);
}

/** 仅供测试隔离：module-level 单例会跨用例残留。 */
export function resetMessageStreamScrollOffsetCacheForTests(): void {
  returnStateBySessionId.clear();
}
