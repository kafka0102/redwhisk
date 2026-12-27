import { beforeEach, describe, expect, it } from "vitest";

import {
  clearArchiveReviewScrollState,
  createArchiveReviewScrollWriter,
  readArchiveReviewScrollOffset,
  resetArchiveReviewScrollStateForTests,
  writeArchiveReviewScrollOffset,
} from "./archive-review-scroll-state";

beforeEach(() => {
  resetArchiveReviewScrollStateForTests();
});

describe("archive-review-scroll-state", () => {
  it("未记录时返回 null", () => {
    expect(readArchiveReviewScrollOffset(1)).toBeNull();
  });

  it("写入后可读回，负数与非有限值按 0 处理", () => {
    const writer = createArchiveReviewScrollWriter(1);
    writeArchiveReviewScrollOffset(writer, 220);
    expect(readArchiveReviewScrollOffset(1)).toBe(220);

    writeArchiveReviewScrollOffset(writer, 0);
    expect(readArchiveReviewScrollOffset(1)).toBe(0);

    writeArchiveReviewScrollOffset(writer, -18);
    expect(readArchiveReviewScrollOffset(1)).toBe(0);

    writeArchiveReviewScrollOffset(writer, Number.NaN);
    expect(readArchiveReviewScrollOffset(1)).toBe(0);
  });

  it("按 sessionId 隔离，同 session 以后写入为准", () => {
    const firstWriter = createArchiveReviewScrollWriter(1);
    const secondWriter = createArchiveReviewScrollWriter(2);

    writeArchiveReviewScrollOffset(firstWriter, 110);
    writeArchiveReviewScrollOffset(secondWriter, 340);
    writeArchiveReviewScrollOffset(firstWriter, 220);

    expect(readArchiveReviewScrollOffset(1)).toBe(220);
    expect(readArchiveReviewScrollOffset(2)).toBe(340);
  });

  it("清理后旧写者被忽略防复活，新建写者可正常写入", () => {
    const staleWriter = createArchiveReviewScrollWriter(7);
    writeArchiveReviewScrollOffset(staleWriter, 220);
    expect(readArchiveReviewScrollOffset(7)).toBe(220);

    clearArchiveReviewScrollState(7);
    expect(readArchiveReviewScrollOffset(7)).toBeNull();

    // 删除后卸载 cleanup 使用旧写者尝试写回：必须被忽略。
    writeArchiveReviewScrollOffset(staleWriter, 220);
    expect(readArchiveReviewScrollOffset(7)).toBeNull();

    // 复用同一 sessionId 的新实例取得新代际写者后可正常写入。
    const freshWriter = createArchiveReviewScrollWriter(7);
    writeArchiveReviewScrollOffset(freshWriter, 145);
    expect(readArchiveReviewScrollOffset(7)).toBe(145);

    // 旧写者继续尝试覆写仍被忽略。
    writeArchiveReviewScrollOffset(staleWriter, 999);
    expect(readArchiveReviewScrollOffset(7)).toBe(145);
  });

  it("scrollOffsetBySessionId 超过 150 条时淘汰最旧项且读取会刷新 LRU", () => {
    for (let sessionId = 1; sessionId <= 150; sessionId += 1) {
      writeArchiveReviewScrollOffset(
        createArchiveReviewScrollWriter(sessionId),
        sessionId * 10,
      );
    }

    // 读取最旧的 session 1，应将其刷新到最新位。
    expect(readArchiveReviewScrollOffset(1)).toBe(10);

    // 写入第 151 条时应淘汰 session 2，而非刚被读取的 session 1。
    writeArchiveReviewScrollOffset(createArchiveReviewScrollWriter(151), 1510);

    expect(readArchiveReviewScrollOffset(1)).toBe(10);
    expect(readArchiveReviewScrollOffset(2)).toBeNull();
    expect(readArchiveReviewScrollOffset(151)).toBe(1510);

    // 再次写入第 152 条时应淘汰 session 3（session 1 已被刷新）。
    writeArchiveReviewScrollOffset(createArchiveReviewScrollWriter(152), 1520);
    expect(readArchiveReviewScrollOffset(1)).toBe(10);
    expect(readArchiveReviewScrollOffset(3)).toBeNull();
    expect(readArchiveReviewScrollOffset(152)).toBe(1520);
  });

  it("writerGenerationBySessionId 超过 300 条时淘汰最旧未受保护代际", () => {
    const staleWriter = createArchiveReviewScrollWriter(1);
    clearArchiveReviewScrollState(1);

    // 先确认清理后旧写者确实因代际 1 !== 0 而被拒绝写入。
    writeArchiveReviewScrollOffset(staleWriter, 50);
    expect(readArchiveReviewScrollOffset(1)).toBeNull();

    // 清理 2..301 共 300 个其他 session，session 1 无滚动偏移应被淘汰回代际 0。
    for (let sessionId = 2; sessionId <= 301; sessionId += 1) {
      clearArchiveReviewScrollState(sessionId);
    }

    // session 1 的代际记录被淘汰后回落 0，与 staleWriter.generation(0) 一致。
    writeArchiveReviewScrollOffset(staleWriter, 77);
    expect(readArchiveReviewScrollOffset(1)).toBe(77);
  });

  it("writerGenerationBySessionId 裁剪时保护仍有 scrollOffset 的 session", () => {
    const staleWriter = createArchiveReviewScrollWriter(1);
    clearArchiveReviewScrollState(1);
    const activeWriter = createArchiveReviewScrollWriter(1);
    writeArchiveReviewScrollOffset(activeWriter, 123);

    // 清理 2..305 超过 300 条上限，session 1 仍存在于 scrollOffsetBySessionId 须受保护。
    for (let sessionId = 2; sessionId <= 305; sessionId += 1) {
      clearArchiveReviewScrollState(sessionId);
    }

    writeArchiveReviewScrollOffset(staleWriter, 999);
    expect(readArchiveReviewScrollOffset(1)).toBe(123);
  });
});
