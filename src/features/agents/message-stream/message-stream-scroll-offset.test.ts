import { beforeEach, describe, expect, it } from "vitest";

import {
  clearMessageStreamScrollOffset,
  readMessageStreamScrollOffset,
  readMessageStreamReturnState,
  resetMessageStreamScrollOffsetCacheForTests,
  writeMessageStreamScrollOffset,
  writeMessageStreamReturnState,
} from "./message-stream-scroll-offset";

beforeEach(() => {
  resetMessageStreamScrollOffsetCacheForTests();
});

describe("message-stream-scroll-offset", () => {
  it("未记录时返回 null", () => {
    expect(readMessageStreamScrollOffset(1)).toBeNull();
  });

  it("写入后可读回，负数按 0 处理", () => {
    writeMessageStreamScrollOffset(1, 320);
    expect(readMessageStreamScrollOffset(1)).toBe(320);

    writeMessageStreamScrollOffset(1, -12);
    expect(readMessageStreamScrollOffset(1)).toBe(0);
  });

  it("按 session 隔离，同 session 以后写入为准", () => {
    writeMessageStreamScrollOffset(1, 10);
    writeMessageStreamScrollOffset(2, 20);
    writeMessageStreamScrollOffset(1, 30);

    expect(readMessageStreamScrollOffset(1)).toBe(30);
    expect(readMessageStreamScrollOffset(2)).toBe(20);
  });

  it("清除后返回 null", () => {
    writeMessageStreamReturnState(1, {
      scrollOffset: 320,
      wasTurnRunning: true,
    });
    clearMessageStreamScrollOffset(1);

    expect(readMessageStreamScrollOffset(1)).toBeNull();
    expect(readMessageStreamReturnState(1)).toBeNull();
  });

  it("按 session 记录离开时的运行状态", () => {
    writeMessageStreamReturnState(1, {
      scrollOffset: 120,
      wasTurnRunning: true,
    });
    writeMessageStreamReturnState(2, {
      scrollOffset: 240,
      wasTurnRunning: false,
    });

    expect(readMessageStreamReturnState(1)).toEqual({
      scrollOffset: 120,
      wasTurnRunning: true,
    });
    expect(readMessageStreamReturnState(2)).toEqual({
      scrollOffset: 240,
      wasTurnRunning: false,
    });
  });

  it("只更新滚动位置时保留已有运行状态", () => {
    writeMessageStreamReturnState(1, {
      scrollOffset: 120,
      wasTurnRunning: true,
    });
    writeMessageStreamScrollOffset(1, 80);

    expect(readMessageStreamReturnState(1)).toEqual({
      scrollOffset: 80,
      wasTurnRunning: true,
    });
  });
});
