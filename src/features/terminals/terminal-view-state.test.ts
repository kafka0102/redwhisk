import { afterEach, describe, expect, it } from "vitest";

import {
  agentTuiTerminalViewKey,
  clearTerminalViewState,
  clearTerminalViewStatesForTests,
  createTerminalViewStateWriter,
  peekTerminalViewState,
  resolveHistoryScrollViewportY,
  resolveReturnScrollDecision,
  resolveViewportSnapshotToPersist,
  saveTerminalViewState,
  writeTerminalViewState,
} from "./terminal-view-state";

describe("terminal-view-state", () => {
  afterEach(() => {
    clearTerminalViewStatesForTests();
  });

  it("stores and peeks view state by key", () => {
    expect(peekTerminalViewState("t1")).toBeNull();

    saveTerminalViewState("t1", {
      sequence: 3,
      viewportY: 12,
      isAtBottom: false,
    });
    expect(peekTerminalViewState("t1")).toEqual({
      sequence: 3,
      viewportY: 12,
      isAtBottom: false,
    });

    saveTerminalViewState("t1", {
      sequence: 5,
      viewportY: 0,
      isAtBottom: false,
    });
    expect(peekTerminalViewState("t1")).toEqual({
      sequence: 5,
      viewportY: 0,
      isAtBottom: false,
    });
    expect(peekTerminalViewState("t2")).toBeNull();
  });

  it("preserves off-bottom viewport regardless of sequence and follows bottom when at bottom or empty", () => {
    expect(resolveHistoryScrollViewportY(null, 1)).toBeNull();
    expect(
      resolveHistoryScrollViewportY(
        { sequence: 10, viewportY: 40, isAtBottom: true },
        10,
      ),
    ).toBeNull();
    expect(
      resolveHistoryScrollViewportY(
        { sequence: 10, viewportY: 40, isAtBottom: true },
        11,
      ),
    ).toBeNull();
    expect(
      resolveHistoryScrollViewportY(
        { sequence: 10, viewportY: 7, isAtBottom: false },
        10,
      ),
    ).toBe(7);
    expect(
      resolveHistoryScrollViewportY(
        { sequence: 10, viewportY: 7, isAtBottom: false },
        11,
      ),
    ).toBe(7);
    expect(
      resolveHistoryScrollViewportY({ sequence: 10, viewportY: 7 }, 11),
    ).toBe(7);
  });

  it("builds agent TUI terminal view key", () => {
    expect(agentTuiTerminalViewKey("proj-1", "sess-1")).toBe(
      "agent-tui:proj-1:sess-1",
    );
    expect(agentTuiTerminalViewKey(42, 99)).toBe("agent-tui:42:99");
  });

  it("resolves persisted viewport snapshot for visible and collapsed states", () => {
    // 可见态：离底、真实顶部 0 离底、贴底（= baseY、0/0、> baseY）
    expect(
      resolveViewportSnapshotToPersist({
        reportedViewportY: 12,
        baseY: 40,
        hostWidth: 800,
        hostHeight: 400,
        saved: null,
      }),
    ).toEqual({ viewportY: 12, isAtBottom: false });
    expect(
      resolveViewportSnapshotToPersist({
        reportedViewportY: 0,
        baseY: 40,
        hostWidth: 800,
        hostHeight: 400,
        saved: { sequence: 10, viewportY: 40, isAtBottom: true },
      }),
    ).toEqual({ viewportY: 0, isAtBottom: false });
    expect(
      resolveViewportSnapshotToPersist({
        reportedViewportY: 40,
        baseY: 40,
        hostWidth: 800,
        hostHeight: 400,
        saved: null,
      }),
    ).toEqual({ viewportY: 40, isAtBottom: true });
    expect(
      resolveViewportSnapshotToPersist({
        reportedViewportY: 0,
        baseY: 0,
        hostWidth: 800,
        hostHeight: 400,
        saved: null,
      }),
    ).toEqual({ viewportY: 0, isAtBottom: true });
    expect(
      resolveViewportSnapshotToPersist({
        reportedViewportY: 45,
        baseY: 40,
        hostWidth: 800,
        hostHeight: 400,
        saved: null,
      }),
    ).toEqual({ viewportY: 45, isAtBottom: true });

    // 折叠态（w=0 / h=0 / 0×0）且 reportedViewportY=0
    expect(
      resolveViewportSnapshotToPersist({
        reportedViewportY: 0,
        baseY: 0,
        hostWidth: 0,
        hostHeight: 0,
        saved: null,
      }),
    ).toBeNull();
    expect(
      resolveViewportSnapshotToPersist({
        reportedViewportY: 0,
        baseY: 0,
        hostWidth: 0,
        hostHeight: 400,
        saved: { sequence: 10, viewportY: 0, isAtBottom: false },
      }),
    ).toEqual({ viewportY: 0, isAtBottom: false });
    expect(
      resolveViewportSnapshotToPersist({
        reportedViewportY: 0,
        baseY: 0,
        hostWidth: 800,
        hostHeight: 0,
        saved: { sequence: 10, viewportY: 40, isAtBottom: true },
      }),
    ).toEqual({ viewportY: 40, isAtBottom: true });
    expect(
      resolveViewportSnapshotToPersist({
        reportedViewportY: 0,
        baseY: 0,
        hostWidth: 0,
        hostHeight: 0,
        saved: { sequence: 10, viewportY: 18 },
      }),
    ).toEqual({ viewportY: 18, isAtBottom: false });

    // 折叠态但上报非零 viewportY 时仍按实测持久化
    expect(
      resolveViewportSnapshotToPersist({
        reportedViewportY: 12,
        baseY: 40,
        hostWidth: 0,
        hostHeight: 0,
        saved: { sequence: 10, viewportY: 40, isAtBottom: true },
      }),
    ).toEqual({ viewportY: 12, isAtBottom: false });
  });

  it("invalidates stale writers on clearTerminalViewState and allows new writers", () => {
    const writer1 = createTerminalViewStateWriter("t1");
    const otherWriter = createTerminalViewStateWriter("t2");
    writeTerminalViewState(writer1, {
      sequence: 1,
      viewportY: 10,
      isAtBottom: false,
      wasTurnRunning: true,
    });
    writeTerminalViewState(otherWriter, {
      sequence: 1,
      viewportY: 4,
      isAtBottom: false,
      wasTurnRunning: false,
    });

    clearTerminalViewState("t1");
    expect(peekTerminalViewState("t1")).toBeNull();
    expect(peekTerminalViewState("t2")).toEqual({
      sequence: 1,
      viewportY: 4,
      isAtBottom: false,
      wasTurnRunning: false,
    });

    // 旧 writer 后续写入不得复活已删除会话缓存
    writeTerminalViewState(writer1, {
      sequence: 2,
      viewportY: 12,
      isAtBottom: false,
      wasTurnRunning: false,
    });
    expect(peekTerminalViewState("t1")).toBeNull();

    // 同 key 新建 writer 恢复可写
    const writer2 = createTerminalViewStateWriter("t1");
    writeTerminalViewState(writer2, {
      sequence: 3,
      viewportY: 0,
      isAtBottom: false,
      wasTurnRunning: false,
    });
    expect(peekTerminalViewState("t1")).toEqual({
      sequence: 3,
      viewportY: 0,
      isAtBottom: false,
      wasTurnRunning: false,
    });
  });

  it("resolves return scroll by isAtBottom with legacy missing field and temporary scrollToBottom compat", () => {
    const cases: Array<{
      label: string;
      saved: Parameters<typeof resolveReturnScrollDecision>[0];
      restoreSequence: number;
      options?: Parameters<typeof resolveReturnScrollDecision>[2];
      expected: ReturnType<typeof resolveReturnScrollDecision>;
    }> = [
      {
        label: "saved === null",
        saved: null,
        restoreSequence: 10,
        expected: { kind: "bottom" },
      },
      {
        label: "saved === null with scrollToBottom=false",
        saved: null,
        restoreSequence: 10,
        options: { scrollToBottom: false },
        expected: { kind: "bottom" },
      },
      {
        label: "isAtBottom=true + seqSame",
        saved: { sequence: 10, viewportY: 40, isAtBottom: true },
        restoreSequence: 10,
        expected: { kind: "bottom" },
      },
      {
        label: "isAtBottom=true + seqAdvanced",
        saved: { sequence: 10, viewportY: 40, isAtBottom: true },
        restoreSequence: 12,
        expected: { kind: "bottom" },
      },
      {
        label: "isAtBottom=true + scrollToBottom=false ignored",
        saved: { sequence: 10, viewportY: 40, isAtBottom: true },
        restoreSequence: 12,
        options: { scrollToBottom: false },
        expected: { kind: "bottom" },
      },
      {
        label: "isAtBottom=false + seqSame",
        saved: { sequence: 10, viewportY: 12, isAtBottom: false },
        restoreSequence: 10,
        expected: { kind: "viewport", viewportY: 12 },
      },
      {
        label: "isAtBottom=false + seqAdvanced",
        saved: { sequence: 10, viewportY: 12, isAtBottom: false },
        restoreSequence: 12,
        expected: { kind: "viewport", viewportY: 12 },
      },
      {
        label: "isAtBottom=false + viewportY=0",
        saved: { sequence: 10, viewportY: 0, isAtBottom: false },
        restoreSequence: 12,
        expected: { kind: "viewport", viewportY: 0 },
      },
      {
        label: "legacy missing isAtBottom + seqAdvanced",
        saved: { sequence: 10, viewportY: 12 },
        restoreSequence: 12,
        expected: { kind: "viewport", viewportY: 12 },
      },
      {
        label: "temporary scrollToBottom=true compat overrides off-bottom",
        saved: { sequence: 10, viewportY: 12, isAtBottom: false },
        restoreSequence: 10,
        options: { scrollToBottom: true },
        expected: { kind: "bottom" },
      },
      {
        label: "scrollToBottom=false is ignored when isAtBottom=false",
        saved: { sequence: 10, viewportY: 12, isAtBottom: false },
        restoreSequence: 12,
        options: { scrollToBottom: false },
        expected: { kind: "viewport", viewportY: 12 },
      },
    ];

    for (const row of cases) {
      expect(
        resolveReturnScrollDecision(
          row.saved,
          row.restoreSequence,
          row.options,
        ),
        row.label,
      ).toEqual(row.expected);
    }
  });
});
