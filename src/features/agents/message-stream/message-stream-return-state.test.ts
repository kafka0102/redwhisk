import { beforeEach, describe, expect, it } from "vitest";

import {
  clearMessageStreamReturnState,
  createMessageStreamReturnStateWriter,
  MAX_MESSAGE_STREAM_RETURN_STATES,
  readMessageStreamReturnState,
  resetMessageStreamReturnStateCacheForTests,
  writeMessageStreamReturnState,
} from "./message-stream-return-state";

beforeEach(() => {
  resetMessageStreamReturnStateCacheForTests();
});

describe("message-stream-return-state", () => {
  it("未记录时返回 null", () => {
    expect(readMessageStreamReturnState(1)).toBeNull();
  });

  it("写入后可读回，负数按 0 处理", () => {
    const writer = createMessageStreamReturnStateWriter(1);
    writeMessageStreamReturnState(writer, {
      scrollOffset: 320,
      wasTurnRunning: false,
    });
    expect(readMessageStreamReturnState(1)).toEqual({
      scrollOffset: 320,
      wasTurnRunning: false,
    });

    writeMessageStreamReturnState(writer, {
      scrollOffset: -12,
      wasTurnRunning: true,
    });
    expect(readMessageStreamReturnState(1)).toEqual({
      scrollOffset: 0,
      wasTurnRunning: true,
    });
  });

  it("按 session 隔离，同 session 以后写入为准", () => {
    const firstWriter = createMessageStreamReturnStateWriter(1);
    const secondWriter = createMessageStreamReturnStateWriter(2);
    writeMessageStreamReturnState(firstWriter, {
      scrollOffset: 10,
      wasTurnRunning: false,
    });
    writeMessageStreamReturnState(secondWriter, {
      scrollOffset: 20,
      wasTurnRunning: true,
    });
    writeMessageStreamReturnState(firstWriter, {
      scrollOffset: 30,
      wasTurnRunning: false,
    });

    expect(readMessageStreamReturnState(1)).toEqual({
      scrollOffset: 30,
      wasTurnRunning: false,
    });
    expect(readMessageStreamReturnState(2)).toEqual({
      scrollOffset: 20,
      wasTurnRunning: true,
    });
  });

  it("清理后旧写者不能复活状态，复用 id 的新写者可以正常写入", () => {
    const deletedSessionWriter = createMessageStreamReturnStateWriter(1);
    writeMessageStreamReturnState(deletedSessionWriter, {
      scrollOffset: 320,
      wasTurnRunning: true,
    });

    clearMessageStreamReturnState(1);
    writeMessageStreamReturnState(deletedSessionWriter, {
      scrollOffset: 320,
      wasTurnRunning: true,
    });

    expect(readMessageStreamReturnState(1)).toBeNull();

    const reusedSessionWriter = createMessageStreamReturnStateWriter(1);
    writeMessageStreamReturnState(reusedSessionWriter, {
      scrollOffset: 80,
      wasTurnRunning: false,
    });
    writeMessageStreamReturnState(deletedSessionWriter, {
      scrollOffset: 320,
      wasTurnRunning: true,
    });
    expect(readMessageStreamReturnState(1)).toEqual({
      scrollOffset: 80,
      wasTurnRunning: false,
    });
  });

  it("淘汰最久未访问项并清理超限 generations", () => {
    for (let i = 1; i <= MAX_MESSAGE_STREAM_RETURN_STATES; i += 1) {
      const writer = createMessageStreamReturnStateWriter(i);
      writeMessageStreamReturnState(writer, {
        scrollOffset: i,
        wasTurnRunning: false,
      });
    }
    expect(readMessageStreamReturnState(1)).toEqual({
      scrollOffset: 1,
      wasTurnRunning: false,
    });
    const newWriter = createMessageStreamReturnStateWriter(999);
    writeMessageStreamReturnState(newWriter, {
      scrollOffset: 99,
      wasTurnRunning: true,
    });
    expect(readMessageStreamReturnState(1)).not.toBeNull();
    expect(readMessageStreamReturnState(2)).toBeNull();
    expect(readMessageStreamReturnState(999)).toEqual({
      scrollOffset: 99,
      wasTurnRunning: true,
    });

    for (let i = 1000; i <= 1450; i += 1) {
      clearMessageStreamReturnState(i);
    }
    expect(readMessageStreamReturnState(1)).not.toBeNull();
  });
});
