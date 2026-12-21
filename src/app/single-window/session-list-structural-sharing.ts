import type { AgentSessionListItem } from "../../features/agents/agent-session-commands";

function areSessionsShallowEqual(
  prev: AgentSessionListItem,
  next: AgentSessionListItem,
): boolean {
  if (prev === next) {
    return true;
  }
  const prevKeys = Object.keys(prev) as Array<keyof AgentSessionListItem>;
  const nextKeys = Object.keys(next) as Array<keyof AgentSessionListItem>;
  if (prevKeys.length !== nextKeys.length) {
    return false;
  }
  for (const key of prevKeys) {
    if (!Object.prototype.hasOwnProperty.call(next, key)) {
      return false;
    }
    if (!Object.is(prev[key], next[key])) {
      return false;
    }
  }
  return true;
}

/** 按 sessionId 对齐并逐字段 Object.is 浅比较会话条目，未变更项与未变更数组复用原引用。 */
export function mergeSessionsWithStructuralSharing(
  prev: AgentSessionListItem[],
  next: AgentSessionListItem[],
): AgentSessionListItem[] {
  if (prev === next) {
    return prev;
  }
  if (prev.length === 0 && next.length === 0) {
    return prev;
  }
  const prevById = new Map<number, AgentSessionListItem>();
  for (const session of prev) {
    prevById.set(session.sessionId, session);
  }
  let allSame = prev.length === next.length;
  const merged = next.map((nextSession, index) => {
    const prevSession = prevById.get(nextSession.sessionId);
    const entry =
      prevSession && areSessionsShallowEqual(prevSession, nextSession)
        ? prevSession
        : nextSession;
    if (allSame && entry !== prev[index]) {
      allSame = false;
    }
    return entry;
  });
  return allSame ? prev : merged;
}
