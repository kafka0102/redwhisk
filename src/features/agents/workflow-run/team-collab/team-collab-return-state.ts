// 小队协作总览流（.room-stream.team-feed）的返回阅读位置缓存。
//
// 按 runId 记录最近一次滚动偏移（clamp >= 0，非有限值归 0），并配合 LRU 淘汰
// 与写者代际防止清理后的旧实例在卸载时复活过期位置。

import {
  evictLruEntries,
  touchLruEntry,
} from "../../../../shared/workspace/lru-map";

export const MAX_TEAM_COLLAB_RETURN_STATES = 200;
const MAX_TEAM_COLLAB_RETURN_GENERATIONS = 400;

export interface TeamCollabReturnState {
  scrollOffset: number;
}

export interface TeamCollabReturnStateWriter {
  readonly runId: number;
  readonly generation: number;
}

const returnStateByRunId = new Map<number, TeamCollabReturnState>();
const writerGenerationByRunId = new Map<number, number>();

/** 为当前挂载的小队协作总览流创建写者；run 被清理后，旧写者不能再写入。 */
export function createTeamCollabReturnStateWriter(
  runId: number,
): TeamCollabReturnStateWriter {
  return {
    runId,
    generation: writerGenerationByRunId.get(runId) ?? 0,
  };
}

function pruneStaleReturnGenerations(): void {
  if (writerGenerationByRunId.size <= MAX_TEAM_COLLAB_RETURN_GENERATIONS) {
    return;
  }
  evictLruEntries(
    writerGenerationByRunId,
    MAX_TEAM_COLLAB_RETURN_GENERATIONS,
    (id) => returnStateByRunId.has(id),
  );
}

/** 读取某 run 记录的返回状态并刷新 LRU；从未记录过时返回 null。 */
export function readTeamCollabReturnState(
  runId: number,
): TeamCollabReturnState | null {
  const existing = returnStateByRunId.get(runId);
  if (existing === undefined) {
    return null;
  }
  touchLruEntry(returnStateByRunId, runId, existing);
  return existing;
}

/** 记录某 run 的返回状态；负数与非有限偏移归 0，过期写者会被忽略。 */
export function writeTeamCollabReturnState(
  writer: TeamCollabReturnStateWriter,
  state: TeamCollabReturnState,
): void {
  if ((writerGenerationByRunId.get(writer.runId) ?? 0) !== writer.generation) {
    return;
  }
  const scrollOffset = Number.isFinite(state.scrollOffset)
    ? Math.max(0, state.scrollOffset)
    : 0;
  touchLruEntry(returnStateByRunId, writer.runId, { scrollOffset });
  evictLruEntries(
    returnStateByRunId,
    MAX_TEAM_COLLAB_RETURN_STATES,
    () => false,
  );
}

/** 清理某 run 的返回状态，并递增写者代际使当前挂载实例的后续写入失效。 */
export function clearTeamCollabReturnState(runId: number): void {
  returnStateByRunId.delete(runId);
  touchLruEntry(
    writerGenerationByRunId,
    runId,
    (writerGenerationByRunId.get(runId) ?? 0) + 1,
  );
  pruneStaleReturnGenerations();
}

/** 仅供测试隔离：module-level 单例会跨用例残留。 */
export function resetTeamCollabReturnStateCacheForTests(): void {
  returnStateByRunId.clear();
  writerGenerationByRunId.clear();
}
