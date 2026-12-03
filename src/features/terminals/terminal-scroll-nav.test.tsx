import {
  act,
  createEvent,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  attachTerminalScrollNav,
  resolveTerminalScrollNavTarget,
  type TerminalScrollNavTarget,
  type TerminalScrollNavTerminal,
} from "./terminal-scroll-nav";
import { TerminalScrollNavButton } from "./terminal-scroll-nav-button";
import { TerminalSurface } from "./terminal-surface";
import type { TerminalTransport } from "./terminal-types";
import { clearTerminalViewStatesForTests } from "./terminal-view-state";

interface MockXtermInstance {
  rows: number;
  cols: number;
  buffer: {
    active: {
      type: "normal" | "alternate";
      baseY: number;
      viewportY: number;
    };
  };
  emitScroll: (viewportY: number) => void;
  emitWriteParsed: () => void;
  emitResize: (rows: number, cols?: number) => void;
  emitBufferChange: (
    type: "normal" | "alternate",
    baseY?: number,
    viewportY?: number,
  ) => void;
  scrollToTop: ReturnType<typeof vi.fn>;
  scrollToBottom: ReturnType<typeof vi.fn>;
  focus: ReturnType<typeof vi.fn>;
}

const mockState = vi.hoisted(() => ({
  hostWidth: 800,
  hostHeight: 400,
  terminals: [] as MockXtermInstance[],
}));

vi.mock("../../shared/window/use-window-focus", () => ({
  useWindowFocus: () => true,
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
    proposeDimensions = vi.fn(() => ({ rows: 24, cols: 80 }));
  },
}));

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    rows = 24;
    cols = 80;
    textarea = null;
    options: Record<string, unknown> = {};
    private scrollListeners: Array<(viewportY: number) => void> = [];
    private writeParsedListeners: Array<() => void> = [];
    private resizeListeners: Array<() => void> = [];
    private bufferChangeListeners: Array<() => void> = [];
    buffer: {
      active: {
        type: "normal" | "alternate";
        baseY: number;
        viewportY: number;
      };
      onBufferChange: (listener: () => void) => { dispose: () => void };
    };

    constructor() {
      this.buffer = {
        active: {
          type: "normal",
          baseY: 40,
          viewportY: 40,
        },
        onBufferChange: (listener: () => void) => {
          this.bufferChangeListeners.push(listener);
          return {
            dispose: () => {
              this.bufferChangeListeners = this.bufferChangeListeners.filter(
                (item) => item !== listener,
              );
            },
          };
        },
      };
      mockState.terminals.push(this as unknown as MockXtermInstance);
    }

    reset = vi.fn();
    write = vi.fn((_data: unknown, cb?: () => void) => {
      cb?.();
    });
    scrollToTop = vi.fn(() => {
      this.emitScroll(0);
    });
    scrollToBottom = vi.fn(() => {
      this.emitScroll(this.buffer.active.baseY);
    });
    scrollToLine = vi.fn((line: number) => {
      this.buffer.active.viewportY = line;
    });
    focus = vi.fn();
    clearTextureAtlas = vi.fn();
    refresh = vi.fn();
    dispose = vi.fn();
    loadAddon = vi.fn();
    open = vi.fn((host: HTMLElement) => {
      const inner = document.createElement("div");
      inner.className = "xterm";
      host.appendChild(inner);
    });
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
    onWriteParsed = vi.fn((listener: () => void) => {
      this.writeParsedListeners.push(listener);
      return {
        dispose: () => {
          this.writeParsedListeners = this.writeParsedListeners.filter(
            (item) => item !== listener,
          );
        },
      };
    });
    onResize = vi.fn((listener: () => void) => {
      this.resizeListeners.push(listener);
      return {
        dispose: () => {
          this.resizeListeners = this.resizeListeners.filter(
            (item) => item !== listener,
          );
        },
      };
    });
    attachCustomKeyEventHandler = vi.fn();
    attachCustomWheelEventHandler = vi.fn();
    hasSelection = vi.fn(() => false);
    getSelection = vi.fn(() => "");

    emitScroll(viewportY: number): void {
      this.buffer.active.viewportY = viewportY;
      for (const listener of [...this.scrollListeners]) {
        listener(viewportY);
      }
    }

    emitWriteParsed(): void {
      for (const listener of [...this.writeParsedListeners]) {
        listener();
      }
    }

    emitResize(rows: number, cols = 80): void {
      this.rows = rows;
      this.cols = cols;
      for (const listener of [...this.resizeListeners]) {
        listener();
      }
    }

    emitBufferChange(
      type: "normal" | "alternate",
      baseY = type === "alternate" ? 0 : this.buffer.active.baseY,
      viewportY = type === "alternate" ? 0 : this.buffer.active.viewportY,
    ): void {
      this.buffer.active.type = type;
      this.buffer.active.baseY = baseY;
      this.buffer.active.viewportY = viewportY;
      for (const listener of [...this.bufferChangeListeners]) {
        listener();
      }
    }
  },
}));

