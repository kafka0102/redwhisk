// Agent session pane 的 LRU 实例池 hook。
//
// 配合 `agents-session-pane.tsx` 中「按 sessionId 缓存 AgentSessionView 实例」
// 的渲染策略使用：已访问过的 session 切回时复用已挂载实例，避免重挂载导致消息流
// DOM 重建（这是切 session / 切 tab 主线程卡顿的根因）。超出上限时淘汰最久未访问
// 的实例，控制常驻内存与 WebView 渲染压力。
//
// 软保活策略：调用方通过 `isOpenSession` 标记需要优先保留的活跃会话（如当前正在
// 执行 Turn 的会话）；空闲会话按 LRU 淘汰至 `maxCached`。若同时传入 `hardMaxCached`，
// 在并发活跃会话超出硬上限时也会回收最久未访问的后台会话，避免实例池无限增长。
// （后端 Agent 进程句柄由 Rust `AppState::agent_sessions` 持有，卸载 React 实例只
// 退订 Tauri 事件监听，不会终止后台进程。）
//
// 实现说明：当前选中 session 变化时，在 render 阶段同步把它加入缓存（React 支持
// 在 render 中调用同组件 setState 触发立即重渲染，等价于 getDerivedStateFromProps）。
// 不能用 useEffect 延迟 touch——那会让首次渲染时实例池为空，导致依赖同步渲染的
// 断言（getByLabelText）以及首帧可见性出现问题。用 useState 而非 useRef 记录上次
// touch 值，避免在 render 中访问 ref（react-hooks/refs 规则）。

import { useCallback, useState } from "react";

interface UseSessionPaneCacheArgs {
  // 当前选中的 session id；为 null 表示无选中 session。
  currentSessionId: number | null;
  // 软上限：空闲会话被淘汰至此数量。
  maxCached: number;
  // 可选硬上限：即使全部命中 isOpenSession，后台实例总量也不超过此上限。
  hardMaxCached?: number;
  // 判断某个 session 是否应优先免疫软淘汰（例如正在运行 Turn 的会话）。
  isOpenSession: (sessionId: number) => boolean;
}

interface SessionPaneCache {
  // 按 LRU 顺序排列的 session id 数组，末尾为最近访问。
  cachedSessionIds: number[];
  // 从缓存中移除某个 session id（删除 session 时调用）。
  remove: (sessionId: number) => void;
}

function reconcileCachedSessionIds(
  current: readonly number[],
  currentSessionId: number | null,
  maxCached: number,
  isOpenSession: (sessionId: number) => boolean,
  hardMaxCached?: number,
): number[] {
  const next = [...current];
  while (next.length > maxCached) {
    const evictIndex = next.findIndex(
      (id) => id !== currentSessionId && !isOpenSession(id),
    );
    if (evictIndex === -1) {
      break;
    }
    next.splice(evictIndex, 1);
  }
  if (hardMaxCached !== undefined) {
    const ceiling = Math.max(1, maxCached, hardMaxCached);
    if (next.length > ceiling) {
      next.splice(0, next.length - ceiling);
    }
  }
  return next;
}

function areIdArraysEqual(
  left: readonly number[],
  right: readonly number[],
): boolean {
  return (
    left.length === right.length &&
    left.every((id, index) => id === right[index])
  );
}

export function useSessionPaneCache({
  currentSessionId,
  maxCached,
  hardMaxCached,
  isOpenSession,
}: UseSessionPaneCacheArgs): SessionPaneCache {
  const [cachedSessionIds, setCachedSessionIds] = useState<number[]>([]);
  // 记录上次 touch 过的 sessionId，用于在 render 阶段判断是否需要更新。
  // 用 useState 而非 useRef，因为在 render 中读取/更新 state 是安全的。
  const [lastTouched, setLastTouched] = useState<number | null>(null);

  // render 阶段同步处理 currentSessionId 变化：保证当前选中 session 在本次渲染
  // 结束前就已进入缓存，实例池能立即渲染对应的 AgentSessionView。
  if (currentSessionId !== null && lastTouched !== currentSessionId) {
    setLastTouched(currentSessionId);
    setCachedSessionIds((current) => {
      // 先移除已存在的同一 sessionId（避免重复），再追加到末尾。
      const filtered = current.filter((id) => id !== currentSessionId);
      filtered.push(currentSessionId);
      return reconcileCachedSessionIds(
        filtered,
        currentSessionId,
        maxCached,
        isOpenSession,
        hardMaxCached,
      );
    });
  } else if (cachedSessionIds.length > maxCached) {
    // 当后台会话的 Turn 结束（isOpenSession 从 true 变为 false）且缓存超出上限时，
    // 在 render 阶段同步回收溢出条目，避免等到用户下次切换会话才释放内存。
    const reconciled = reconcileCachedSessionIds(
      cachedSessionIds,
      currentSessionId,
      maxCached,
      isOpenSession,
      hardMaxCached,
    );
    if (!areIdArraysEqual(cachedSessionIds, reconciled)) {
      setCachedSessionIds(reconciled);
    }
  }

  // currentSessionId 变为 null（无选中 session）时重置 lastTouched，
  // 使下次选中新 session 时能重新触发 touch。
  if (currentSessionId === null && lastTouched !== null) {
    setLastTouched(null);
  }

  const remove = useCallback((sessionId: number) => {
    setCachedSessionIds((current) => current.filter((id) => id !== sessionId));
  }, []);

  return { cachedSessionIds, remove };
}
