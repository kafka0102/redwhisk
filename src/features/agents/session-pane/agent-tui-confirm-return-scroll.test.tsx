import { act, render } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearTerminalViewStatesForTests,
  saveTerminalViewState,
  agentTuiTerminalViewKey,
} from "../../../shared/terminal/terminal-view-state";
import * as confirmReturnScrollIntent from "../single-window/confirm-return-scroll-intent";
import {
  peekConfirmReturnScrollToken,
  requestConfirmReturnScroll,
  resetConfirmReturnScrollIntentsForTests,
  sessionConfirmReturnScrollKey,
} from "../single-window/confirm-return-scroll-intent";
import { AgentTuiSessionView } from "./agent-tui-session-view";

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
    onClearTextureAtlas: null as ((callIndex: number) => void) | null,
  };
});

const commandMocks = vi.hoisted(() => ({
  readAgentSessionTerminal: vi.fn(),
  resizeAgentSessionTerminal: vi.fn(),
  restoreAgentSessionTerminal: vi.fn(),
  resumeAgentSession: vi.fn(),
  subscribeAgentSessionTerminalOutput: vi.fn(),
  unsubscribeAgentSessionTerminalOutput: vi.fn(),
  writeAgentSessionTerminal: vi.fn(),
}));

vi.mock("../../../shared/window/use-window-focus", () => ({
  useWindowFocus: () =>
    useSyncExternalStore(
      mockState.subscribeFocus,
      mockState.getFocusSnapshot,
      mockState.getFocusSnapshot,
    ),
}));

vi.mock("../../terminals/terminal-webgl-session", () => ({
  createTerminalWebglSession: () => ({
    setActive: vi.fn(),
    recreate: vi.fn(),
    dispose: vi.fn(),
  }),
}));

vi.mock("../agent-session-commands", () => ({
  readAgentSessionTerminal: commandMocks.readAgentSessionTerminal,
  resizeAgentSessionTerminal: commandMocks.resizeAgentSessionTerminal,
  restoreAgentSessionTerminal: commandMocks.restoreAgentSessionTerminal,
  resumeAgentSession: commandMocks.resumeAgentSession,
  subscribeAgentSessionTerminalOutput:
    commandMocks.subscribeAgentSessionTerminalOutput,
  unsubscribeAgentSessionTerminalOutput:
    commandMocks.unsubscribeAgentSessionTerminalOutput,
  writeAgentSessionTerminal: commandMocks.writeAgentSessionTerminal,
}));

vi.mock("../agent-terminal-events", () => ({
  subscribeAgentSessionTerminalOutput: () => Promise.resolve(vi.fn()),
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
    clearTextureAtlas = vi.fn(() => {
      mockState.onClearTextureAtlas?.(this.clearTextureAtlas.mock.calls.length);
    });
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

function encodeTextToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index] ?? 0);
  }
  return btoa(binary);
}

const rafCallbacks = new Map<number, FrameRequestCallback>();
let rafNextId = 0;

async function flushAsync(): Promise<void> {
  await act(async () => {
    for (let round = 0; round < 3; round += 1) {
      const batch = [...rafCallbacks.entries()];
      rafCallbacks.clear();
      for (const [, cb] of batch) {
        cb(performance.now());
      }
      await Promise.resolve();
      await Promise.resolve();
    }
  });
}

