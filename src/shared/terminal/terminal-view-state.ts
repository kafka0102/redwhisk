import { evictLruEntries, touchLruEntry } from "../workspace/lru-map";

/**
 * 终端视图滚动状态缓存。
 *
 * 用于在 workspace tab / Activity 切换与窗口失焦聚焦后恢复滚动位置：
 * - 隐藏、失焦或卸载时记录 viewportY、sequence 与离开时 Turn 运行状态
 * - 项目终端：sequence 未变则恢复原滚动位置；sequence 前进则滚到最新底部
 * - Agent 会话终端可另传「切回是否滚到底」，并在离开运行/返回结束时回到底部
 */
export interface TerminalViewState {
  sequence: number;
  viewportY: number;
  wasTurnRunning?: boolean;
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
 * - `scrollToBottom === true` → 滚到底
 * - 无历史记录 → 滚到底
 * - 离开时 Turn 仍在运行（`saved.wasTurnRunning === true`） → 滚到底
 * - `scrollToBottom === false` → 恢复离开前 viewportY，即使 sequence 已前进
 * - 未指定时：sequence 未变恢复原 viewportY；否则滚到底
 */
export function resolveReturnScrollDecision(
  saved: TerminalViewState | null,
  restoreSequence: number,
  options?: { scrollToBottom?: boolean },
): TerminalReturnScrollDecision {
  if (options?.scrollToBottom === true) {
    return { kind: "bottom" };
  }
  if (saved === null) {
    return { kind: "bottom" };
  }
  if (saved.wasTurnRunning === true) {
    return { kind: "bottom" };
  }
  if (options?.scrollToBottom === false) {
    return { kind: "viewport", viewportY: saved.viewportY };
  }
  if (saved.sequence === restoreSequence) {
    return { kind: "viewport", viewportY: saved.viewportY };
  }
  return { kind: "bottom" };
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
 * 已记录的位置（含真实顶部 0）不得在折叠态丢弃；仅在没有任何历史记录时跳过写入。
 * 返回 null 表示不要覆盖缓存。
 */
export function viewportYToPersist(
  reportedViewportY: number,
  hostWidth: number,
  hostHeight: number,
  savedViewportY: number | null,
): number | null {
  const collapsed = hostWidth === 0 || hostHeight === 0;
  if (collapsed && reportedViewportY === 0) {
    return savedViewportY;
  }
  return reportedViewportY;
}
