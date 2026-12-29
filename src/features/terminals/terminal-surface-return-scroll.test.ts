import { act, render } from "@testing-library/react";
import { createElement, useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { encodeBytesToBase64 } from "./terminal-live-pipeline";
import { createTerminalSurfaceReturnScrollController } from "./terminal-surface-return-scroll";
import { TerminalSurface } from "./terminal-surface";
import type { TerminalOutputChunk, TerminalTransport } from "./terminal-types";
import {
  clearTerminalViewState,
  clearTerminalViewStatesForTests,
  peekTerminalViewState,
  saveTerminalViewState,
} from "./terminal-view-state";

interface MockTerminalInstance {
  baseY: number;
  viewportY: number;
  rows: number;
  cols: number;
  scrollListeners: Array<(viewportY: number) => void>;
  emitScroll: (viewportY: number) => void;
  reset: ReturnType<typeof vi.fn>;
  write: ReturnType<typeof vi.fn>;
  scrollToBottom: ReturnType<typeof vi.fn>;
  scrollToLine: ReturnType<typeof vi.fn>;
  clearTextureAtlas: ReturnType<typeof vi.fn>;
  refresh: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
  buffer: { active: { baseY: number; viewportY: number } };
}

const mockState = vi.hoisted(() => {
  let focused = true;
  const focusListeners = new Set<() => void>();
  return {
    get windowFocused() {
      return focused;
    },
    set windowFocused(next: boolean) {
      if (focused === next) {
        return;
      }
      focused = next;
      for (const listener of Array.from(focusListeners)) {
        listener();
      }
    },
    subscribeFocus(listener: () => void) {
      focusListeners.add(listener);
      return () => {
        focusListeners.delete(listener);
      };
    },
    getFocusSnapshot() {
      return focused;
    },
    dimensions: { rows: 24, cols: 80 },
    hostWidth: 800,
    hostHeight: 400,
    terminals: [] as MockTerminalInstance[],
    resizeCallbacks: [] as Array<() => void>,
  };
});

vi.mock("../../shared/window/use-window-focus", () => ({
  useWindowFocus: () =>
    useSyncExternalStore(
      mockState.subscribeFocus,
      mockState.getFocusSnapshot,
      mockState.getFocusSnapshot,
    ),
}));

vi.mock("./terminal-webgl-session", () => ({
  createTerminalWebglSession: () => ({
    setActive: vi.fn(),
    recreate: vi.fn(),
    dispose: vi.fn(),
  }),
}));

vi.mock("@xterm/addon-clipboard", () => ({
  ClipboardAddon: class {},
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit = vi.fn();
    proposeDimensions = vi.fn(() => ({ ...mockState.dimensions }));
  },
}));

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    rows = 24;
    cols = 80;
    textarea = null;
    options: Record<string, unknown> = {};
    scrollListeners: Array<(viewportY: number) => void> = [];
    buffer = {
      active: {
        baseY: 40,
        viewportY: 40,
      },
    };
    reset = vi.fn();
    write = vi.fn((_data: unknown, cb?: () => void) => {
      cb?.();
    });
    scrollToBottom = vi.fn(() => {
      this.buffer.active.viewportY = this.buffer.active.baseY;
    });
    scrollToLine = vi.fn((line: number) => {
      this.buffer.active.viewportY = line;
    });
    clearTextureAtlas = vi.fn();
    refresh = vi.fn();
    dispose = vi.fn();
    loadAddon = vi.fn();
    open = vi.fn();
    onData = vi.fn(() => ({ dispose: vi.fn() }));
    onScroll = vi.fn((listener: (viewportY: number) => void) => {
      this.scrollListeners.push(listener);
      return {
        dispose: () => {
          this.scrollListeners = this.scrollListeners.filter(
            (item) => item !== listener,
          );
        },
      };
    });
    attachCustomKeyEventHandler = vi.fn();
    attachCustomWheelEventHandler = vi.fn();
    hasSelection = vi.fn(() => false);
    getSelection = vi.fn(() => "");

    get baseY(): number {
      return this.buffer.active.baseY;
    }

    set baseY(value: number) {
      this.buffer.active.baseY = value;
    }

    get viewportY(): number {
      return this.buffer.active.viewportY;
    }

    set viewportY(value: number) {
      this.buffer.active.viewportY = value;
    }

    constructor() {
      mockState.terminals.push(this as unknown as MockTerminalInstance);
    }

    emitScroll(viewportY: number): void {
      this.buffer.active.viewportY = viewportY;
      for (const listener of [...this.scrollListeners]) {
        listener(viewportY);
      }
    }
  },
}));

