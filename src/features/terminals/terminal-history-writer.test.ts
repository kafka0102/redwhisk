import { Terminal } from "@xterm/xterm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  normalizeTerminalHistoryNewlines,
  persistMeasuredTerminalViewport,
  persistTerminalViewPosition,
  reconcileTerminalReturnViewport,
  writeTerminalHistory,
  writeTerminalHistoryPreservingView,
} from "./terminal-history-writer";
import {
  clearTerminalViewState,
  clearTerminalViewStatesForTests,
  createTerminalViewStateWriter,
  peekTerminalViewState,
  saveTerminalViewState,
} from "./terminal-view-state";

function bufferLines(term: Terminal): string[] {
  const lines: string[] = [];
  const buf = term.buffer.active;
  for (let y = 0; y < buf.length; y++) {
    const line = buf.getLine(y);
    if (!line) {
      continue;
    }
    lines.push(line.translateToString(true));
  }
  while (lines.length > 0 && lines[lines.length - 1]?.trim() === "") {
    lines.pop();
  }
  return lines;
}

describe("normalizeTerminalHistoryNewlines", () => {
  it("converts bare LF to CRLF", () => {
    expect(normalizeTerminalHistoryNewlines("a\nb\n")).toBe("a\r\nb\r\n");
  });

  it("leaves existing CRLF intact", () => {
    expect(normalizeTerminalHistoryNewlines("a\r\nb\r\n")).toBe("a\r\nb\r\n");
  });

  it("leaves lone CR intact for TUI overwrite semantics", () => {
    expect(normalizeTerminalHistoryNewlines("progress\rnext")).toBe(
      "progress\rnext",
    );
  });

  it("handles mixed CRLF and bare LF", () => {
    expect(normalizeTerminalHistoryNewlines("a\r\nb\nc")).toBe("a\r\nb\r\nc");
  });

  it("leaves bare LF intact when text contains ANSI escape sequences", () => {
    const ansi = "\x1b[49G\x1b[m\n\n\x1b[45Dnext";
    expect(normalizeTerminalHistoryNewlines(ansi)).toBe(ansi);
  });
});

/**
 * 反馈环：复现「restore 回放含终端查询的历史 → onData 应答被写回 PTY」的症状。
 * 未抑制时写入会产出应答；经 writeTerminalHistory 抑制后 write 不得被调用。
 */
