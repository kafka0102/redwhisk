/**
 * TUI 终端离底悬浮滚动导航状态机与 xterm 订阅。
 *
 * 贴底（viewportY >= baseY）、处于 alternate screen 或历史不足两屏（baseY <= rows）时
 * 一律隐藏，避免遮挡 Codex / Claude Code 等 TUI 的底部输入框与状态栏。
 */

export type TerminalScrollNavTarget = "hidden" | "to-bottom" | "to-top";

export type TerminalScrollDirection = "down" | "up" | null;

export interface TerminalScrollNavMetrics {
  bufferType: "normal" | "alternate";
  baseY: number;
  viewportY: number;
  rows: number;
}

interface ScrollNavDisposable {
  dispose: () => void;
}

export interface TerminalScrollNavTerminal {
  readonly rows: number;
  readonly buffer: {
    readonly active: {
      readonly type?: "normal" | "alternate";
      readonly baseY: number;
      readonly viewportY: number;
    };
    onBufferChange?: (listener: () => void) => ScrollNavDisposable;
  };
  onScroll: (listener: (viewportY: number) => void) => ScrollNavDisposable;
  onWriteParsed?: (listener: () => void) => ScrollNavDisposable;
  onResize?: (listener: () => void) => ScrollNavDisposable;
  scrollToTop?: () => void;
  scrollToBottom: () => void;
  focus?: () => void;
}

export interface TerminalScrollNavController {
  sync: (options?: {
    trackDirection?: boolean;
    reportedViewportY?: number;
  }) => void;
  jump: (
    target: Exclude<TerminalScrollNavTarget, "hidden">,
    options?: { disableInput?: boolean },
  ) => void;
}

export interface TerminalScrollNavHandle {
  jump: (
    target: Exclude<TerminalScrollNavTarget, "hidden">,
    options?: { disableInput?: boolean },
  ) => void;
  dispose: () => void;
}

export function resolveTerminalScrollNavTarget(
  metrics: TerminalScrollNavMetrics,
  direction: TerminalScrollDirection,
): TerminalScrollNavTarget {
  if (metrics.bufferType !== "normal") {
    return "hidden";
  }
  if (metrics.rows <= 0 || metrics.baseY <= metrics.rows) {
    return "hidden";
  }
  if (metrics.viewportY >= metrics.baseY) {
    return "hidden";
  }
  if (metrics.viewportY <= 0) {
    return "to-bottom";
  }
  if (direction === "up") {
    return "to-top";
  }
  return "to-bottom";
}

export function createTerminalScrollNavController(
  terminal: TerminalScrollNavTerminal,
  onTargetChange: (target: TerminalScrollNavTarget) => void,
): TerminalScrollNavController {
  let lastViewportY: number | null =
    terminal.buffer.active.type === "alternate"
      ? null
      : terminal.buffer.active.viewportY;
  let direction: TerminalScrollDirection = null;
  let currentTarget: TerminalScrollNavTarget = "hidden";

  const emit = (next: TerminalScrollNavTarget): void => {
    if (next !== currentTarget) {
      currentTarget = next;
      onTargetChange(next);
    }
  };

  const sync = (options?: {
    trackDirection?: boolean;
    reportedViewportY?: number;
  }): void => {
    const active = terminal.buffer.active;
    const bufferType: "normal" | "alternate" =
      active.type === "alternate" ? "alternate" : "normal";
    const baseY = active.baseY;
    const viewportY =
      typeof options?.reportedViewportY === "number"
        ? options.reportedViewportY
        : active.viewportY;
    const rows = terminal.rows;

    if (bufferType !== "normal" || rows <= 0 || baseY <= rows) {
      direction = null;
      lastViewportY = bufferType === "normal" ? viewportY : null;
      emit("hidden");
      return;
    }

    if (viewportY >= baseY) {
      direction = null;
      lastViewportY = viewportY;
      emit("hidden");
      return;
    }

    if (
      options?.trackDirection &&
      lastViewportY !== null &&
      viewportY !== lastViewportY
    ) {
      direction = viewportY > lastViewportY ? "down" : "up";
    }

    lastViewportY = viewportY;
    emit(
      resolveTerminalScrollNavTarget(
        { bufferType, baseY, viewportY, rows },
        direction,
      ),
    );
  };

  const jump = (
    target: Exclude<TerminalScrollNavTarget, "hidden">,
    options?: { disableInput?: boolean },
  ): void => {
    if (target === "to-top") {
      terminal.scrollToTop?.();
    } else {
      terminal.scrollToBottom();
    }
    sync({ trackDirection: false });
    if (!options?.disableInput) {
      terminal.focus?.();
    }
  };

  return { sync, jump };
}

export function attachTerminalScrollNav(
  terminal: TerminalScrollNavTerminal,
  onTargetChange: (target: TerminalScrollNavTarget) => void,
): TerminalScrollNavHandle {
  const controller = createTerminalScrollNavController(
    terminal,
    onTargetChange,
  );
  const disposables: ScrollNavDisposable[] = [
    terminal.onScroll((viewportY) => {
      controller.sync({ trackDirection: true, reportedViewportY: viewportY });
    }),
  ];

  if (terminal.onWriteParsed) {
    disposables.push(
      terminal.onWriteParsed(() => {
        controller.sync({ trackDirection: false });
      }),
    );
  }
  if (terminal.onResize) {
    disposables.push(
      terminal.onResize(() => {
        controller.sync({ trackDirection: false });
      }),
    );
  }
  if (terminal.buffer.onBufferChange) {
    disposables.push(
      terminal.buffer.onBufferChange(() => {
        controller.sync({ trackDirection: false });
      }),
    );
  }

  return {
    jump: controller.jump,
    dispose: () => {
      for (const disposable of disposables) {
        disposable.dispose();
      }
    },
  };
}
