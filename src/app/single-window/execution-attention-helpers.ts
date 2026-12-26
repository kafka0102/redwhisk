import type { AgentSessionListItem } from "../../features/agents/agent-session-commands";

/** 比较两个数字集合是否包含完全相同的元素。 */
export function areNumberSetsEqual(
  a: ReadonlySet<number>,
  b: ReadonlySet<number>,
): boolean {
  if (a.size !== b.size) {
    return false;
  }
  for (const item of a) {
    if (!b.has(item)) {
      return false;
    }
  }
  return true;
}

/** 清理已不再处于 requested 状态的会话跟踪 ID，确保后续再次进入时可被重新清零。 */
export function syncClearedRequestedAttentionIds(
  visibleSessions: readonly AgentSessionListItem[],
  clearedIds: Set<number>,
): void {
  const activeRequestedIds = new Set<number>();
  for (const session of visibleSessions) {
    if (session.attention === "requested") {
      activeRequestedIds.add(session.sessionId);
    }
  }
  for (const trackedId of clearedIds) {
    if (!activeRequestedIds.has(trackedId)) {
      clearedIds.delete(trackedId);
    }
  }
}
