import { afterEach, describe, expect, it, vi } from "vitest";

import {
  TERMINAL_WEBGL_ATLAS_HEAL_EVERY_BYTES,
  createTerminalSurfaceLiveHandlers,
  healTerminalViewport,
} from "./terminal-surface-live-handlers";
import {
  clearTerminalViewState,
  clearTerminalViewStatesForTests,
  createTerminalViewStateWriter,
  peekTerminalViewState,
  saveTerminalViewState,
} from "./terminal-view-state";

function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

describe("healTerminalViewport", () => {
  it("clears webgl texture atlas then refreshes the viewport", () => {
    const terminal = {
      clearTextureAtlas: vi.fn(),
      refresh: vi.fn(),
      rows: 24,
    };

    healTerminalViewport(terminal as never);

    expect(terminal.clearTextureAtlas).toHaveBeenCalledTimes(1);
    expect(terminal.refresh).toHaveBeenCalledWith(0, 23);
  });
});

describe("createTerminalSurfaceLiveHandlers", () => {
  it("does not show inplace scroll hint after CUP-heavy live writes", async () => {
    const showStatusMessage = vi.fn();
    const clearStatusMessage = vi.fn();
    let writeCallback: (() => void) | undefined;
    const terminal = {
      write: vi.fn((_bytes: Uint8Array, cb?: () => void) => {
        writeCallback = cb;
      }),
      clearTextureAtlas: vi.fn(),
      refresh: vi.fn(),
      rows: 24,
      buffer: { active: { baseY: 0, viewportY: 0 } },
      reset: vi.fn(),
      scrollToBottom: vi.fn(),
      scrollToLine: vi.fn(),
    };

    const handlers = createTerminalSurfaceLiveHandlers({
      clearStatusMessage,
      setInputSuppressed: vi.fn(),
      showStatusMessage,
      t: ((key: string) => key) as never,
      terminal: terminal as never,
      transportKey: "session-1",
    });

    handlers.writeBytes(encode("\x1b[H\x1b[1;1H\x1b[H\x1b[H"));
    writeCallback?.();

    expect(showStatusMessage).not.toHaveBeenCalled();
    expect(
      showStatusMessage.mock.calls.some((call) => call[0] === "inplace"),
    ).toBe(false);
  });

  it("writes live bytes without depending on removed inplace hint deps", () => {
    const terminal = {
      write: vi.fn(),
      clearTextureAtlas: vi.fn(),
      refresh: vi.fn(),
      rows: 24,
      buffer: { active: { baseY: 5, viewportY: 5 } },
      reset: vi.fn(),
      scrollToBottom: vi.fn(),
      scrollToLine: vi.fn(),
    };
    const handlers = createTerminalSurfaceLiveHandlers({
      clearStatusMessage: vi.fn(),
      setInputSuppressed: vi.fn(),
      showStatusMessage: vi.fn(),
      t: ((key: string) => key) as never,
      terminal: terminal as never,
      transportKey: 1,
    });

    const bytes = encode("hello\r\n");
    handlers.writeBytes(bytes);
    expect(terminal.write).toHaveBeenCalledWith(bytes);
  });

  it("heals webgl atlas after enough live bytes accumulate", () => {
    const terminal = {
      write: vi.fn(),
      clearTextureAtlas: vi.fn(),
      refresh: vi.fn(),
      rows: 32,
      buffer: { active: { baseY: 0, viewportY: 0 } },
      reset: vi.fn(),
      scrollToBottom: vi.fn(),
      scrollToLine: vi.fn(),
    };
    const handlers = createTerminalSurfaceLiveHandlers({
      clearStatusMessage: vi.fn(),
      setInputSuppressed: vi.fn(),
      showStatusMessage: vi.fn(),
      t: ((key: string) => key) as never,
      terminal: terminal as never,
      transportKey: "heal",
    });

    const chunk = new Uint8Array(TERMINAL_WEBGL_ATLAS_HEAL_EVERY_BYTES);
    handlers.writeBytes(chunk);

    expect(terminal.clearTextureAtlas).toHaveBeenCalledTimes(1);
    expect(terminal.refresh).toHaveBeenCalledWith(0, 31);
  });
});

it("heals terminal viewport after history write and live ready", async () => {
  const terminal = {
    write: vi.fn((_data: string, callback?: () => void) => {
      callback?.();
    }),
    reset: vi.fn(),
    scrollToBottom: vi.fn(),
    scrollToLine: vi.fn(),
    clearTextureAtlas: vi.fn(),
    refresh: vi.fn(),
    rows: 24,
    buffer: { active: { baseY: 0, viewportY: 0 } },
  };
  const handlers = createTerminalSurfaceLiveHandlers({
    clearStatusMessage: vi.fn(),
    setInputSuppressed: vi.fn(),
    showStatusMessage: vi.fn(),
    t: ((key: string) => key) as never,
    terminal: terminal as never,
    transportKey: "project:1:2",
  });

  await handlers.writeHistory("prompt$ ", { restoreSequence: 3 });
  expect(terminal.clearTextureAtlas).toHaveBeenCalledTimes(1);
  expect(terminal.refresh).toHaveBeenCalledWith(0, 23);

  handlers.onLiveReady();
  expect(terminal.clearTextureAtlas).toHaveBeenCalledTimes(2);
  expect(terminal.refresh).toHaveBeenCalledTimes(2);
});

