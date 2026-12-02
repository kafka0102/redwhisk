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
});