function latestTerminal(): MockXtermInstance {
  const instance = mockState.terminals[mockState.terminals.length - 1];
  if (!instance) {
    throw new Error("Expected a mocked Terminal instance");
  }
  return instance;
}

function createFakeTerminal(initial?: {
  type?: "normal" | "alternate";
  rows?: number;
  baseY?: number;
  viewportY?: number;
}) {
  const scrollListeners: Array<(viewportY: number) => void> = [];
  const writeParsedListeners: Array<() => void> = [];
  const resizeListeners: Array<() => void> = [];
  const bufferChangeListeners: Array<() => void> = [];

  const active = {
    type: initial?.type ?? ("normal" as "normal" | "alternate"),
    baseY: initial?.baseY ?? 40,
    viewportY: initial?.viewportY ?? 40,
  };

  const terminal: TerminalScrollNavTerminal & {
    rows: number;
    setState: (next: Partial<typeof active> & { rows?: number }) => void;
    emitScroll: (viewportY: number) => void;
    emitWriteParsed: () => void;
    emitResize: (rows: number) => void;
    emitBufferChange: (type: "normal" | "alternate") => void;
    listenerCount: () => number;
    scrollToTopSpy: ReturnType<typeof vi.fn<() => void>>;
    scrollToBottomSpy: ReturnType<typeof vi.fn<() => void>>;
    focusSpy: ReturnType<typeof vi.fn<() => void>>;
  } = {
    rows: initial?.rows ?? 24,
    buffer: {
      active,
      onBufferChange: (listener) => {
        bufferChangeListeners.push(listener);
        return {
          dispose: () => {
            const idx = bufferChangeListeners.indexOf(listener);
            if (idx >= 0) bufferChangeListeners.splice(idx, 1);
          },
        };
      },
    },
    onScroll: (listener) => {
      scrollListeners.push(listener);
      return {
        dispose: () => {
          const idx = scrollListeners.indexOf(listener);
          if (idx >= 0) scrollListeners.splice(idx, 1);
        },
      };
    },
    onWriteParsed: (listener) => {
      writeParsedListeners.push(listener);
      return {
        dispose: () => {
          const idx = writeParsedListeners.indexOf(listener);
          if (idx >= 0) writeParsedListeners.splice(idx, 1);
        },
      };
    },
    onResize: (listener) => {
      resizeListeners.push(listener);
      return {
        dispose: () => {
          const idx = resizeListeners.indexOf(listener);
          if (idx >= 0) resizeListeners.splice(idx, 1);
        },
      };
    },
    scrollToTopSpy: vi.fn(() => {
      active.viewportY = 0;
    }),
    scrollToBottomSpy: vi.fn(() => {
      active.viewportY = active.baseY;
    }),
    focusSpy: vi.fn(),
    scrollToTop: () => {
      terminal.scrollToTopSpy();
    },
    scrollToBottom: () => {
      terminal.scrollToBottomSpy();
    },
    focus: () => {
      terminal.focusSpy();
    },
    setState: (next) => {
      if (next.type !== undefined) active.type = next.type;
      if (next.baseY !== undefined) active.baseY = next.baseY;
      if (next.viewportY !== undefined) active.viewportY = next.viewportY;
      if (next.rows !== undefined) terminal.rows = next.rows;
    },
    emitScroll: (viewportY) => {
      active.viewportY = viewportY;
      for (const listener of [...scrollListeners]) {
        listener(viewportY);
      }
    },
    emitWriteParsed: () => {
      for (const listener of [...writeParsedListeners]) {
        listener();
      }
    },
    emitResize: (rows) => {
      terminal.rows = rows;
      for (const listener of [...resizeListeners]) {
        listener();
      }
    },
    emitBufferChange: (type) => {
      active.type = type;
      for (const listener of [...bufferChangeListeners]) {
        listener();
      }
    },
    listenerCount: () =>
      scrollListeners.length +
      writeParsedListeners.length +
      resizeListeners.length +
      bufferChangeListeners.length,
  };

  return terminal;
}

