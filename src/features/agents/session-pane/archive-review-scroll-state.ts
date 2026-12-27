// 已完成 Issue 归档回看视图的滚动位置缓存。
//
// 背景：切离 Agents Activity、切换 Session、切换同 Session 工作区 Tab、
// 在归档与只读回看终端之间切换或窗口失焦再聚焦时，需保留归档 Markdown 的阅读位置。
//
// session 删除时必须调用 `clearArchiveReviewScrollState`。清理会移除缓存并递增该
// sessionId 的写者代际，防止已挂载归档视图的卸载 cleanup 在删除后复活状态；
// 之后复用同一 id（SQLite INTEGER PRIMARY KEY 无 AUTOINCREMENT）的新会话会取得新代际。

import {
  evictLruEntries,
  touchLruEntry,
} from "../../../shared/workspace/lru-map";

export interface ArchiveReviewScrollWriter {
  readonly sessionId: number;
  readonly generation: number;
}

const MAX_ARCHIVE_REVIEW_SCROLL_ENTRIES = 150;
const MAX_ARCHIVE_REVIEW_WRITER_GENERATIONS = 300;

const scrollOffsetBySessionId = new Map<number, number>();
const writerGenerationBySessionId = new Map<number, number>();

function readWriterGeneration(sessionId: number): number {
  return writerGenerationBySessionId.get(sessionId) ?? 0;
}

/** 为当前归档视图创建写者；session 被清理后，旧写者不能再写入。 */
export function createArchiveReviewScrollWriter(
  sessionId: number,
): ArchiveReviewScrollWriter {
  return {
    sessionId,
    generation: readWriterGeneration(sessionId),
  };
}

/** 读取某 session 记录的归档滚动偏移；从未记录过时返回 null。 */
export function readArchiveReviewScrollOffset(
  sessionId: number,
): number | null {
  const offset = scrollOffsetBySessionId.get(sessionId);
  if (offset === undefined) {
    return null;
  }
  touchLruEntry(scrollOffsetBySessionId, sessionId, offset);
  return offset;
}

/** 记录某 session 的归档滚动偏移（>= 0）；来自已清理 session 的旧写者会被忽略。 */
export function writeArchiveReviewScrollOffset(
  writer: ArchiveReviewScrollWriter,
  offset: number,
): void {
  if (readWriterGeneration(writer.sessionId) !== writer.generation) {
    return;
  }
  const normalizedOffset = Number.isFinite(offset) ? Math.max(0, offset) : 0;
  touchLruEntry(scrollOffsetBySessionId, writer.sessionId, normalizedOffset);
  evictLruEntries(
    scrollOffsetBySessionId,
    MAX_ARCHIVE_REVIEW_SCROLL_ENTRIES,
    () => false,
  );
}

/** 删除 session 时清理其归档滚动缓存，并使当前挂载实例的后续写入失效。 */
export function clearArchiveReviewScrollState(sessionId: number): void {
  scrollOffsetBySessionId.delete(sessionId);
  touchLruEntry(
    writerGenerationBySessionId,
    sessionId,
    readWriterGeneration(sessionId) + 1,
  );
  evictLruEntries(
    writerGenerationBySessionId,
    MAX_ARCHIVE_REVIEW_WRITER_GENERATIONS,
    (id) => scrollOffsetBySessionId.has(id),
  );
}

/** 仅供测试隔离：module-level 单例会跨用例残留。 */
export function resetArchiveReviewScrollStateForTests(): void {
  scrollOffsetBySessionId.clear();
  writerGenerationBySessionId.clear();
}
