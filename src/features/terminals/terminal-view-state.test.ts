import { afterEach, describe, expect, it } from "vitest";

import {
  agentTuiTerminalViewKey,
  clearTerminalViewState,
  clearTerminalViewStatesForTests,
  createTerminalViewStateWriter,
  peekTerminalViewState,
  resolveHistoryScrollViewportY,
  resolveReturnScrollDecision,
  saveTerminalViewState,
  viewportYToPersist,
  writeTerminalViewState,
} from "./terminal-view-state";

describe("terminal-view-state", () => {
  afterEach(() => {
    clearTerminalViewStatesForTests();
  });

  it("stores and peeks view state by key", () => {
    expect(peekTerminalViewState("t1")).toBeNull();

    saveTerminalViewState("t1", { sequence: 3, viewportY: 12 });
    expect(peekTerminalViewState("t1")).toEqual({
      sequence: 3,
      viewportY: 12,
    });

    saveTerminalViewState("t1", { sequence: 5, viewportY: 0 });
    expect(peekTerminalViewState("t1")).toEqual({
      sequence: 5,
      viewportY: 0,
    });
    expect(peekTerminalViewState("t2")).toBeNull();
  });

  it("restores viewport only when restore sequence is unchanged", () => {
    expect(resolveHistoryScrollViewportY(null, 1)).toBeNull();
    expect(
      resolveHistoryScrollViewportY({ sequence: 10, viewportY: 7 }, 10),
    ).toBe(7);
    expect(
      resolveHistoryScrollViewportY({ sequence: 10, viewportY: 7 }, 11),
    ).toBeNull();
  });

  it("builds agent TUI terminal view key", () => {
    expect(agentTuiTerminalViewKey("proj-1", "sess-1")).toBe(
      "agent-tui:proj-1:sess-1",
    );
    expect(agentTuiTerminalViewKey(42, 99)).toBe("agent-tui:42:99");
  });

  it("preserves explicit top viewportY 0 and resolves persisted viewportY", () => {
    expect(viewportYToPersist(0, 0, 0, 0)).toBe(0);
    expect(viewportYToPersist(0, 0, 0, 18)).toBe(18);
    expect(viewportYToPersist(0, 0, 0, null)).toBeNull();
    expect(viewportYToPersist(0, 800, 400, 40)).toBe(0);
    expect(viewportYToPersist(24, 800, 400, null)).toBe(24);
  });

  it("invalidates stale writers on clearTerminalViewState and allows new writers", () => {
    const writer1 = createTerminalViewStateWriter("t1");
    const otherWriter = createTerminalViewStateWriter("t2");
    writeTerminalViewState(writer1, {
      sequence: 1,
      viewportY: 10,
      wasTurnRunning: true,
    });
    writeTerminalViewState(otherWriter, {
      sequence: 1,
      viewportY: 4,
      wasTurnRunning: false,
    });

    clearTerminalViewState("t1");
    expect(peekTerminalViewState("t1")).toBeNull();
    expect(peekTerminalViewState("t2")).toEqual({
      sequence: 1,
      viewportY: 4,
      wasTurnRunning: false,
    });

    // 旧 writer 后续写入不得复活已删除会话缓存
    writeTerminalViewState(writer1, {
      sequence: 2,
      viewportY: 12,
      wasTurnRunning: false,
    });
    expect(peekTerminalViewState("t1")).toBeNull();

    // 同 key 新建 writer 恢复可写
    const writer2 = createTerminalViewStateWriter("t1");
    writeTerminalViewState(writer2, {
      sequence: 3,
      viewportY: 0,
      wasTurnRunning: false,
    });
    expect(peekTerminalViewState("t1")).toEqual({
      sequence: 3,
      viewportY: 0,
      wasTurnRunning: false,
    });
  });

  it("resolves all 8 return-scroll truth combinations plus active and empty bounds", () => {
    const truthMatrix: Array<{
      label: string;
      wasTurnRunning: boolean;
      sequenceMatches: boolean;
      scrollToBottom: boolean | undefined;
      viewportY: number;
      expected: ReturnType<typeof resolveReturnScrollDecision>;
    }> = [
      {
        label: "false + wasRunning + seqSame",
        scrollToBottom: false,
        wasTurnRunning: true,
        sequenceMatches: true,
        viewportY: 8,
        expected: { kind: "viewport", viewportY: 8 },
      },
      {
        label: "false + wasRunning + seqAdvanced",
        scrollToBottom: false,
        wasTurnRunning: true,
        sequenceMatches: false,
        viewportY: 8,
        expected: { kind: "viewport", viewportY: 8 },
      },
      {
        label: "false + notRunning + seqSame",
        scrollToBottom: false,
        wasTurnRunning: false,
        sequenceMatches: true,
        viewportY: 0,
        expected: { kind: "viewport", viewportY: 0 },
      },
      {
        label: "false + notRunning + seqAdvanced",
        scrollToBottom: false,
        wasTurnRunning: false,
        sequenceMatches: false,
        viewportY: 8,
        expected: { kind: "viewport", viewportY: 8 },
      },
      {
        label: "undefined + wasRunning + seqSame",
        scrollToBottom: undefined,
        wasTurnRunning: true,
        sequenceMatches: true,
        viewportY: 8,
        expected: { kind: "viewport", viewportY: 8 },
      },
      {
        label: "undefined + wasRunning + seqAdvanced",
        scrollToBottom: undefined,
        wasTurnRunning: true,
        sequenceMatches: false,
        viewportY: 8,
        expected: { kind: "bottom" },
      },
      {
        label: "undefined + notRunning + seqSame",
        scrollToBottom: undefined,
        wasTurnRunning: false,
        sequenceMatches: true,
        viewportY: 8,
        expected: { kind: "viewport", viewportY: 8 },
      },
      {
        label: "undefined + notRunning + seqAdvanced",
        scrollToBottom: undefined,
        wasTurnRunning: false,
        sequenceMatches: false,
        viewportY: 8,
        expected: { kind: "bottom" },
      },
    ];

    for (const row of truthMatrix) {
      const saved = {
        sequence: 10,
        viewportY: row.viewportY,
        wasTurnRunning: row.wasTurnRunning,
      };
      const restoreSequence = row.sequenceMatches ? 10 : 12;
      expect(
        resolveReturnScrollDecision(saved, restoreSequence, {
          scrollToBottom: row.scrollToBottom,
        }),
        row.label,
      ).toEqual(row.expected);
    }

    expect(
      resolveReturnScrollDecision(
        { sequence: 10, viewportY: 8, wasTurnRunning: false },
        10,
        { scrollToBottom: true },
      ),
    ).toEqual({ kind: "bottom" });
    expect(
      resolveReturnScrollDecision(null, 10, { scrollToBottom: false }),
    ).toEqual({ kind: "bottom" });
    expect(resolveReturnScrollDecision(null, 10)).toEqual({ kind: "bottom" });
  });
});