describe("resolveTerminalScrollNavTarget", () => {
  it("hides when alternate buffer is active or history is <= two screens", () => {
    expect(
      resolveTerminalScrollNavTarget(
        { bufferType: "alternate", baseY: 100, viewportY: 0, rows: 24 },
        "up",
      ),
    ).toBe("hidden");

    expect(
      resolveTerminalScrollNavTarget(
        { bufferType: "normal", baseY: 24, viewportY: 0, rows: 24 },
        "up",
      ),
    ).toBe("hidden");

    expect(
      resolveTerminalScrollNavTarget(
        { bufferType: "normal", baseY: 10, viewportY: 0, rows: 0 },
        null,
      ),
    ).toBe("hidden");
  });

  it("hides at bottom regardless of prior direction and points down at top", () => {
    expect(
      resolveTerminalScrollNavTarget(
        { bufferType: "normal", baseY: 60, viewportY: 60, rows: 24 },
        "up",
      ),
    ).toBe("hidden");

    expect(
      resolveTerminalScrollNavTarget(
        { bufferType: "normal", baseY: 60, viewportY: 0, rows: 24 },
        "up",
      ),
    ).toBe("to-bottom");
  });

  it("follows recent direction in the middle and defaults to bottom", () => {
    expect(
      resolveTerminalScrollNavTarget(
        { bufferType: "normal", baseY: 60, viewportY: 30, rows: 24 },
        "up",
      ),
    ).toBe("to-top");

    expect(
      resolveTerminalScrollNavTarget(
        { bufferType: "normal", baseY: 60, viewportY: 30, rows: 24 },
        "down",
      ),
    ).toBe("to-bottom");

    expect(
      resolveTerminalScrollNavTarget(
        { bufferType: "normal", baseY: 60, viewportY: 30, rows: 24 },
        null,
      ),
    ).toBe("to-bottom");
  });
});

describe("attachTerminalScrollNav", () => {
  it("tracks scroll transitions, writeParsed, resize, buffer changes, jump, and dispose", () => {
    const terminal = createFakeTerminal({ rows: 24, baseY: 40, viewportY: 40 });
    const changes: TerminalScrollNavTarget[] = [];
    const handle = attachTerminalScrollNav(terminal, (next) => {
      changes.push(next);
    });

    expect(changes).toEqual([]);
    expect(terminal.listenerCount()).toBe(4);

    // 从底向上滚：显示向上
    terminal.emitScroll(20);
    expect(changes[changes.length - 1]).toBe("to-top");

    // 到顶：翻转为向下
    terminal.emitScroll(0);
    expect(changes[changes.length - 1]).toBe("to-bottom");

    // 向下滚至中段：保持向下
    terminal.emitScroll(15);
    expect(changes[changes.length - 1]).toBe("to-bottom");

    // 到底：隐藏并重置方向；再上滚时能再次从向上开始
    terminal.emitScroll(40);
    expect(changes[changes.length - 1]).toBe("hidden");

    terminal.emitScroll(25);
    expect(changes[changes.length - 1]).toBe("to-top");

    // 切到 alternate screen：隐藏并清空方向
    terminal.emitBufferChange("alternate");
    expect(changes[changes.length - 1]).toBe("hidden");

    // 切回 normal 且仍处于中段（无新方向）：默认回到底部
    terminal.setState({ viewportY: 25 });
    terminal.emitBufferChange("normal");
    expect(changes[changes.length - 1]).toBe("to-bottom");

    // resize 后 rows >= baseY：隐藏
    terminal.emitResize(40);
    expect(changes[changes.length - 1]).toBe("hidden");

    // writeParsed 增长 baseY 超过两屏且停在离底位置：重新显示
    terminal.setState({ baseY: 80, viewportY: 20 });
    terminal.emitWriteParsed();
    expect(changes[changes.length - 1]).toBe("to-bottom");

    // 上滚再跳顶并聚焦，再跳底隐藏并聚焦
    terminal.emitScroll(10);
    expect(changes[changes.length - 1]).toBe("to-top");

    handle.jump("to-top");
    expect(terminal.scrollToTopSpy).toHaveBeenCalledTimes(1);
    expect(terminal.focusSpy).toHaveBeenCalledTimes(1);
    expect(changes[changes.length - 1]).toBe("to-bottom");

    handle.jump("to-bottom");
    expect(terminal.scrollToBottomSpy).toHaveBeenCalledTimes(1);
    expect(terminal.focusSpy).toHaveBeenCalledTimes(2);
    expect(changes[changes.length - 1]).toBe("hidden");

    // disableInput=true 时跳过 focus
    terminal.setState({ viewportY: 10 });
    handle.jump("to-bottom", { disableInput: true });
    expect(terminal.scrollToBottomSpy).toHaveBeenCalledTimes(2);
    expect(terminal.focusSpy).toHaveBeenCalledTimes(2);

    handle.dispose();
    expect(terminal.listenerCount()).toBe(0);
  });
});