function latestTerminal(): MockTerminalInstance {
  const instance = mockState.terminals[mockState.terminals.length - 1];
  if (!instance) {
    throw new Error("Expected a mocked Terminal instance");
  }
  return instance;
}

function encodeText(text: string): string {
  return encodeBytesToBase64(new TextEncoder().encode(text));
}

async function flushAsync(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("createTerminalSurfaceReturnScrollController", () => {
  afterEach(() => {
    clearTerminalViewStatesForTests();
  });

  function createControllerHarness(overrides?: {
    phase?: "idle" | "catchingUp" | "live";
    sequence?: number;
    hasLoaded?: boolean;
    visible?: boolean;
    focused?: boolean;
    scrollToBottomOnReturn?: boolean | undefined;
    hostSize?: { width: number; height: number };
  }) {
    const state = {
      phase: overrides?.phase ?? ("live" as "idle" | "catchingUp" | "live"),
      sequence: overrides?.sequence ?? 10,
      hasLoaded: overrides?.hasLoaded ?? true,
      visible: overrides?.visible ?? true,
      focused: overrides?.focused ?? true,
      scrollToBottomOnReturn: overrides?.scrollToBottomOnReturn,
      hostSize: overrides?.hostSize ?? { width: 800, height: 400 },
    };
    const terminal = {
      scrollToBottom: vi.fn(() => {
        terminal.buffer.active.viewportY = terminal.buffer.active.baseY;
      }),
      scrollToLine: vi.fn((line: number) => {
        terminal.buffer.active.viewportY = line;
      }),
      buffer: { active: { baseY: 40, viewportY: 12 } },
    };
    const becomeHidden = vi.fn(async () => undefined);
    const onSyncHiddenVisibility = vi.fn();
    const onSyncVisibleVisibility = vi.fn();

    const controller = createTerminalSurfaceReturnScrollController({
      viewStateKey: "agent-tui:1:2",
      terminal,
      pipeline: {
        getPhase: () => state.phase,
        getLatestSequence: () => state.sequence,
        hasLoaded: () => state.hasLoaded,
        becomeHidden,
      },
      readHostSize: () => state.hostSize,
      isTerminalVisible: () => state.visible,
      isWindowFocused: () => state.focused,
      readScrollToBottomOnReturn: () => state.scrollToBottomOnReturn,
      onSyncHiddenVisibility,
      onSyncVisibleVisibility,
    });

    return {
      state,
      terminal,
      becomeHidden,
      onSyncHiddenVisibility,
      onSyncVisibleVisibility,
      controller,
    };
  }

  it("records onScroll while unfocused and skips writes on all 4 guards", () => {
    const harness = createControllerHarness({
      scrollToBottomOnReturn: false,
    });

    harness.controller.handleTerminalScroll(15);
    expect(peekTerminalViewState("agent-tui:1:2")).toEqual({
      sequence: 10,
      viewportY: 15,
      isAtBottom: false,
      wasTurnRunning: false,
    });

    // 失焦期间仍记录最新 viewportY 与 isAtBottom
    harness.state.focused = false;
    harness.controller.handleTerminalScroll(40);
    expect(peekTerminalViewState("agent-tui:1:2")).toEqual({
      sequence: 10,
      viewportY: 40,
      isAtBottom: true,
      wasTurnRunning: false,
    });

    harness.state.sequence = 11;
    harness.controller.handleTerminalScroll(12);
    expect(peekTerminalViewState("agent-tui:1:2")).toEqual({
      sequence: 11,
      viewportY: 12,
      isAtBottom: false,
      wasTurnRunning: false,
    });

    // 守卫 1：catchingUp 期间不覆写
    harness.state.focused = true;
    harness.state.phase = "catchingUp";
    harness.controller.handleTerminalScroll(0);
    expect(peekTerminalViewState("agent-tui:1:2")?.viewportY).toBe(12);

    // 守卫 2：隐藏期间不覆写
    harness.state.phase = "live";
    harness.state.visible = false;
    harness.controller.handleTerminalScroll(0);
    expect(peekTerminalViewState("agent-tui:1:2")?.viewportY).toBe(12);

    // 守卫 3：未加载完成不覆写
    harness.state.visible = true;
    harness.state.hasLoaded = false;
    harness.controller.handleTerminalScroll(0);
    expect(peekTerminalViewState("agent-tui:1:2")?.viewportY).toBe(12);

    // 守卫 4：reconcileReturnViewport 期间（isReconciling=true）同步触发 onScroll 不得覆写
    harness.state.hasLoaded = true;
    harness.terminal.buffer.active.viewportY = 0;
    const expectedSnapshot = {
      sequence: 11,
      viewportY: 12,
      isAtBottom: false,
      wasTurnRunning: false,
    };
    let observedDuringReconcile:
      | ReturnType<typeof peekTerminalViewState>
      | undefined;
    harness.terminal.scrollToLine.mockImplementationOnce((line: number) => {
      harness.terminal.buffer.active.viewportY = line;
      harness.controller.handleTerminalScroll(0);
      observedDuringReconcile = peekTerminalViewState("agent-tui:1:2");
      expect(observedDuringReconcile).toEqual(expectedSnapshot);
    });
    harness.controller.reconcileReturnViewport();
    expect(observedDuringReconcile).toEqual(expectedSnapshot);
    expect(peekTerminalViewState("agent-tui:1:2")).toEqual(expectedSnapshot);
  });

  it("keeps live on blur and persists latest scroll snapshot when hiding while unfocused", () => {
    const harness = createControllerHarness({
      scrollToBottomOnReturn: true,
    });
    harness.terminal.buffer.active.viewportY = 6;

    // 失焦：记录离开前状态（isAtBottom: false, wasTurnRunning: true），不断开 live
    harness.state.focused = false;
    harness.controller.handleWindowFocusChange(true, false, true);
    expect(harness.becomeHidden).not.toHaveBeenCalled();
    expect(harness.onSyncHiddenVisibility).not.toHaveBeenCalled();
    expect(peekTerminalViewState("agent-tui:1:2")).toEqual({
      sequence: 10,
      viewportY: 6,
      isAtBottom: false,
      wasTurnRunning: true,
    });

    // 失焦期间滚动到 12 并产生新输出，随后切走 isActive 应写入最新视口 12（不再被旧锁存阻断）
    harness.state.sequence = 14;
    harness.terminal.buffer.active.viewportY = 12;
    harness.state.scrollToBottomOnReturn = false;
    harness.controller.handleActiveChange(true, false, false);
    expect(harness.becomeHidden).toHaveBeenCalledTimes(1);
    expect(peekTerminalViewState("agent-tui:1:2")).toEqual({
      sequence: 14,
      viewportY: 12,
      isAtBottom: false,
      wasTurnRunning: false,
    });
  });

  it("prevents stale writer resurrection after clearTerminalViewState on dispose", () => {
    const harness = createControllerHarness({
      scrollToBottomOnReturn: false,
    });
    saveTerminalViewState("agent-tui:1:2", {
      sequence: 10,
      viewportY: 9,
      wasTurnRunning: false,
    });

    clearTerminalViewState("agent-tui:1:2");
    harness.controller.handleDispose(true);
    expect(peekTerminalViewState("agent-tui:1:2")).toBeNull();
  });

  it("skips persisting in canPersistActiveSurface when not loaded or catchingUp", () => {
    const harness = createControllerHarness({
      scrollToBottomOnReturn: false,
      hasLoaded: false,
    });
    harness.terminal.buffer.active.viewportY = 6;
    harness.controller.handleActiveChange(true, false, false);
    expect(peekTerminalViewState("agent-tui:1:2")).toBeNull();

    harness.state.hasLoaded = true;
    harness.state.phase = "catchingUp";
    harness.controller.handleVisibilityHidden();
    expect(peekTerminalViewState("agent-tui:1:2")).toBeNull();

    harness.state.phase = "live";
    harness.controller.handleVisibilityHidden();
    expect(peekTerminalViewState("agent-tui:1:2")).toEqual({
      sequence: 10,
      viewportY: 6,
      isAtBottom: false,
      wasTurnRunning: false,
    });
  });
});

describe("<TerminalSurface /> return scroll and resize dedupe", () => {
  const originalOffsetWidth = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "offsetWidth",
  );
  const originalOffsetHeight = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "offsetHeight",
  );

  beforeEach(() => {
    mockState.windowFocused = true;
    mockState.dimensions = { rows: 24, cols: 80 };
    mockState.hostWidth = 800;
    mockState.hostHeight = 400;
    mockState.terminals = [];
    mockState.resizeCallbacks = [];

    Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
      configurable: true,
      get: () => mockState.hostWidth,
    });
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get: () => mockState.hostHeight,
    });

    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    );
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          mockState.resizeCallbacks.push(callback);
        }
        observe = vi.fn();
        disconnect = vi.fn();
      },
    );
    vi.stubGlobal(
      "requestAnimationFrame",
      (callback: FrameRequestCallback): number => {
        callback(0);
        return 1;
      },
    );
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
  });

  afterEach(() => {
    clearTerminalViewStatesForTests();
    vi.unstubAllGlobals();
    if (originalOffsetWidth) {
      Object.defineProperty(
        HTMLElement.prototype,
        "offsetWidth",
        originalOffsetWidth,
      );
    } else {
      delete (HTMLElement.prototype as { offsetWidth?: number }).offsetWidth;
    }
    if (originalOffsetHeight) {
      Object.defineProperty(
        HTMLElement.prototype,
        "offsetHeight",
        originalOffsetHeight,
      );
    } else {
      delete (HTMLElement.prototype as { offsetHeight?: number }).offsetHeight;
    }
  });

  function createHarnessTransport(initialSequence = 10) {
    let sequence = initialSequence;
    let isActive = true;
    let outputHandler: ((event: TerminalOutputChunk) => void) | null = null;
    const transport: TerminalTransport = {
      readSnapshot: vi.fn(async () => ({
        snapshot: "prompt$ \r\n",
        isActive,
      })),
      resize: vi.fn(async () => undefined),
      restore: vi.fn(async () => ({
        sequence,
        chunks: [],
        isComplete: true,
        isActive,
      })),
      setLiveSubscription: vi.fn(async () => undefined),
      subscribeOutput: vi.fn(async (handler) => {
        outputHandler = handler;
        return () => {
          outputHandler = null;
        };
      }),
      write: vi.fn(async () => undefined),
    };

    return {
      transport,
      setSequence: (next: number) => {
        sequence = next;
      },
      setIsActive: (next: boolean) => {
        isActive = next;
      },
      emitOutput: (nextSequence: number, text: string) => {
        sequence = nextSequence;
        outputHandler?.({
          sequence: nextSequence,
          data: encodeText(text),
        });
      },
    };
  }

  it("persists via viewStateKey across transportKey remounts and records onScroll", async () => {
    const { transport } = createHarnessTransport(10);
    const { rerender } = render(
      createElement(TerminalSurface, {
        ariaLabel: "TUI",
        transport,
        transportKey: "agent-tui:1:2:0",
        viewStateKey: "agent-tui:1:2",
        isActive: true,
        scrollToBottomOnReturn: false,
      }),
    );
    await flushAsync();

    const firstTerminal = latestTerminal();
    act(() => {
      firstTerminal.emitScroll(7);
    });
    expect(peekTerminalViewState("agent-tui:1:2")).toEqual({
      sequence: 10,
      viewportY: 7,
      isAtBottom: false,
      wasTurnRunning: false,
    });
    expect(peekTerminalViewState("agent-tui:1:2:0")).toBeNull();

    // transportKey 变化重挂载（如 resume epoch 递增），仍命中同一 viewStateKey 恢复位置 7
    rerender(
      createElement(TerminalSurface, {
        ariaLabel: "TUI",
        transport,
        transportKey: "agent-tui:1:2:1",
        viewStateKey: "agent-tui:1:2",
        isActive: true,
        scrollToBottomOnReturn: false,
      }),
    );
    await flushAsync();

    const secondTerminal = latestTerminal();
    expect(secondTerminal).not.toBe(firstTerminal);
    expect(secondTerminal.scrollToLine).toHaveBeenCalledWith(7);
  });

  it("uses previous scrollToBottomOnReturn snapshot on isActive true -> false and calls becomeHidden", async () => {
    const { transport } = createHarnessTransport(10);
    const { rerender } = render(
      createElement(TerminalSurface, {
        ariaLabel: "TUI",
        transport,
        transportKey: "agent-tui:1:3:0",
        viewStateKey: "agent-tui:1:3",
        isActive: true,
        scrollToBottomOnReturn: true,
      }),
    );
    await flushAsync();

    const term = latestTerminal();
    act(() => {
      term.emitScroll(5);
    });

    // 同帧 isActive true -> false 且 scrollToBottomOnReturn 变为 false，必须使用离开前快照 true
    rerender(
      createElement(TerminalSurface, {
        ariaLabel: "TUI",
        transport,
        transportKey: "agent-tui:1:3:0",
        viewStateKey: "agent-tui:1:3",
        isActive: false,
        scrollToBottomOnReturn: false,
      }),
    );
    await flushAsync();

    expect(peekTerminalViewState("agent-tui:1:3")).toEqual({
      sequence: 10,
      viewportY: 5,
      isAtBottom: false,
      wasTurnRunning: true,
    });
    expect(transport.setLiveSubscription).toHaveBeenLastCalledWith(false);

    // 切回后 scrollToBottomOnReturn=false 时保持离开前位置，即使离开时曾在运行
    rerender(
      createElement(TerminalSurface, {
        ariaLabel: "TUI",
        transport,
        transportKey: "agent-tui:1:3:0",
        viewStateKey: "agent-tui:1:3",
        isActive: true,
        scrollToBottomOnReturn: false,
      }),
    );
    await flushAsync();

    expect(term.viewportY).toBe(5);
    expect(peekTerminalViewState("agent-tui:1:3")?.wasTurnRunning).toBe(false);
  });

  it("keeps live subscription on window blur, tracks unfocused scroll, and preserves off-bottom across sequence advance", async () => {
    const harness = createHarnessTransport(10);
    const renderProps = (scrollToBottomOnReturn: boolean | undefined) =>
      createElement(TerminalSurface, {
        ariaLabel: "TUI",
        transport: harness.transport,
        transportKey: "agent-tui:1:4:0",
        viewStateKey: "agent-tui:1:4",
        isActive: true,
        scrollToBottomOnReturn,
      });

    // 1. 失焦时运行中 -> 失焦期记录最新滚动，聚焦时已结束保持最新离底位置
    const { rerender } = render(renderProps(true));
    await flushAsync();
    const term = latestTerminal();
    act(() => {
      term.emitScroll(6);
    });
    const unsubBeforeBlur = vi
      .mocked(harness.transport.setLiveSubscription)
      .mock.calls.filter((call) => call[0] === false).length;

    act(() => {
      mockState.windowFocused = false;
    });
    rerender(renderProps(true));
    await flushAsync();
    expect(
      vi
        .mocked(harness.transport.setLiveSubscription)
        .mock.calls.filter((call) => call[0] === false).length,
    ).toBe(unsubBeforeBlur);

    // 失焦期间收到 live 输出并滚动到 12（macOS 多屏未聚焦滚动），应记录最新位置与 isAtBottom: false
    act(() => {
      harness.emitOutput(11, "while-blurred");
      term.emitScroll(12);
    });
    expect(peekTerminalViewState("agent-tui:1:4")).toEqual({
      sequence: 11,
      viewportY: 12,
      isAtBottom: false,
      wasTurnRunning: true,
    });

    // 失焦期间回合结束，随后聚焦 -> 保持未聚焦滚动到的 12
    rerender(renderProps(false));
    act(() => {
      mockState.windowFocused = true;
    });
    await flushAsync();
    expect(term.viewportY).toBe(12);

    // 2. 未聚焦时从离底 12 滚回底部 40 -> 聚焦保持贴底，并跟随新输出至 50
    act(() => {
      mockState.windowFocused = false;
    });
    rerender(renderProps(false));
    await flushAsync();
    act(() => {
      term.emitScroll(40);
    });
    expect(peekTerminalViewState("agent-tui:1:4")).toEqual({
      sequence: 11,
      viewportY: 40,
      isAtBottom: true,
      wasTurnRunning: false,
    });
    term.baseY = 50;
    act(() => {
      mockState.windowFocused = true;
    });
    rerender(renderProps(false));
    await flushAsync();
    expect(term.viewportY).toBe(50);

    // 3. 暂留 compat：scrollToBottomOnReturn=true 时聚焦滚到底
    act(() => {
      term.emitScroll(10);
      mockState.windowFocused = false;
    });
    rerender(renderProps(true));
    await flushAsync();
    act(() => {
      mockState.windowFocused = true;
    });
    rerender(renderProps(true));
    await flushAsync();
    expect(term.viewportY).toBe(50);

    // 4. 项目终端/无 Hook（undefined）：离底期间 seq 11->12 保持 12；贴底期间 baseY 50->60 跟随到 60
    rerender(renderProps(undefined));
    await flushAsync();
    act(() => {
      term.emitScroll(12);
    });
    act(() => {
      mockState.windowFocused = false;
    });
    rerender(renderProps(undefined));
    await flushAsync();
    act(() => {
      harness.emitOutput(12, "project-output");
    });
    act(() => {
      mockState.windowFocused = true;
    });
    rerender(renderProps(undefined));
    await flushAsync();
    expect(term.viewportY).toBe(12);

    // 贴底期间新输出增长至 baseY=60 -> 重聚焦跟随至 60
    act(() => {
      term.emitScroll(50);
    });
    act(() => {
      mockState.windowFocused = false;
    });
    rerender(renderProps(undefined));
    await flushAsync();
    act(() => {
      term.baseY = 60;
      harness.emitOutput(13, "project-output-2");
    });
    act(() => {
      mockState.windowFocused = true;
    });
    rerender(renderProps(undefined));
    await flushAsync();
    expect(term.viewportY).toBe(60);
  });

  it("deduplicates resize calls across hidden -> visible when rows and cols are unchanged", async () => {
    const { transport } = createHarnessTransport(10);
    render(
      createElement(TerminalSurface, {
        ariaLabel: "TUI",
        transport,
        transportKey: "project:1:5",
        isActive: true,
      }),
    );
    await flushAsync();
    expect(transport.resize).toHaveBeenCalledTimes(1);
    expect(transport.resize).toHaveBeenCalledWith(24, 80);

    // 隐藏再可见且尺寸未变 -> 不重复发送 resize
    mockState.hostWidth = 0;
    mockState.hostHeight = 0;
    act(() => {
      for (const cb of mockState.resizeCallbacks) {
        cb();
      }
    });
    await flushAsync();

    mockState.hostWidth = 800;
    mockState.hostHeight = 400;
    act(() => {
      for (const cb of mockState.resizeCallbacks) {
        cb();
      }
    });
    await flushAsync();
    expect(transport.resize).toHaveBeenCalledTimes(1);

    // 尺寸变化 -> 发送新尺寸
    mockState.dimensions = { rows: 32, cols: 110 };
    act(() => {
      for (const cb of mockState.resizeCallbacks) {
        cb();
      }
    });
    await flushAsync();
    expect(transport.resize).toHaveBeenCalledTimes(2);
    expect(transport.resize).toHaveBeenLastCalledWith(32, 110);
  });

  it("defaults isActive to true and falls back viewStateKey to String(transportKey)", async () => {
    const harness = createHarnessTransport(10);
    const { unmount } = render(
      createElement(TerminalSurface, {
        ariaLabel: "TUI",
        transport: harness.transport,
        transportKey: "project:1:15",
      }),
    );
    await flushAsync();

    // 省略 isActive 时默认 true：挂载即订阅、restore 并进入 live
    expect(harness.transport.setLiveSubscription).toHaveBeenCalledWith(true);
    expect(harness.transport.restore).toHaveBeenCalledTimes(1);
    expect(harness.transport.readSnapshot).toHaveBeenCalled();

    const firstTerminal = latestTerminal();
    act(() => {
      harness.emitOutput(11, "live-line");
    });
    expect(firstTerminal.write).toHaveBeenCalledTimes(2);
    const livePayload: unknown = firstTerminal.write.mock.calls[1]?.[0];
    expect(livePayload).toBeInstanceOf(Uint8Array);
    if (!(livePayload instanceof Uint8Array)) {
      throw new Error("Expected Uint8Array live payload");
    }
    expect(new TextDecoder().decode(livePayload)).toBe("live-line");

    // 滚动后写入缓存，且缓存键回退到 String(transportKey)
    act(() => {
      firstTerminal.emitScroll(13);
    });
    expect(peekTerminalViewState("project:1:15")).toEqual({
      sequence: 11,
      viewportY: 13,
      isAtBottom: false,
    });

    // 布局隐藏（视口漂移）后恢复可见，按 String(transportKey) 恢复视口
    mockState.hostWidth = 0;
    mockState.hostHeight = 0;
    act(() => {
      for (const cb of mockState.resizeCallbacks) {
        cb();
      }
    });
    await flushAsync();
    expect(harness.transport.setLiveSubscription).toHaveBeenLastCalledWith(
      false,
    );
    firstTerminal.viewportY = 0;

    mockState.hostWidth = 800;
    mockState.hostHeight = 400;
    act(() => {
      for (const cb of mockState.resizeCallbacks) {
        cb();
      }
    });
    await flushAsync();
    expect(firstTerminal.scrollToLine).toHaveBeenCalledWith(13);
    expect(firstTerminal.viewportY).toBe(13);

    // 卸载再挂载（仍省略 isActive 与 viewStateKey）时恢复该视口
    unmount();
    render(
      createElement(TerminalSurface, {
        ariaLabel: "TUI",
        transport: harness.transport,
        transportKey: "project:1:15",
      }),
    );
    await flushAsync();

    const secondTerminal = latestTerminal();
    expect(secondTerminal).not.toBe(firstTerminal);
    expect(secondTerminal.scrollToLine).toHaveBeenCalledWith(13);
    expect(secondTerminal.viewportY).toBe(13);
  });

  it("stays idle on mount when isActive is false, ignores catchingUp onScroll, and blocks cleared unmount resurrection", async () => {
    let resolveRestore!: (value: {
      sequence: number;
      chunks: number[][];
      isComplete: boolean;
      isActive: boolean;
    }) => void;
    const restoreGate = new Promise<{
      sequence: number;
      chunks: number[][];
      isComplete: boolean;
      isActive: boolean;
    }>((resolve) => {
      resolveRestore = resolve;
    });
    const { transport } = createHarnessTransport(10);
    transport.restore = vi.fn(() => restoreGate);

    saveTerminalViewState("agent-tui:1:9", {
      sequence: 10,
      viewportY: 14,
      wasTurnRunning: false,
    });

    const { rerender, unmount } = render(
      createElement(TerminalSurface, {
        ariaLabel: "TUI",
        transport,
        transportKey: "agent-tui:1:9:0",
        viewStateKey: "agent-tui:1:9",
        isActive: false,
        scrollToBottomOnReturn: false,
      }),
    );
    await flushAsync();

    // isActive=false 挂载时不得触发 restore / readSnapshot
    expect(transport.restore).not.toHaveBeenCalled();
    expect(transport.readSnapshot).not.toHaveBeenCalled();

    // 激活进入 catchingUp，此时 onScroll 不得覆盖缓存 14
    rerender(
      createElement(TerminalSurface, {
        ariaLabel: "TUI",
        transport,
        transportKey: "agent-tui:1:9:0",
        viewStateKey: "agent-tui:1:9",
        isActive: true,
        scrollToBottomOnReturn: false,
      }),
    );
    await flushAsync();
    const term = latestTerminal();
    act(() => {
      term.emitScroll(0);
    });
    expect(peekTerminalViewState("agent-tui:1:9")?.viewportY).toBe(14);

    resolveRestore({
      sequence: 10,
      chunks: [],
      isComplete: true,
      isActive: true,
    });
    await flushAsync();
    expect(term.scrollToLine).toHaveBeenCalledWith(14);

    // 删除会话清理缓存后卸载，不得复活
    clearTerminalViewState("agent-tui:1:9");
    unmount();
    expect(peekTerminalViewState("agent-tui:1:9")).toBeNull();
  });
});