describe("writeTerminalHistory", () => {
  let terminal: Terminal | null = null;
  let host: HTMLDivElement | null = null;

  beforeEach(() => {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  });

  afterEach(() => {
    terminal?.dispose();
    terminal = null;
    host?.remove();
    host = null;
  });

  function mountTerminal(): Terminal {
    host = document.createElement("div");
    host.style.width = "800px";
    host.style.height = "400px";
    document.body.appendChild(host);

    terminal = new Terminal({ cols: 80, rows: 24 });
    terminal.open(host);
    return terminal;
  }

  it("documents that replaying capability queries fires onData answers", async () => {
    const term = mountTerminal();
    const answers: string[] = [];
    term.onData((data) => {
      answers.push(data);
    });

    await new Promise<void>((resolve) => {
      term.write("\x1b[6n\x1b[0c\x1b]11;?\x07", () => {
        resolve();
      });
    });

    // 这就是 bug 的触发机制：历史里的查询被 xterm 再应答。
    expect(answers.length).toBeGreaterThan(0);
    expect(answers.join("")).toMatch(/R|\?.*c|rgb:/);
  });

  it("suppresses xterm query responses from being forwarded as PTY input", async () => {
    const term = mountTerminal();
    const ptyWrites: string[] = [];
    let inputSuppressed = false;

    term.onData((data) => {
      if (inputSuppressed) {
        return;
      }
      ptyWrites.push(data);
    });

    // 与 SSH / 远程 shell 常见能力探测一致：DSR、DA1、OSC 颜色、DECRQSS
    const historyWithQueries =
      "prompt$ ls\r\n" +
      "\x1b[6n" +
      "\x1b[0c" +
      "\x1b]10;?\x07" +
      "\x1b]11;?\x07" +
      "\x1b]12;?\x07" +
      "\x1bP$qm\x1b\\";

    await writeTerminalHistory(term, historyWithQueries, (suppressed) => {
      inputSuppressed = suppressed;
    });

    expect(inputSuppressed).toBe(false);
    expect(ptyWrites).toEqual([]);
  });

  it("forwards onData to PTY again after history restore completes", async () => {
    const term = mountTerminal();
    const ptyWrites: string[] = [];
    let inputSuppressed = false;

    term.onData((data) => {
      if (inputSuppressed) {
        return;
      }
      ptyWrites.push(data);
    });

    await writeTerminalHistory(term, "ready\r\n", (suppressed) => {
      inputSuppressed = suppressed;
    });

    // 用户按键（模拟）应恢复转发
    term.input("x");
    expect(ptyWrites).toContain("x");
  });

  it("does not leave input suppressed when write throws before callback", async () => {
    let inputSuppressed = false;
    const brokenTerminal = {
      reset: vi.fn(),
      write: vi.fn(() => {
        throw new Error("write failed");
      }),
      scrollToBottom: vi.fn(),
      scrollToLine: vi.fn(),
      buffer: { active: { baseY: 0 } },
    };

    await expect(
      writeTerminalHistory(brokenTerminal, "data", (suppressed) => {
        inputSuppressed = suppressed;
      }),
    ).rejects.toThrow("write failed");

    expect(inputSuppressed).toBe(false);
  });

  it("scrolls to bottom by default after history write", async () => {
    const term = mountTerminal();
    const scrollToBottom = vi.spyOn(term, "scrollToBottom");
    const scrollToLine = vi.spyOn(term, "scrollToLine");

    await writeTerminalHistory(term, "line-1\r\nline-2\r\n", () => undefined);

    expect(scrollToBottom).toHaveBeenCalledTimes(1);
    expect(scrollToLine).not.toHaveBeenCalled();
  });

  it("replays bare-LF archive text as normal left-aligned rows", async () => {
    // 回归：TUI Issue 归档日志经 strip 后为纯文本 + 裸 LF；
    // xterm convertEol:false 下若不规范化，会呈阶梯错位（截屏「归档后展示排版乱」）。
    const term = mountTerminal();
    const archiveSnippet =
      "⏺工作区干净，4个提交全部落地。\n\n" +
      "<issue-comment>\n" +
      "完成 grok 智能体 TUI 任务执行方式的实现。\n" +
      "- 实现：后端读 config\n";

    await writeTerminalHistory(term, archiveSnippet, () => undefined);

    const lines = bufferLines(term).map((line) => line.trimEnd());
    const nonEmpty = lines.filter((line) => line.trim().length > 0);

    expect(nonEmpty[0]).toMatch(/^⏺工作区干净/);
    expect(nonEmpty[1]).toBe("<issue-comment>");
    expect(nonEmpty[2]).toMatch(/^完成 grok/);
    expect(nonEmpty[3]).toMatch(/^- 实现：/);
    // 阶梯错位时后续行会以大段前导空格起笔
    for (const line of nonEmpty) {
      expect(line.startsWith("  ")).toBe(false);
    }
  });

  it("normalizes bare LF before writing to the terminal", async () => {
    const write = vi.fn((_data: string | Uint8Array, callback?: () => void) => {
      callback?.();
    });
    const fakeTerminal = {
      reset: vi.fn(),
      write,
      scrollToBottom: vi.fn(),
      scrollToLine: vi.fn(),
      buffer: { active: { baseY: 0 } },
    };

    await writeTerminalHistory(fakeTerminal, "a\nb\n", () => undefined);

    expect(write).toHaveBeenCalledWith("a\r\nb\r\n", expect.any(Function));
  });

  it("restores viewport when restoreViewportY is provided", async () => {
    const scrollToBottom = vi.fn();
    const scrollToLine = vi.fn();
    const fakeTerminal = {
      reset: vi.fn(),
      write: vi.fn((_data: string | Uint8Array, callback?: () => void) => {
        callback?.();
      }),
      scrollToBottom,
      scrollToLine,
      buffer: { active: { baseY: 40 } },
    };

    await writeTerminalHistory(fakeTerminal, "history", () => undefined, {
      restoreViewportY: 12,
    });

    expect(scrollToBottom).not.toHaveBeenCalled();
    expect(scrollToLine).toHaveBeenCalledWith(12);
  });

  it("clamps restoreViewportY to baseY", async () => {
    const scrollToLine = vi.fn();
    const fakeTerminal = {
      reset: vi.fn(),
      write: vi.fn((_data: string | Uint8Array, callback?: () => void) => {
        callback?.();
      }),
      scrollToBottom: vi.fn(),
      scrollToLine,
      buffer: { active: { baseY: 5 } },
    };

    await writeTerminalHistory(fakeTerminal, "history", () => undefined, {
      restoreViewportY: 99,
    });

    expect(scrollToLine).toHaveBeenCalledWith(5);
  });

  it("skips reset when preserveBuffer is true", async () => {
    const fakeTerminal = {
      reset: vi.fn(),
      write: vi.fn((_data: string | Uint8Array, callback?: () => void) => {
        callback?.();
      }),
      scrollToBottom: vi.fn(),
      scrollToLine: vi.fn(),
      buffer: { active: { baseY: 0 } },
    };

    await writeTerminalHistory(fakeTerminal, "delta", () => undefined, {
      preserveBuffer: true,
    });

    expect(fakeTerminal.reset).not.toHaveBeenCalled();
    expect(fakeTerminal.write).toHaveBeenCalledWith(
      "delta",
      expect.any(Function),
    );
  });

  it("reset of in-place TUI patch tail leaves only the latest status line", async () => {
    const term = mountTerminal();
    const fullScreen = Array.from(
      { length: 24 },
      (_, i) => `\x1b[${i + 1};1HTUI-ROW-${String(i).padStart(2, "0")}\x1b[K`,
    ).join("");
    const patchTail = "\x1b[20;1H• Waiting for background terminal\x1b[K";

    await writeTerminalHistory(term, fullScreen, () => undefined);
    expect(bufferLines(term).some((line) => line.includes("TUI-ROW-00"))).toBe(
      true,
    );

    await writeTerminalHistory(term, patchTail, () => undefined);
    const lines = bufferLines(term);
    expect(lines.some((line) => line.includes("TUI-ROW-00"))).toBe(false);
    expect(
      lines.some((line) => line.includes("Waiting for background terminal")),
    ).toBe(true);
  });

  it("preserveBuffer keeps the full TUI when catching up in-place patches", async () => {
    const term = mountTerminal();
    const fullScreen = Array.from(
      { length: 24 },
      (_, i) => `\x1b[${i + 1};1HTUI-ROW-${String(i).padStart(2, "0")}\x1b[K`,
    ).join("");
    const patchTail = "\x1b[20;1H• Waiting for background terminal\x1b[K";

    await writeTerminalHistory(term, fullScreen, () => undefined);
    await writeTerminalHistory(term, patchTail, () => undefined, {
      preserveBuffer: true,
    });

    const lines = bufferLines(term);
    expect(lines.some((line) => line.includes("TUI-ROW-00"))).toBe(true);
    expect(
      lines.some((line) => line.includes("Waiting for background terminal")),
    ).toBe(true);
  });

  it("preserves bare LF + CSI relative column moves when replaying Antigravity ANSI history", async () => {
    const term = mountTerminal();
    // 裸 LF 只下移不归零列：行 0 停在 col 46（1-based 47），两行 LF 后 CSI 45 D 回到 col 1。
    const ansiStream =
      "\x1b[1;1H" +
      "  prompt text that ends at column 46----------" +
      "\x1b[47G\x1b[m\n\n\x1b[45D" +
      "Initial layout ok";

    await writeTerminalHistory(term, ansiStream, () => undefined);

    const lines = bufferLines(term);
    expect(lines[0]).toBe("  prompt text that ends at column 46----------");
    expect(lines[2]).toBe(" Initial layout ok");
    expect(lines.join("\n")).not.toContain("promptInitial");
  });

  it("writes Uint8Array delta directly without newline conversion while suppressing query replies", async () => {
    const term = mountTerminal();
    const ptyWrites: string[] = [];
    let inputSuppressed = false;
    term.onData((data) => {
      if (!inputSuppressed) {
        ptyWrites.push(data);
      }
    });

    const rawDelta = new TextEncoder().encode("col0\x1b[5G\n\x1b[6n");
    await writeTerminalHistory(
      term,
      rawDelta,
      (suppressed) => {
        inputSuppressed = suppressed;
      },
      { preserveBuffer: true },
    );

    expect(inputSuppressed).toBe(false);
    expect(ptyWrites).toEqual([]);
    const lines = bufferLines(term);
    expect(lines[0]).toBe("col0");
    // raw Uint8Array 保持裸 LF 仅下移，未写字符保持为空，验证未改写为 \r\n
    expect(term.buffer.active.cursorY).toBe(1);
    expect(term.buffer.active.cursorX).toBe(4);
  });
});

