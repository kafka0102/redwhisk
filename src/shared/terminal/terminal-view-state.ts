import { evictLruEntries, touchLruEntry } from "../workspace/lru-map";

/**
 * 终端视图滚动状态缓存。
 *
 * 用于在 workspace tab / Activity 切换与窗口失焦聚焦后恢复滚动位置：
 * - 隐藏、失焦、滚动采样或卸载时记录 viewportY、sequence 与 `isAtBottom`（`wasTurnRunning` 仅作暂留兼容字段）
 * - 离底（`isAtBottom === false` 或存量缺省记录）一律恢复原 viewportY，忽略 sequence 前进
 * - 贴底（`isAtBottom === true`）或无历史记录时滚到底部
 * - `options.scrollToBottom === true` 仅作 Ticket 02 收缩前兼容分支保留
 */
export interface TerminalViewState {
  sequence: number;
  viewportY: number;
  isAtBottom?: boolean;
  wasTurnRunning?: boolean;
}

export interface TerminalViewportSnapshotToPersist {
  viewportY: number;
  isAtBottom: boolean;
}

export type TerminalReturnScrollDecision =
  | { kind: "bottom" }
  | { kind: "viewport"; viewportY: number };

export interface TerminalViewStateWriter {
  key: string;
  generation: number;
}

export const MAX_TERMINAL_VIEW_STATES = 200;
const MAX_TERMINAL_VIEW_GENERATIONS = 400;

const states = new Map<string, TerminalViewState>();
const generations = new Map<string, number>();

function pruneStaleGenerations(): void {
  if (generations.size <= MAX_TERMINAL_VIEW_GENERATIONS) {
    return;
  }
  evictLruEntries(generations, MAX_TERMINAL_VIEW_GENERATIONS, (key) =>
    states.has(key),
  );
}

function readGeneration(key: string): number {
  return generations.get(key) ?? 0;
}

/** 构造 Agent TUI 终端的稳定视图状态键（不含续接重启 epoch）。 */
export function agentTuiTerminalViewKey(
  projectId: number | string,
  sessionId: number | string,
): string {
  return `agent-tui:${projectId}:${sessionId}`;
}

export function createTerminalViewStateWriter(
  key: string,
): TerminalViewStateWriter {
  return {
    key,
    generation: readGeneration(key),
  };
}

export function writeTerminalViewState(
  writer: TerminalViewStateWriter,
  state: TerminalViewState,
): void {
  if (writer.generation !== readGeneration(writer.key)) {
    return;
  }
  touchLruEntry(states, writer.key, state);
  evictLruEntries(states, MAX_TERMINAL_VIEW_STATES, () => false);
}

export function saveTerminalViewState(
  key: string,
  state: TerminalViewState,
): void {
  touchLruEntry(states, key, state);
  evictLruEntries(states, MAX_TERMINAL_VIEW_STATES, () => false);
}

export function peekTerminalViewState(key: string): TerminalViewState | null {
  const existing = states.get(key);
  if (existing === undefined) {
    return null;
  }
  touchLruEntry(states, key, existing);
  return existing;
}

/** 删除指定终端缓存并递增 generation，防止旧实例卸载时复活已删除会话状态。 */
export function clearTerminalViewState(key: string): void {
  states.delete(key);
  touchLruEntry(generations, key, readGeneration(key) + 1);
  pruneStaleGenerations();
}

/** 测试用：清空全部缓存与 writer 代际。 */
export function clearTerminalViewStatesForTests(): void {
  states.clear();
  generations.clear();
}

/**
 * 切回或重新聚焦终端时的滚动策略决策：
 * - `options.scrollToBottom === true` → 滚到底（暂留兼容分支，供后续收敛）
 * - 无历史记录或离开前贴底（`isAtBottom === true`）→ 滚到底
 * - 其余情况（离底或缺少 `isAtBottom` 的存量记录）→ 恢复离开前 viewportY
 */
export function resolveReturnScrollDecision(
  saved: TerminalViewState | null,
  _restoreSequence: number,
  options?: { scrollToBottom?: boolean },
): TerminalReturnScrollDecision {
  if (options?.scrollToBottom === true) {
    return { kind: "bottom" };
  }
  if (saved === null || saved.isAtBottom === true) {
    return { kind: "bottom" };
  }
  return { kind: "viewport", viewportY: saved.viewportY };
}

/**
 * 历史回放后的滚动策略：
 * 返回 null 表示滚到底部；返回数字表示恢复到指定行。
 */
export function resolveHistoryScrollViewportY(
  saved: TerminalViewState | null,
  restoreSequence: number,
  options?: { scrollToBottom?: boolean },
): number | null {
  const decision = resolveReturnScrollDecision(saved, restoreSequence, options);
  return decision.kind === "viewport" ? decision.viewportY : null;
}

/**
 * 零高度时 xterm 可能把 viewport 报成 0。
 * 折叠态上报 0 时同时保留已记录的 viewportY 与 isAtBottom，避免 baseY=0 把离底误写为贴底；
 * 仅在没有任何历史记录时跳过写入。返回 null 表示不要覆盖缓存。
 */
export function resolveViewportSnapshotToPersist(input: {
  reportedViewportY: number;
  baseY: number;
  hostWidth: number;
  hostHeight: number;
  saved: TerminalViewState | null;
}): TerminalViewportSnapshotToPersist | null {
  const collapsed = input.hostWidth === 0 || input.hostHeight === 0;
  if (collapsed && input.reportedViewportY === 0) {
    if (input.saved === null) {
      return null;
    }
    return {
      viewportY: input.saved.viewportY,
      isAtBottom: input.saved.isAtBottom === true,
    };
  }
  return {
    viewportY: input.reportedViewportY,
    isAtBottom: input.reportedViewportY >= input.baseY,
  };
}