describe("AgentTuiSessionView confirm-return-scroll", () => {
  const originalResizeObserver = globalThis.ResizeObserver;
  const originalOffsetWidth = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "offsetWidth",
  );
  const originalOffsetHeight = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "offsetHeight",
  );
  const originalVisibilityState = Object.getOwnPropertyDescriptor(
    Document.prototype,
    "visibilityState",
  );

  let visibilityState: DocumentVisibilityState = "visible";

  beforeEach(() => {
    clearTerminalViewStatesForTests();
    resetConfirmReturnScrollIntentsForTests();
    mockState.windowFocused = true;
    mockState.dimensions = { rows: 24, cols: 80 };
    mockState.hostWidth = 800;
    mockState.hostHeight = 400;
    mockState.terminals = [];
    mockState.resizeCallbacks = [];
    mockState.onClearTextureAtlas = null;
    visibilityState = "visible";
    rafCallbacks.clear();
    rafNextId = 0;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      const id = ++rafNextId;
      rafCallbacks.set(id, cb);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      rafCallbacks.delete(id);
    });

    commandMocks.readAgentSessionTerminal.mockResolvedValue({
      snapshot: "initial history\r\n",
      isActive: true,
      isTruncated: false,
    });
    commandMocks.restoreAgentSessionTerminal.mockResolvedValue({
      isActive: true,
      sequence: 1,
      isComplete: true,
    });
    commandMocks.resizeAgentSessionTerminal.mockResolvedValue(undefined);
    commandMocks.subscribeAgentSessionTerminalOutput.mockResolvedValue(
      undefined,
    );
    commandMocks.unsubscribeAgentSessionTerminalOutput.mockResolvedValue(
      undefined,
    );
    commandMocks.writeAgentSessionTerminal.mockResolvedValue(undefined);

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

    globalThis.ResizeObserver = class {
      callback: () => void;
      constructor(callback: () => void) {
        this.callback = callback;
        mockState.resizeCallbacks.push(callback);
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    } as unknown as typeof ResizeObserver;

    Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
      configurable: true,
      get() {
        return mockState.hostWidth;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get() {
        return mockState.hostHeight;
      },
    });
    Object.defineProperty(Document.prototype, "visibilityState", {
      configurable: true,
      get() {
        return visibilityState;
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    clearTerminalViewStatesForTests();
    resetConfirmReturnScrollIntentsForTests();
    globalThis.ResizeObserver = originalResizeObserver;
    if (originalOffsetWidth) {
      Object.defineProperty(
        HTMLElement.prototype,
        "offsetWidth",
        originalOffsetWidth,
      );
    }
    if (originalOffsetHeight) {
      Object.defineProperty(
        HTMLElement.prototype,
        "offsetHeight",
        originalOffsetHeight,
      );
    }
    if (originalVisibilityState) {
      Object.defineProperty(
        Document.prototype,
        "visibilityState",
        originalVisibilityState,
      );
    }
  });

  it("有 Hook（codex/grok/antigravity）与无 Hook（claude/claude_code/opencode）在空闲/attention=requested/review 下挂起 token 切回均滚底并在 writeHistory 落地后消费", async () => {
    const cases = [
      {
        agentType: "codex" as const,
        sessionId: 101,
        isTurnRunning: false,
        attention: "none" as const,
        issueStatus: "running" as const,
      },
      {
        agentType: "grok" as const,
        sessionId: 102,
        isTurnRunning: false,
        attention: "requested" as const,
        issueStatus: "running" as const,
      },
      {
        agentType: "antigravity" as const,
        sessionId: 103,
        isTurnRunning: false,
        attention: "none" as const,
        issueStatus: "review" as const,
      },
      {
        agentType: "claude" as const,
        sessionId: 104,
        isTurnRunning: false,
        attention: "requested" as const,
        issueStatus: "running" as const,
      },
      {
        agentType: "claude_code" as const,
        sessionId: 105,
        isTurnRunning: false,
        attention: "none" as const,
        issueStatus: "review" as const,
      },
      {
        agentType: "opencode" as const,
        sessionId: 106,
        isTurnRunning: false,
        attention: "requested" as const,
        issueStatus: "review" as const,
      },
    ];

    for (const item of cases) {
      const key = sessionConfirmReturnScrollKey(item.sessionId);
      saveTerminalViewState(agentTuiTerminalViewKey(1, item.sessionId), {
        sequence: 1,
        viewportY: 10,
      });

      const { rerender, unmount } = render(
        <AgentTuiSessionView
          agentType={item.agentType}
          attention={item.attention}
          isActive={false}
          isTurnRunning={item.isTurnRunning}
          issueStatus={item.issueStatus}
          projectId={1}
          sessionId={item.sessionId}
          sessionStatus="running"
        />,
      );
      await flushAsync();

      const terminal = latestTerminal();
      terminal.viewportY = 10;
      terminal.clearTextureAtlas.mockClear();
      terminal.scrollToBottom.mockClear();
      let tokenAtLiveReady: number | null | undefined;
      mockState.onClearTextureAtlas = (callIndex) => {
        if (callIndex === 2) {
          tokenAtLiveReady = peekConfirmReturnScrollToken(key);
        }
      };

      const token = requestConfirmReturnScroll(key);
      expect(token).toBeGreaterThan(0);

      rerender(
        <AgentTuiSessionView
          agentType={item.agentType}
          attention={item.attention}
          isActive={true}
          isTurnRunning={item.isTurnRunning}
          issueStatus={item.issueStatus}
          projectId={1}
          sessionId={item.sessionId}
          sessionStatus="running"
        />,
      );
      await flushAsync();

      expect(terminal.scrollToBottom).toHaveBeenCalled();
      expect(terminal.viewportY).toBe(terminal.baseY);
      expect(tokenAtLiveReady).toBeNull();
      expect(peekConfirmReturnScrollToken(key)).toBeNull();
      mockState.onClearTextureAtlas = null;
      unmount();
    }
  });

  it("在 writeDelta 增量回放落地后消费 token（先于 onLiveReady）", async () => {
    const sessionId = 201;
    const key = sessionConfirmReturnScrollKey(sessionId);
    const consumeSpy = vi.spyOn(
      confirmReturnScrollIntent,
      "consumeConfirmReturnScrollToken",
    );

    const { rerender } = render(
      <AgentTuiSessionView
        agentType="codex"
        isActive={true}
        isTurnRunning={false}
        projectId={1}
        sessionId={sessionId}
        sessionStatus="running"
      />,
    );
    await flushAsync();

    const terminal = latestTerminal();
    terminal.emitScroll(10);
    rerender(
      <AgentTuiSessionView
        agentType="codex"
        isActive={false}
        isTurnRunning={false}
        projectId={1}
        sessionId={sessionId}
        sessionStatus="running"
      />,
    );
    await flushAsync();

    terminal.clearTextureAtlas.mockClear();
    terminal.scrollToBottom.mockClear();
    let tokenAtLiveReady: number | null | undefined;
    mockState.onClearTextureAtlas = (callIndex) => {
      if (callIndex === 2) {
        tokenAtLiveReady = peekConfirmReturnScrollToken(key);
      }
    };
    commandMocks.restoreAgentSessionTerminal.mockResolvedValueOnce({
      isActive: true,
      sequence: 2,
      isComplete: true,
      deltaBase64: encodeTextToBase64("delta line\r\n"),
    });

    const token = requestConfirmReturnScroll(key);
    rerender(
      <AgentTuiSessionView
        agentType="codex"
        isActive={true}
        isTurnRunning={false}
        projectId={1}
        sessionId={sessionId}
        sessionStatus="running"
      />,
    );
    await flushAsync();

    expect(terminal.scrollToBottom).toHaveBeenCalled();
    expect(terminal.viewportY).toBe(terminal.baseY);
    expect(tokenAtLiveReady).toBeNull();
    expect(peekConfirmReturnScrollToken(key)).toBeNull();
    expect(consumeSpy).toHaveBeenCalledTimes(1);
    expect(consumeSpy).toHaveBeenCalledWith(key, token);
  });

  it("在序号未变 reconcileReturnViewport 落地后消费 token（先于 onLiveReady）", async () => {
    const sessionId = 202;
    const key = sessionConfirmReturnScrollKey(sessionId);

    const { rerender } = render(
      <AgentTuiSessionView
        agentType="codex"
        isActive={true}
        isTurnRunning={false}
        projectId={1}
        sessionId={sessionId}
        sessionStatus="running"
      />,
    );
    await flushAsync();

    const terminal = latestTerminal();
    terminal.emitScroll(12);
    rerender(
      <AgentTuiSessionView
        agentType="codex"
        isActive={false}
        isTurnRunning={false}
        projectId={1}
        sessionId={sessionId}
        sessionStatus="running"
      />,
    );
    await flushAsync();

    terminal.clearTextureAtlas.mockClear();
    terminal.scrollToBottom.mockClear();
    let tokenAtLiveReady: number | null | undefined;
    mockState.onClearTextureAtlas = (callIndex) => {
      if (callIndex === 1) {
        tokenAtLiveReady = peekConfirmReturnScrollToken(key);
      }
    };
    commandMocks.restoreAgentSessionTerminal.mockResolvedValueOnce({
      isActive: true,
      sequence: 1,
      isComplete: true,
    });

    requestConfirmReturnScroll(key);
    rerender(
      <AgentTuiSessionView
        agentType="codex"
        isActive={true}
        isTurnRunning={false}
        projectId={1}
        sessionId={sessionId}
        sessionStatus="running"
      />,
    );
    await flushAsync();

    expect(terminal.scrollToBottom).toHaveBeenCalled();
    expect(tokenAtLiveReady).toBeNull();
    expect(peekConfirmReturnScrollToken(key)).toBeNull();
  });

  it("空快照活跃会话经 onLiveReady 落地后消费 token，空快照失活会话经 onInactive 落地后消费 token", async () => {
    commandMocks.readAgentSessionTerminal.mockResolvedValue({
      snapshot: "",
      isActive: true,
      isTruncated: false,
    });

    const activeKey = sessionConfirmReturnScrollKey(203);
    requestConfirmReturnScroll(activeKey);
    const first = render(
      <AgentTuiSessionView
        agentType="codex"
        isActive={true}
        isTurnRunning={false}
        projectId={1}
        sessionId={203}
        sessionStatus="running"
      />,
    );
    await flushAsync();
    expect(latestTerminal().write).not.toHaveBeenCalled();
    expect(peekConfirmReturnScrollToken(activeKey)).toBeNull();
    first.unmount();

    commandMocks.readAgentSessionTerminal.mockResolvedValue({
      snapshot: "",
      isActive: false,
      isTruncated: false,
    });
    commandMocks.restoreAgentSessionTerminal.mockResolvedValue({
      isActive: false,
      sequence: 1,
      isComplete: true,
    });

    const inactiveKey = sessionConfirmReturnScrollKey(204);
    requestConfirmReturnScroll(inactiveKey);
    render(
      <AgentTuiSessionView
        agentType="codex"
        isActive={true}
        isTurnRunning={false}
        projectId={1}
        sessionId={204}
        sessionStatus="running"
      />,
    );
    await flushAsync();
    expect(latestTerminal().write).not.toHaveBeenCalled();
    expect(peekConfirmReturnScrollToken(inactiveKey)).toBeNull();
  });

  it("已可见、聚焦、已加载且非 catchingUp 时新 token 立即滚底并消费，且同 token 不重复消费", async () => {
    const sessionId = 301;
    const key = sessionConfirmReturnScrollKey(sessionId);
    const consumeSpy = vi.spyOn(
      confirmReturnScrollIntent,
      "consumeConfirmReturnScrollToken",
    );

    render(
      <AgentTuiSessionView
        agentType="codex"
        isActive={true}
        isTurnRunning={false}
        projectId={1}
        sessionId={sessionId}
        sessionStatus="running"
      />,
    );
    await flushAsync();

    const terminal = latestTerminal();
    terminal.emitScroll(8);
    terminal.scrollToBottom.mockClear();

    let token = 0;
    await act(async () => {
      token = requestConfirmReturnScroll(key);
    });
    await flushAsync();

    expect(terminal.scrollToBottom).toHaveBeenCalledTimes(1);
    expect(terminal.viewportY).toBe(terminal.baseY);
    expect(peekConfirmReturnScrollToken(key)).toBeNull();
    expect(consumeSpy).toHaveBeenCalledTimes(1);
    expect(consumeSpy).toHaveBeenCalledWith(key, token);
  });

  it("逐一翻转即时消费 4 个独立条件（不可见/失焦/未加载/catchingUp）均不提前消费", async () => {
    // 1a. 仅 !isTerminalVisible()（isActive=false）
    {
      const sessionId = 302;
      const key = sessionConfirmReturnScrollKey(sessionId);
      const { rerender, unmount } = render(
        <AgentTuiSessionView
          agentType="codex"
          isActive={true}
          isTurnRunning={false}
          projectId={1}
          sessionId={sessionId}
          sessionStatus="running"
        />,
      );
      await flushAsync();
      const terminal = latestTerminal();
      terminal.emitScroll(7);

      rerender(
        <AgentTuiSessionView
          agentType="codex"
          isActive={false}
          isTurnRunning={false}
          projectId={1}
          sessionId={sessionId}
          sessionStatus="running"
        />,
      );
      await flushAsync();
      terminal.scrollToBottom.mockClear();

      const token = await act(async () => requestConfirmReturnScroll(key));
      expect(peekConfirmReturnScrollToken(key)).toBe(token);
      expect(terminal.scrollToBottom).not.toHaveBeenCalled();

      rerender(
        <AgentTuiSessionView
          agentType="codex"
          isActive={true}
          isTurnRunning={false}
          projectId={1}
          sessionId={sessionId}
          sessionStatus="running"
        />,
      );
      await flushAsync();
      expect(terminal.scrollToBottom).toHaveBeenCalled();
      expect(peekConfirmReturnScrollToken(key)).toBeNull();
      unmount();
    }

    // 1b. 仅 !isTerminalVisible()（document hidden）
    {
      const sessionId = 303;
      const key = sessionConfirmReturnScrollKey(sessionId);
      const { unmount } = render(
        <AgentTuiSessionView
          agentType="codex"
          isActive={true}
          isTurnRunning={false}
          projectId={1}
          sessionId={sessionId}
          sessionStatus="running"
        />,
      );
      await flushAsync();
      const terminal = latestTerminal();
      terminal.emitScroll(6);

      visibilityState = "hidden";
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await flushAsync();
      terminal.scrollToBottom.mockClear();

      const hiddenToken = await act(async () =>
        requestConfirmReturnScroll(key),
      );
      expect(peekConfirmReturnScrollToken(key)).toBe(hiddenToken);
      expect(terminal.scrollToBottom).not.toHaveBeenCalled();

      visibilityState = "visible";
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await flushAsync();
      expect(terminal.scrollToBottom).toHaveBeenCalled();
      expect(peekConfirmReturnScrollToken(key)).toBeNull();
      unmount();
    }

    // 1c. 仅 !isTerminalVisible()（host 0x0）
    {
      const sessionId = 307;
      const key = sessionConfirmReturnScrollKey(sessionId);
      const { unmount } = render(
        <AgentTuiSessionView
          agentType="codex"
          isActive={true}
          isTurnRunning={false}
          projectId={1}
          sessionId={sessionId}
          sessionStatus="running"
        />,
      );
      await flushAsync();
      const terminal = latestTerminal();
      terminal.emitScroll(6);

      mockState.hostWidth = 0;
      mockState.hostHeight = 0;
      await act(async () => {
        for (const callback of mockState.resizeCallbacks) {
          callback();
        }
      });
      await flushAsync();
      terminal.scrollToBottom.mockClear();

      const zeroSizeToken = await act(async () =>
        requestConfirmReturnScroll(key),
      );
      expect(peekConfirmReturnScrollToken(key)).toBe(zeroSizeToken);
      expect(terminal.scrollToBottom).not.toHaveBeenCalled();

      mockState.hostWidth = 800;
      mockState.hostHeight = 400;
      await act(async () => {
        for (const callback of mockState.resizeCallbacks) {
          callback();
        }
      });
      await flushAsync();
      expect(terminal.scrollToBottom).toHaveBeenCalled();
      expect(peekConfirmReturnScrollToken(key)).toBeNull();
      unmount();
    }

    // 2. 仅 !isWindowFocused()
    {
      const sessionId = 304;
      const key = sessionConfirmReturnScrollKey(sessionId);
      const { unmount } = render(
        <AgentTuiSessionView
          agentType="codex"
          isActive={true}
          isTurnRunning={false}
          projectId={1}
          sessionId={sessionId}
          sessionStatus="running"
        />,
      );
      await flushAsync();
      const terminal = latestTerminal();
      terminal.emitScroll(5);

      await act(async () => {
        mockState.windowFocused = false;
      });
      terminal.scrollToBottom.mockClear();

      const unfocusedToken = await act(async () =>
        requestConfirmReturnScroll(key),
      );
      expect(peekConfirmReturnScrollToken(key)).toBe(unfocusedToken);
      expect(terminal.scrollToBottom).not.toHaveBeenCalled();

      await act(async () => {
        mockState.windowFocused = true;
      });
      expect(terminal.scrollToBottom).toHaveBeenCalled();
      expect(peekConfirmReturnScrollToken(key)).toBeNull();
      unmount();
    }

    // 3. 仅 !hasLoaded()（restore 失败进入 live 态，可见+聚焦+非 catchingUp）
    {
      commandMocks.restoreAgentSessionTerminal.mockRejectedValueOnce(
        new Error("restore failed"),
      );
      const sessionId = 305;
      const key = sessionConfirmReturnScrollKey(sessionId);
      const { unmount } = render(
        <AgentTuiSessionView
          agentType="codex"
          isActive={true}
          isTurnRunning={false}
          projectId={1}
          sessionId={sessionId}
          sessionStatus="running"
        />,
      );
      await flushAsync();
      const terminal = latestTerminal();
      terminal.viewportY = 4;
      terminal.scrollToBottom.mockClear();

      const unloadedToken = await act(async () =>
        requestConfirmReturnScroll(key),
      );
      expect(peekConfirmReturnScrollToken(key)).toBe(unloadedToken);
      expect(terminal.scrollToBottom).not.toHaveBeenCalled();
      unmount();
    }

    // 4. 仅 phase === "catchingUp"（已加载后切回等待 restore resolve）
    {
      let resolveRestore:
        | ((value: {
            isActive: boolean;
            sequence: number;
            isComplete: boolean;
          }) => void)
        | undefined;
      const sessionId = 306;
      const key = sessionConfirmReturnScrollKey(sessionId);
      const { rerender, unmount } = render(
        <AgentTuiSessionView
          agentType="codex"
          isActive={true}
          isTurnRunning={false}
          projectId={1}
          sessionId={sessionId}
          sessionStatus="running"
        />,
      );
      await flushAsync();
      const terminal = latestTerminal();
      terminal.emitScroll(9);

      rerender(
        <AgentTuiSessionView
          agentType="codex"
          isActive={false}
          isTurnRunning={false}
          projectId={1}
          sessionId={sessionId}
          sessionStatus="running"
        />,
      );
      await flushAsync();

      commandMocks.restoreAgentSessionTerminal.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRestore = resolve;
          }),
      );
      terminal.scrollToBottom.mockClear();

      rerender(
        <AgentTuiSessionView
          agentType="codex"
          isActive={true}
          isTurnRunning={false}
          projectId={1}
          sessionId={sessionId}
          sessionStatus="running"
        />,
      );
      await flushAsync();

      const catchingUpToken = await act(async () =>
        requestConfirmReturnScroll(key),
      );
      expect(peekConfirmReturnScrollToken(key)).toBe(catchingUpToken);
      expect(terminal.scrollToBottom).not.toHaveBeenCalled();

      resolveRestore?.({ isActive: true, sequence: 1, isComplete: true });
      await flushAsync();
      expect(terminal.scrollToBottom).toHaveBeenCalled();
      expect(peekConfirmReturnScrollToken(key)).toBeNull();
      unmount();
    }
  });

  it("只读态（readOnly=true / completed / cancelled）传 null 并忽略任何 token", async () => {
    const readOnlyCases = [
      { sessionId: 401, readOnly: true, issueStatus: "review" as const },
      { sessionId: 402, readOnly: false, issueStatus: "completed" as const },
      { sessionId: 403, readOnly: false, issueStatus: "cancelled" as const },
    ];

    for (const item of readOnlyCases) {
      const key = sessionConfirmReturnScrollKey(item.sessionId);
      const token = requestConfirmReturnScroll(key);
      const { rerender, unmount } = render(
        <AgentTuiSessionView
          agentType="codex"
          isActive={true}
          isTurnRunning={false}
          issueStatus={item.issueStatus}
          projectId={1}
          readOnly={item.readOnly}
          sessionId={item.sessionId}
          sessionStatus="running"
        />,
      );
      await flushAsync();
      const terminal = latestTerminal();
      terminal.emitScroll(3);
      terminal.scrollToBottom.mockClear();

      rerender(
        <AgentTuiSessionView
          agentType="codex"
          isActive={false}
          isTurnRunning={false}
          issueStatus={item.issueStatus}
          projectId={1}
          readOnly={item.readOnly}
          sessionId={item.sessionId}
          sessionStatus="running"
        />,
      );
      await flushAsync();
      rerender(
        <AgentTuiSessionView
          agentType="codex"
          isActive={true}
          isTurnRunning={false}
          issueStatus={item.issueStatus}
          projectId={1}
          readOnly={item.readOnly}
          sessionId={item.sessionId}
          sessionStatus="running"
        />,
      );
      await flushAsync();

      expect(peekConfirmReturnScrollToken(key)).toBe(token);
      expect(terminal.scrollToBottom).not.toHaveBeenCalled();
      unmount();
    }
  });

  it("消费后切子 Tab 或蓝点返回保持原视口（硬阻塞 attention=requested 同样保持）", async () => {
    const sessionId = 501;
    const key = sessionConfirmReturnScrollKey(sessionId);

    const { rerender } = render(
      <AgentTuiSessionView
        agentType="codex"
        attention="requested"
        isActive={true}
        isTurnRunning={false}
        projectId={1}
        sessionId={sessionId}
        sessionStatus="running"
      />,
    );
    await flushAsync();

    const terminal = latestTerminal();
    terminal.emitScroll(8);
    await act(async () => {
      requestConfirmReturnScroll(key);
    });
    await flushAsync();
    expect(terminal.viewportY).toBe(terminal.baseY);
    expect(peekConfirmReturnScrollToken(key)).toBeNull();

    // 用户消费后手动上翻，切子 Tab 再返回（无新 token）保持原视口
    terminal.emitScroll(10);
    terminal.scrollToBottom.mockClear();

    rerender(
      <AgentTuiSessionView
        agentType="codex"
        attention="requested"
        isActive={false}
        isTurnRunning={false}
        projectId={1}
        sessionId={sessionId}
        sessionStatus="running"
      />,
    );
    await flushAsync();

    rerender(
      <AgentTuiSessionView
        agentType="codex"
        attention="requested"
        isActive={true}
        isTurnRunning={false}
        projectId={1}
        sessionId={sessionId}
        sessionStatus="running"
      />,
    );
    await flushAsync();

    expect(terminal.scrollToBottom).not.toHaveBeenCalled();
    expect(terminal.viewportY).toBe(10);
  });

  it("父级尚未清掉 confirmReturnScroll prop 时，同一 token 在多次落地回调与重聚焦下仅消费并滚底一次", async () => {
    const consumeSpy = vi
      .spyOn(confirmReturnScrollIntent, "consumeConfirmReturnScrollToken")
      .mockReturnValue(true);

    // 场景 A：writeHistory + onLiveReady 连续触发 onReturnScrollApplied
    {
      const sessionId = 601;
      const key = sessionConfirmReturnScrollKey(sessionId);
      const token = requestConfirmReturnScroll(key);
      const { unmount } = render(
        <AgentTuiSessionView
          agentType="codex"
          isActive={true}
          isTurnRunning={false}
          projectId={1}
          sessionId={sessionId}
          sessionStatus="running"
        />,
      );
      await flushAsync();
      expect(consumeSpy).toHaveBeenCalledTimes(1);
      expect(consumeSpy).toHaveBeenCalledWith(key, token);
      unmount();
    }

    // 场景 B：同一批次内失焦恢复聚焦且新 token 到达，Effect 3 已消费并滚底，Effect 4 不重复触发
    {
      consumeSpy.mockClear();
      const sessionId = 602;
      const key = sessionConfirmReturnScrollKey(sessionId);
      mockState.windowFocused = false;
      const { unmount } = render(
        <AgentTuiSessionView
          agentType="codex"
          isActive={true}
          isTurnRunning={false}
          projectId={1}
          sessionId={sessionId}
          sessionStatus="running"
        />,
      );
      await flushAsync();
      const terminal = latestTerminal();
      terminal.viewportY = 5;
      terminal.scrollToBottom.mockClear();

      let token = 0;
      await act(async () => {
        token = requestConfirmReturnScroll(key);
        mockState.windowFocused = true;
      });
      await flushAsync();
      expect(terminal.scrollToBottom).toHaveBeenCalledTimes(1);
      expect(consumeSpy).toHaveBeenCalledTimes(1);
      expect(consumeSpy).toHaveBeenCalledWith(key, token);
      unmount();
    }
  });

  it("catchingUp 期间延迟 readSnapshot（旧 scrollToBottom=false）时到达新 token，落地后仍滚底并消费该 token", async () => {
    let resolveSnapshot:
      | ((value: {
          snapshot: string;
          isActive: boolean;
          isTruncated: boolean;
        }) => void)
      | undefined;
    const sessionId = 701;
    const key = sessionConfirmReturnScrollKey(sessionId);

    const { rerender } = render(
      <AgentTuiSessionView
        agentType="codex"
        isActive={true}
        isTurnRunning={false}
        projectId={1}
        sessionId={sessionId}
        sessionStatus="running"
      />,
    );
    await flushAsync();

    const terminal = latestTerminal();
    terminal.emitScroll(9);
    rerender(
      <AgentTuiSessionView
        agentType="codex"
        isActive={false}
        isTurnRunning={false}
        projectId={1}
        sessionId={sessionId}
        sessionStatus="running"
      />,
    );
    await flushAsync();

    commandMocks.restoreAgentSessionTerminal.mockResolvedValueOnce({
      isActive: true,
      sequence: 2,
      isComplete: true,
    });
    commandMocks.readAgentSessionTerminal.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSnapshot = resolve;
        }),
    );
    terminal.scrollToBottom.mockClear();

    rerender(
      <AgentTuiSessionView
        agentType="codex"
        isActive={true}
        isTurnRunning={false}
        projectId={1}
        sessionId={sessionId}
        sessionStatus="running"
      />,
    );
    await flushAsync();

    const token = await act(async () => requestConfirmReturnScroll(key));
    expect(peekConfirmReturnScrollToken(key)).toBe(token);
    expect(terminal.scrollToBottom).not.toHaveBeenCalled();

    await act(async () => {
      resolveSnapshot?.({
        snapshot: "new history\r\n",
        isActive: true,
        isTruncated: false,
      });
    });
    await flushAsync();

    expect(terminal.scrollToBottom).toHaveBeenCalledTimes(1);
    expect(terminal.viewportY).toBe(terminal.baseY);
    expect(peekConfirmReturnScrollToken(key)).toBeNull();
  });

  it("空快照覆盖已有 baseY > 0 buffer 且挂起新 token 时，onLiveReady 与 onInactive 均先补做滚底再消费 token", async () => {
    const cases = [
      { sessionId: 702, isActive: true },
      { sessionId: 703, isActive: false },
    ];

    for (const item of cases) {
      const key = sessionConfirmReturnScrollKey(item.sessionId);
      const { rerender, unmount } = render(
        <AgentTuiSessionView
          agentType="codex"
          isActive={true}
          isTurnRunning={false}
          projectId={1}
          sessionId={item.sessionId}
          sessionStatus="running"
        />,
      );
      await flushAsync();

      const terminal = latestTerminal();
      terminal.emitScroll(10);
      rerender(
        <AgentTuiSessionView
          agentType="codex"
          isActive={false}
          isTurnRunning={false}
          projectId={1}
          sessionId={item.sessionId}
          sessionStatus="running"
        />,
      );
      await flushAsync();

      commandMocks.restoreAgentSessionTerminal.mockResolvedValueOnce({
        isActive: item.isActive,
        sequence: 2,
        isComplete: true,
      });
      commandMocks.readAgentSessionTerminal.mockResolvedValueOnce({
        snapshot: "",
        isActive: item.isActive,
        isTruncated: false,
      });
      terminal.write.mockClear();
      terminal.scrollToBottom.mockClear();

      const token = requestConfirmReturnScroll(key);
      let tokenAtScrollBottom: number | null = null;
      terminal.scrollToBottom.mockImplementationOnce(() => {
        tokenAtScrollBottom = peekConfirmReturnScrollToken(key);
        terminal.buffer.active.viewportY = terminal.buffer.active.baseY;
      });

      rerender(
        <AgentTuiSessionView
          agentType="codex"
          isActive={true}
          isTurnRunning={false}
          projectId={1}
          sessionId={item.sessionId}
          sessionStatus="running"
        />,
      );
      await flushAsync();

      expect(terminal.write).not.toHaveBeenCalled();
      expect(terminal.scrollToBottom).toHaveBeenCalledTimes(1);
      expect(tokenAtScrollBottom).toBe(token);
      expect(terminal.viewportY).toBe(terminal.baseY);
      expect(peekConfirmReturnScrollToken(key)).toBeNull();
      unmount();
    }
  });

  it("异步 writeHistory 挂起期间 isActive true -> false 时不提前消费 pending token，再次返回可见后滚底并消费", async () => {
    const sessionId = 704;
    const key = sessionConfirmReturnScrollKey(sessionId);

    const { rerender } = render(
      <AgentTuiSessionView
        agentType="codex"
        isActive={true}
        isTurnRunning={false}
        projectId={1}
        sessionId={sessionId}
        sessionStatus="running"
      />,
    );
    await flushAsync();

    const terminal = latestTerminal();
    terminal.emitScroll(10);
    rerender(
      <AgentTuiSessionView
        agentType="codex"
        isActive={false}
        isTurnRunning={false}
        projectId={1}
        sessionId={sessionId}
        sessionStatus="running"
      />,
    );
    await flushAsync();

    let finishWrite: (() => void) | undefined;
    terminal.write.mockImplementationOnce((_data: unknown, cb?: () => void) => {
      finishWrite = cb;
    });
    commandMocks.restoreAgentSessionTerminal.mockResolvedValueOnce({
      isActive: true,
      sequence: 2,
      isComplete: true,
    });
    terminal.scrollToBottom.mockClear();

    const token = requestConfirmReturnScroll(key);
    rerender(
      <AgentTuiSessionView
        agentType="codex"
        isActive={true}
        isTurnRunning={false}
        projectId={1}
        sessionId={sessionId}
        sessionStatus="running"
      />,
    );
    await flushAsync();

    expect(finishWrite).toBeDefined();
    expect(peekConfirmReturnScrollToken(key)).toBe(token);

    rerender(
      <AgentTuiSessionView
        agentType="codex"
        isActive={false}
        isTurnRunning={false}
        projectId={1}
        sessionId={sessionId}
        sessionStatus="running"
      />,
    );
    await flushAsync();

    await act(async () => {
      finishWrite?.();
    });
    await flushAsync();

    expect(peekConfirmReturnScrollToken(key)).toBe(token);

    terminal.viewportY = 10;
    terminal.scrollToBottom.mockClear();
    rerender(
      <AgentTuiSessionView
        agentType="codex"
        isActive={true}
        isTurnRunning={false}
        projectId={1}
        sessionId={sessionId}
        sessionStatus="running"
      />,
    );
    await flushAsync();

    expect(terminal.scrollToBottom).toHaveBeenCalled();
    expect(terminal.viewportY).toBe(terminal.baseY);
    expect(peekConfirmReturnScrollToken(key)).toBeNull();
  });

  it("异步 writeHistory 挂起期间 unmount 时不消费 pending token", async () => {
    const sessionId = 705;
    const key = sessionConfirmReturnScrollKey(sessionId);
    const { rerender, unmount } = render(
      <AgentTuiSessionView
        agentType="codex"
        isActive={true}
        isTurnRunning={false}
        projectId={1}
        sessionId={sessionId}
        sessionStatus="running"
      />,
    );
    await flushAsync();

    const terminal = latestTerminal();
    rerender(
      <AgentTuiSessionView
        agentType="codex"
        isActive={false}
        isTurnRunning={false}
        projectId={1}
        sessionId={sessionId}
        sessionStatus="running"
      />,
    );
    await flushAsync();

    let finishWrite: (() => void) | undefined;
    terminal.write.mockImplementationOnce((_data: unknown, cb?: () => void) => {
      finishWrite = cb;
    });
    commandMocks.restoreAgentSessionTerminal.mockResolvedValueOnce({
      isActive: true,
      sequence: 2,
      isComplete: true,
    });

    const token = requestConfirmReturnScroll(key);
    rerender(
      <AgentTuiSessionView
        agentType="codex"
        isActive={true}
        isTurnRunning={false}
        projectId={1}
        sessionId={sessionId}
        sessionStatus="running"
      />,
    );
    await flushAsync();

    expect(finishWrite).toBeDefined();
    unmount();

    await act(async () => {
      finishWrite?.();
    });
    await flushAsync();

    expect(peekConfirmReturnScrollToken(key)).toBe(token);
  });
});