describe("createTerminalSurfaceLiveHandlers viewStateKey and reconcileReturnViewport", () => {
  afterEach(() => {
    clearTerminalViewStatesForTests();
  });

  it("writes to viewStateKey with writer and reconciles drifted vs undrifted viewports", async () => {
    const viewKey = "agent-tui:1:99";
    const writer = createTerminalViewStateWriter(viewKey);
    const terminal = {
      write: vi.fn((_data: string, callback?: () => void) => {
        callback?.();
      }),
      reset: vi.fn(),
      scrollToBottom: vi.fn(() => {
        terminal.buffer.active.viewportY = terminal.buffer.active.baseY;
      }),
      scrollToLine: vi.fn((line: number) => {
        terminal.buffer.active.viewportY = line;
      }),
      clearTextureAtlas: vi.fn(),
      refresh: vi.fn(),
      rows: 24,
      buffer: { active: { baseY: 30, viewportY: 30 } },
    };

    const handlers = createTerminalSurfaceLiveHandlers({
      clearStatusMessage: vi.fn(),
      setInputSuppressed: vi.fn(),
      showStatusMessage: vi.fn(),
      t: ((key: string) => key) as never,
      terminal: terminal as never,
      transportKey: "agent-tui:1:99:2",
      viewStateKey: viewKey,
      writer,
    });

    await handlers.writeHistory("line\r\n", {
      restoreSequence: 5,
      scrollToBottom: false,
    });
    expect(peekTerminalViewState(viewKey)).toEqual({
      sequence: 5,
      viewportY: 30,
      isAtBottom: true,
      wasTurnRunning: false,
    });

    // 漂移后对齐
    saveTerminalViewState(viewKey, {
      sequence: 5,
      viewportY: 4,
      wasTurnRunning: false,
    });
    terminal.buffer.active.viewportY = 0;
    handlers.reconcileReturnViewport?.({
      restoreSequence: 5,
      scrollToBottom: false,
    });
    expect(terminal.scrollToLine).toHaveBeenCalledWith(4);

    // 未漂移不冗余调用
    handlers.reconcileReturnViewport?.({
      restoreSequence: 6,
      scrollToBottom: false,
    });
    expect(terminal.scrollToLine).toHaveBeenCalledTimes(1);

    // clear 后旧 writer 不再复活
    clearTerminalViewState(viewKey);
    handlers.reconcileReturnViewport?.({
      restoreSequence: 7,
      scrollToBottom: false,
    });
    expect(peekTerminalViewState(viewKey)).toBeNull();
  });

  it("writeDelta writes raw Uint8Array without reset, suppresses input, heals viewport, and persists view state", async () => {
    const viewKey = "agent-tui:1:delta";
    const writer = createTerminalViewStateWriter(viewKey);
    const setInputSuppressed = vi.fn();
    const terminal = {
      write: vi.fn((_data: string | Uint8Array, callback?: () => void) => {
        callback?.();
      }),
      reset: vi.fn(),
      scrollToBottom: vi.fn(),
      scrollToLine: vi.fn(),
      clearTextureAtlas: vi.fn(),
      refresh: vi.fn(),
      rows: 24,
      buffer: { active: { baseY: 12, viewportY: 12 } },
    };

    const handlers = createTerminalSurfaceLiveHandlers({
      clearStatusMessage: vi.fn(),
      setInputSuppressed,
      showStatusMessage: vi.fn(),
      t: ((key: string) => key) as never,
      terminal: terminal as never,
      transportKey: "agent-tui:1:delta:1",
      viewStateKey: viewKey,
      writer,
    });

    const rawDelta = new TextEncoder().encode("step\x1b[10G\n\x1b[5Ddone");
    await handlers.writeDelta?.(rawDelta, {
      restoreSequence: 18,
      preserveBuffer: true,
      scrollToBottom: true,
    });

    expect(terminal.reset).not.toHaveBeenCalled();
    expect(terminal.write).toHaveBeenCalledWith(rawDelta, expect.any(Function));
    expect(setInputSuppressed).toHaveBeenNthCalledWith(1, true);
    expect(setInputSuppressed).toHaveBeenNthCalledWith(2, false);
    expect(terminal.clearTextureAtlas).toHaveBeenCalledTimes(1);
    expect(terminal.refresh).toHaveBeenCalledWith(0, 23);
    expect(peekTerminalViewState(viewKey)).toEqual({
      sequence: 18,
      viewportY: 12,
      isAtBottom: true,
      wasTurnRunning: true,
    });
  });

  it("calls onInactive cleanly when onReturnScrollApplied is omitted", () => {
    const clearStatusMessage = vi.fn();
    const handlers = createTerminalSurfaceLiveHandlers({
      clearStatusMessage,
      setInputSuppressed: vi.fn(),
      showStatusMessage: vi.fn(),
      t: ((key: string) => key) as never,
      terminal: {
        write: vi.fn(),
        reset: vi.fn(),
        scrollToBottom: vi.fn(),
        scrollToLine: vi.fn(),
        clearTextureAtlas: vi.fn(),
        refresh: vi.fn(),
        rows: 24,
        buffer: { active: { baseY: 0, viewportY: 0 } },
      } as never,
      transportKey: "session-inactive-default",
    });

    expect(() => handlers.onInactive()).not.toThrow();
    expect(clearStatusMessage).toHaveBeenCalledWith("inactive");
  });
});