describe("writeTerminalHistoryPreservingView", () => {
  afterEach(() => {
    clearTerminalViewStatesForTests();
  });

  it("restores viewport when sequence is unchanged", async () => {
    saveTerminalViewState("term-a", { sequence: 8, viewportY: 4 });
    const scrollToBottom = vi.fn();
    const scrollToLine = vi.fn();
    const fakeTerminal = {
      reset: vi.fn(),
      write: vi.fn((_data: string | Uint8Array, callback?: () => void) => {
        callback?.();
      }),
      scrollToBottom,
      scrollToLine,
      buffer: { active: { baseY: 20, viewportY: 20 } },
    };

    await writeTerminalHistoryPreservingView(
      fakeTerminal,
      "history",
      () => undefined,
      "term-a",
      8,
    );

    expect(scrollToLine).toHaveBeenCalledWith(4);
    expect(scrollToBottom).not.toHaveBeenCalled();
  });

  it("preserves off-bottom viewport when sequence advanced", async () => {
    saveTerminalViewState("term-a", {
      sequence: 8,
      viewportY: 4,
      isAtBottom: false,
    });
    const scrollToBottom = vi.fn();
    const scrollToLine = vi.fn();
    const fakeTerminal = {
      reset: vi.fn(),
      write: vi.fn((_data: string | Uint8Array, callback?: () => void) => {
        callback?.();
      }),
      scrollToBottom,
      scrollToLine,
      buffer: { active: { baseY: 20, viewportY: 20 } },
    };

    await writeTerminalHistoryPreservingView(
      fakeTerminal,
      "history",
      () => undefined,
      "term-a",
      12,
    );

    expect(scrollToLine).toHaveBeenCalledWith(4);
    expect(scrollToBottom).not.toHaveBeenCalled();
    expect(peekTerminalViewState("term-a")).toEqual({
      sequence: 12,
      viewportY: 4,
      isAtBottom: false,
    });
  });

  it("scrolls to bottom when previously at bottom and sequence advanced", async () => {
    saveTerminalViewState("term-a", {
      sequence: 8,
      viewportY: 20,
      isAtBottom: true,
    });
    const scrollToBottom = vi.fn();
    const scrollToLine = vi.fn();
    const fakeTerminal = {
      reset: vi.fn(),
      write: vi.fn((_data: string | Uint8Array, callback?: () => void) => {
        callback?.();
      }),
      scrollToBottom,
      scrollToLine,
      buffer: { active: { baseY: 35, viewportY: 20 } },
    };

    await writeTerminalHistoryPreservingView(
      fakeTerminal,
      "history",
      () => undefined,
      "term-a",
      12,
    );

    expect(scrollToBottom).toHaveBeenCalledTimes(1);
    expect(scrollToLine).not.toHaveBeenCalled();
    expect(peekTerminalViewState("term-a")).toEqual({
      sequence: 12,
      viewportY: 35,
      isAtBottom: true,
    });
  });

  it("marks isAtBottom true when baseY shrinks to or below restored viewportY", async () => {
    saveTerminalViewState("term-a", {
      sequence: 8,
      viewportY: 30,
      isAtBottom: false,
    });
    const scrollToBottom = vi.fn();
    const scrollToLine = vi.fn();
    const fakeTerminal = {
      reset: vi.fn(),
      write: vi.fn((_data: string | Uint8Array, callback?: () => void) => {
        callback?.();
      }),
      scrollToBottom,
      scrollToLine,
      buffer: { active: { baseY: 20, viewportY: 0 } },
    };

    await writeTerminalHistoryPreservingView(
      fakeTerminal,
      "history",
      () => undefined,
      "term-a",
      10,
    );

    expect(scrollToLine).toHaveBeenCalledWith(20);
    expect(scrollToBottom).not.toHaveBeenCalled();
    expect(peekTerminalViewState("term-a")).toEqual({
      sequence: 10,
      viewportY: 20,
      isAtBottom: true,
    });
  });
});