describe("TerminalScrollNavButton", () => {
  it("renders nothing when hidden", () => {
    const { container } = render(
      <TerminalScrollNavButton navTarget="hidden" onJump={vi.fn()} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it("prevents mouseDown default to avoid stealing focus and calls onJump on click", () => {
    const onJump = vi.fn();
    render(<TerminalScrollNavButton navTarget="to-top" onJump={onJump} />);

    const button = screen.getByRole("button", {
      name: /Scroll to top|回到顶部/i,
    });
    const mouseDown = createEvent.mouseDown(button);
    fireEvent(button, mouseDown);
    expect(mouseDown.defaultPrevented).toBe(true);

    fireEvent.click(button);
    expect(onJump).toHaveBeenCalledWith("to-top");
  });
});

describe("<TerminalSurface showScrollNav />", () => {
  const originalOffsetWidth = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "offsetWidth",
  );
  const originalOffsetHeight = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "offsetHeight",
  );

  function createTransport(): TerminalTransport {
    return {
      readSnapshot: vi.fn(async () => ({ snapshot: "", isActive: true })),
      resize: vi.fn(async () => undefined),
      restore: vi.fn(async () => ({
        sequence: 1,
        chunks: [],
        isComplete: true,
        isActive: true,
      })),
      setLiveSubscription: vi.fn(async () => undefined),
      subscribeOutput: vi.fn(async () => () => undefined),
      write: vi.fn(async () => undefined),
    };
  }

  beforeEach(() => {
    mockState.terminals = [];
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

  it("does not render scroll nav button when showScrollNav is omitted", async () => {
    render(
      <TerminalSurface
        ariaLabel="Project terminal"
        transport={createTransport()}
        transportKey="project:1:2"
      />,
    );

    const terminal = latestTerminal();
    act(() => {
      terminal.emitScroll(10);
    });

    expect(
      screen.queryByRole("button", { name: /Scroll to|回到/i }),
    ).not.toBeInTheDocument();
  });

  it("renders button outside hostRef and jumps to top then bottom while keeping focus", async () => {
    const { container } = render(
      <TerminalSurface
        ariaLabel="TUI"
        showScrollNav
        transport={createTransport()}
        transportKey="agent-tui:1:2:0"
        viewStateKey="agent-tui:1:2"
      />,
    );

    const terminal = latestTerminal();
    // 贴底时隐藏
    expect(
      screen.queryByRole("button", { name: /Scroll to|回到/i }),
    ).not.toBeInTheDocument();

    // 上滚显示「回到顶部」，且按钮位于 .terminal-surface-shell 下而非 .terminal-surface 内
    act(() => {
      terminal.emitScroll(20);
    });

    const toTopButton = screen.getByRole("button", {
      name: /Scroll to top|回到顶部/i,
    });
    const shell = container.querySelector(".terminal-surface-shell");
    const host = container.querySelector(".terminal-surface");
    expect(shell).not.toBeNull();
    expect(host).not.toBeNull();
    expect(toTopButton.parentElement).toBe(shell);
    expect(host?.contains(toTopButton)).toBe(false);

    // 点击跳顶，按钮翻转为「回到底部」并保持终端焦点
    fireEvent.click(toTopButton);
    expect(terminal.scrollToTop).toHaveBeenCalledTimes(1);
    expect(terminal.focus).toHaveBeenCalledTimes(1);

    const toBottomButton = screen.getByRole("button", {
      name: /Scroll to bottom|回到底部/i,
    });

    // 再点回底，隐藏按钮并保持焦点
    fireEvent.click(toBottomButton);
    expect(terminal.scrollToBottom).toHaveBeenCalledTimes(1);
    expect(terminal.focus).toHaveBeenCalledTimes(2);
    expect(
      screen.queryByRole("button", { name: /Scroll to|回到/i }),
    ).not.toBeInTheDocument();
  });

  it("skips focus when disableInput is true", () => {
    render(
      <TerminalSurface
        ariaLabel="Readonly TUI"
        disableInput
        showScrollNav
        transport={createTransport()}
        transportKey="agent-tui:1:3:0"
      />,
    );

    const terminal = latestTerminal();
    act(() => {
      terminal.emitScroll(15);
    });

    const button = screen.getByRole("button", {
      name: /Scroll to top|回到顶部/i,
    });
    fireEvent.click(button);

    expect(terminal.scrollToTop).toHaveBeenCalledTimes(1);
    expect(terminal.focus).not.toHaveBeenCalled();
  });
});