/**
 * 回归护栏：Session 内嵌终端切走 Activity / 切 Tab 后保持滚动位置。
 * 覆盖「隐藏或卸载时记录 viewportY + 输出序号」→「重新挂载回放历史」这条装配链路，
 * 端点函数即终端表面在 hidden / unmount 时调用的 persistTerminalViewPosition。
 */
describe("session terminal view position round trip", () => {
  afterEach(() => {
    clearTerminalViewStatesForTests();
  });

  function createReplayTarget(baseY: number) {
    return {
      reset: vi.fn(),
      write: vi.fn((_data: string | Uint8Array, callback?: () => void) => {
        callback?.();
      }),
      scrollToBottom: vi.fn(),
      scrollToLine: vi.fn(),
      buffer: { active: { baseY, viewportY: baseY } },
    };
  }

  it("restores the recorded viewport when no output arrived while hidden", async () => {
    persistTerminalViewPosition("session:7:terminal:1", 42, 17);
    const terminal = createReplayTarget(60);

    await writeTerminalHistoryPreservingView(
      terminal,
      "history",
      () => undefined,
      "session:7:terminal:1",
      42,
    );

    expect(terminal.scrollToLine).toHaveBeenCalledWith(17);
    expect(terminal.scrollToBottom).not.toHaveBeenCalled();
    expect(peekTerminalViewState("session:7:terminal:1")).toEqual({
      sequence: 42,
      viewportY: 17,
      isAtBottom: false,
    });
  });

  it("keeps the off-bottom viewport when the sequence advanced while hidden and follows when at bottom", async () => {
    persistTerminalViewPosition("session:7:terminal:1", 42, 17);
    const offBottomTerminal = createReplayTarget(60);

    await writeTerminalHistoryPreservingView(
      offBottomTerminal,
      "history",
      () => undefined,
      "session:7:terminal:1",
      44,
    );

    expect(offBottomTerminal.scrollToLine).toHaveBeenCalledWith(17);
    expect(offBottomTerminal.scrollToBottom).not.toHaveBeenCalled();
    expect(peekTerminalViewState("session:7:terminal:1")).toEqual({
      sequence: 44,
      viewportY: 17,
      isAtBottom: false,
    });

    // 离开前贴底且隐藏期间输出增长至 baseY=80 时跟随到新底部
    saveTerminalViewState("session:7:terminal:1", {
      sequence: 44,
      viewportY: 60,
      isAtBottom: true,
    });
    const atBottomTerminal = createReplayTarget(80);
    await writeTerminalHistoryPreservingView(
      atBottomTerminal,
      "history",
      () => undefined,
      "session:7:terminal:1",
      46,
    );
    expect(atBottomTerminal.scrollToBottom).toHaveBeenCalledTimes(1);
    expect(atBottomTerminal.scrollToLine).not.toHaveBeenCalled();
    expect(peekTerminalViewState("session:7:terminal:1")).toEqual({
      sequence: 46,
      viewportY: 80,
      isAtBottom: true,
    });
  });

  it("keeps the newest reading position across a second hide and replay", async () => {
    persistTerminalViewPosition("session:7:terminal:1", 42, 17);
    await writeTerminalHistoryPreservingView(
      createReplayTarget(60),
      "history",
      () => undefined,
      "session:7:terminal:1",
      42,
    );

    // 用户重新滚到想看的输出后再切走。
    persistTerminalViewPosition("session:7:terminal:1", 42, 9);
    const terminal = createReplayTarget(60);
    await writeTerminalHistoryPreservingView(
      terminal,
      "history",
      () => undefined,
      "session:7:terminal:1",
      42,
    );

    expect(terminal.scrollToLine).toHaveBeenCalledWith(9);
  });

  it("persists wasTurnRunning and respects writer generation across clearTerminalViewState", async () => {
    const writer = createTerminalViewStateWriter("session:8:terminal:1");
    const terminal = createReplayTarget(40);
    terminal.buffer.active.viewportY = 14;

    await writeTerminalHistoryPreservingView(
      terminal,
      "history",
      () => undefined,
      "session:8:terminal:1",
      5,
      { scrollToBottom: true, writer },
    );
    expect(peekTerminalViewState("session:8:terminal:1")).toEqual({
      sequence: 5,
      viewportY: 40,
      isAtBottom: true,
      wasTurnRunning: true,
    });

    // 离开时运行，返回时已结束（scrollToBottom: false）恢复离开前 viewport 并清除 wasTurnRunning
    const returningTerminal = createReplayTarget(40);
    returningTerminal.buffer.active.viewportY = 40;
    await writeTerminalHistoryPreservingView(
      returningTerminal,
      "history",
      () => undefined,
      "session:8:terminal:1",
      7,
      { scrollToBottom: false, writer },
    );
    expect(returningTerminal.scrollToBottom).toHaveBeenCalledTimes(1);
    expect(returningTerminal.scrollToLine).not.toHaveBeenCalled();
    expect(peekTerminalViewState("session:8:terminal:1")).toEqual({
      sequence: 7,
      viewportY: 40,
      isAtBottom: true,
      wasTurnRunning: false,
    });

    // clear 后旧 writer 不得再写入
    clearTerminalViewState("session:8:terminal:1");
    await writeTerminalHistoryPreservingView(
      createReplayTarget(40),
      "history",
      () => undefined,
      "session:8:terminal:1",
      9,
      { scrollToBottom: false, writer },
    );
    expect(peekTerminalViewState("session:8:terminal:1")).toBeNull();
  });

  it("reconcileTerminalReturnViewport aligns bottom, drifted clamped viewport, skips undrifted scrollToLine, and honors writer", () => {
    const viewKey = "reconcile:1";
    const writer = createTerminalViewStateWriter(viewKey);

    // 1. 离底状态（即使曾 running）：返回时保持离开前 viewportY 并写 isAtBottom: false
    saveTerminalViewState(viewKey, {
      sequence: 10,
      viewportY: 5,
      isAtBottom: false,
      wasTurnRunning: true,
    });
    const bottomTerminal = {
      scrollToBottom: vi.fn(() => {
        bottomTerminal.buffer.active.viewportY = 30;
      }),
      scrollToLine: vi.fn(),
      buffer: { active: { baseY: 30, viewportY: 0 } },
    };
    reconcileTerminalReturnViewport({
      terminal: bottomTerminal,
      viewKey,
      restoreSequence: 12,
      scrollToBottom: false,
      writer,
    });
    expect(bottomTerminal.scrollToBottom).not.toHaveBeenCalled();
    expect(bottomTerminal.scrollToLine).toHaveBeenCalledWith(5);
    expect(peekTerminalViewState(viewKey)).toEqual({
      sequence: 12,
      viewportY: 5,
      isAtBottom: false,
      wasTurnRunning: false,
    });

    // 2. 非运行态视口未漂移 -> 不冗余调用 scrollToLine
    saveTerminalViewState(viewKey, {
      sequence: 12,
      viewportY: 7,
      isAtBottom: false,
      wasTurnRunning: false,
    });
    const alignedTerminal = {
      scrollToBottom: vi.fn(),
      scrollToLine: vi.fn(),
      buffer: { active: { baseY: 30, viewportY: 7 } },
    };
    reconcileTerminalReturnViewport({
      terminal: alignedTerminal,
      viewKey,
      restoreSequence: 15,
      scrollToBottom: false,
      writer,
    });
    expect(alignedTerminal.scrollToLine).not.toHaveBeenCalled();
    expect(alignedTerminal.scrollToBottom).not.toHaveBeenCalled();
    expect(peekTerminalViewState(viewKey)).toEqual({
      sequence: 15,
      viewportY: 7,
      isAtBottom: false,
      wasTurnRunning: false,
    });

    // 3. baseY 收缩使 clampedViewportY >= baseY -> 记为 isAtBottom: true
    saveTerminalViewState(viewKey, {
      sequence: 15,
      viewportY: 99,
      isAtBottom: false,
      wasTurnRunning: false,
    });
    const driftedTerminal = {
      scrollToBottom: vi.fn(),
      scrollToLine: vi.fn((line: number) => {
        driftedTerminal.buffer.active.viewportY = line;
      }),
      buffer: { active: { baseY: 18, viewportY: 0 } },
    };
    reconcileTerminalReturnViewport({
      terminal: driftedTerminal,
      viewKey,
      restoreSequence: 16,
      scrollToBottom: false,
      writer,
    });
    expect(driftedTerminal.scrollToLine).toHaveBeenCalledWith(18);
    expect(peekTerminalViewState(viewKey)).toEqual({
      sequence: 16,
      viewportY: 18,
      isAtBottom: true,
      wasTurnRunning: false,
    });

    // 4. 贴底决策走 scrollToBottom 并写 isAtBottom: true（即使 scrollToBottom 后 baseY 增长）
    const followingTerminal = {
      scrollToBottom: vi.fn(() => {
        followingTerminal.buffer.active.baseY = 45;
        followingTerminal.buffer.active.viewportY = 45;
      }),
      scrollToLine: vi.fn(),
      buffer: { active: { baseY: 18, viewportY: 18 } },
    };
    reconcileTerminalReturnViewport({
      terminal: followingTerminal,
      viewKey,
      restoreSequence: 17,
      writer,
    });
    expect(followingTerminal.scrollToBottom).toHaveBeenCalledTimes(1);
    expect(peekTerminalViewState(viewKey)).toEqual({
      sequence: 17,
      viewportY: 45,
      isAtBottom: true,
    });

    // 5. clear 后旧 writer 不复活
    clearTerminalViewState(viewKey);
    reconcileTerminalReturnViewport({
      terminal: driftedTerminal,
      viewKey,
      restoreSequence: 18,
      scrollToBottom: false,
      writer,
    });
    expect(peekTerminalViewState(viewKey)).toBeNull();
  });

  it("persistMeasuredTerminalViewport preserves explicit 0 and isAtBottom on collapse and skips when empty", () => {
    const emptyKey = "measured:empty";
    persistMeasuredTerminalViewport({
      viewKey: emptyKey,
      sequence: 1,
      reportedViewportY: 0,
      baseY: 0,
      hostWidth: 0,
      hostHeight: 0,
    });
    expect(peekTerminalViewState(emptyKey)).toBeNull();

    const viewKey = "measured:0";
    const writer = createTerminalViewStateWriter(viewKey);
    persistMeasuredTerminalViewport({
      viewKey,
      sequence: 2,
      reportedViewportY: 0,
      baseY: 40,
      hostWidth: 800,
      hostHeight: 400,
      wasTurnRunning: false,
      writer,
    });
    expect(peekTerminalViewState(viewKey)).toEqual({
      sequence: 2,
      viewportY: 0,
      isAtBottom: false,
      wasTurnRunning: false,
    });

    // 折叠态不得丢弃真实顶部 0 与 isAtBottom: false（即使 baseY=0）
    persistMeasuredTerminalViewport({
      viewKey,
      sequence: 3,
      reportedViewportY: 0,
      baseY: 0,
      hostWidth: 0,
      hostHeight: 0,
      wasTurnRunning: true,
      writer,
    });
    expect(peekTerminalViewState(viewKey)).toEqual({
      sequence: 3,
      viewportY: 0,
      isAtBottom: false,
      wasTurnRunning: true,
    });

    // 可见态贴底记为 isAtBottom: true
    persistMeasuredTerminalViewport({
      viewKey,
      sequence: 4,
      reportedViewportY: 40,
      baseY: 40,
      hostWidth: 800,
      hostHeight: 400,
      writer,
    });
    expect(peekTerminalViewState(viewKey)).toEqual({
      sequence: 4,
      viewportY: 40,
      isAtBottom: true,
    });
  });
});
