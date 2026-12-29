/**
 * 把会话日志尾部回放到 xterm。
 *
 * 必须在写入期间抑制 onData→PTY 转发：日志里可能含有远程程序发出的 CSI/OSC 查询
 * （DSR / DA / 颜色查询 / DECRQSS 等）。xterm 处理这些序列时会通过 onData 产出应答；
 * 若把应答当作键盘输入写回 PTY，shell 会回显成乱码，并在每次页面切换 restore 时累积。
 */
import {
  peekTerminalViewState,
  resolveHistoryScrollViewportY,
  resolveReturnScrollDecision,
  resolveViewportSnapshotToPersist,
  saveTerminalViewState,
  writeTerminalViewState,
  type TerminalViewState,
  type TerminalViewStateWriter,
} from "./terminal-view-state";

export interface WriteTerminalHistoryOptions {
  /**
   * 若给出，历史写完后滚到该行（用于「期间无新输出时保持原滚动位置」）。
   * 未给出时滚到底部。
   */
  restoreViewportY?: number | null;
  /**
   * 为 true 时不 reset，只把文本追加写入现有 buffer。
   * keep-alive 终端在隐藏期间有新输出时使用，避免 in-place TUI tail 把整屏抹成一行。
   */
  preserveBuffer?: boolean;
}

export interface TerminalViewportTarget {
  scrollToBottom: () => void;
  scrollToLine: (line: number) => void;
  buffer: { active: { baseY: number; viewportY: number } };
}

export interface TerminalHistoryTarget extends TerminalViewportTarget {
  reset: () => void;
  write: (data: string | Uint8Array, callback?: () => void) => void;
}

export interface WriteTerminalHistoryPreservingViewOptions {
  preserveBuffer?: boolean;
  scrollToBottom?: boolean;
  writer?: TerminalViewStateWriter;
}

function persistViewState(
  viewKey: string,
  state: TerminalViewState,
  writer?: TerminalViewStateWriter,
): void {
  if (writer) {
    writeTerminalViewState(writer, state);
    return;
  }
  saveTerminalViewState(viewKey, state);
}

/**
 * 把归档纯文本历史回放里的「裸 LF」规范为 CRLF。
 *
 * xterm 在 `convertEol: false`（live PTY 必须保持，避免 `\r\n` 被双重换行）时，
 * 裸 `\n` 只做 index（下移、不回车），归档后去除了转义序列的纯文本日志会呈阶梯错位。
 * 含 ESC（`\x1b`）的原始 ANSI PTY/TUI 流依赖 `CSI n D` 配合裸 LF 的「仅下移不归零列」
 * 语义，严禁改写裸 LF。
 */
export function normalizeTerminalHistoryNewlines(text: string): string {
  if (text.includes("\x1b")) {
    return text;
  }
  return text.replace(/(?<!\r)\n/g, "\r\n");
}

export async function writeTerminalHistory(
  terminal: {
    reset: () => void;
    write: (data: string | Uint8Array, callback?: () => void) => void;
    scrollToBottom: () => void;
    scrollToLine: (line: number) => void;
    buffer: { active: { baseY: number } };
  },
  data: string | Uint8Array,
  setInputSuppressed: (suppressed: boolean) => void,
  options?: WriteTerminalHistoryOptions,
): Promise<void> {
  setInputSuppressed(true);
  try {
    if (options?.preserveBuffer !== true) {
      terminal.reset();
    }
    const payload =
      typeof data === "string" ? normalizeTerminalHistoryNewlines(data) : data;
    await new Promise<void>((resolve) => {
      terminal.write(payload, () => {
        resolve();
      });
    });
    const restoreViewportY = options?.restoreViewportY;
    if (restoreViewportY !== null && restoreViewportY !== undefined) {
      const maxY = terminal.buffer.active.baseY;
      const target = Math.max(0, Math.min(restoreViewportY, maxY));
      terminal.scrollToLine(target);
      return;
    }
    terminal.scrollToBottom();
  } finally {
    setInputSuppressed(false);
  }
}

/**
 * 回放历史并按缓存的 view state 决定滚动：
 * - 无历史记录或离前贴底（`isAtBottom === true`）滚到底部
 * - 离底（`isAtBottom === false` 或存量缺省记录）恢复离开前 viewport
 * - `options.scrollToBottom === true` 暂留兼容分支强制滚到底部
 * 写完后更新缓存（含精确计算的 `isAtBottom`）。
 */
export async function writeTerminalHistoryPreservingView(
  terminal: TerminalHistoryTarget,
  data: string | Uint8Array,
  setInputSuppressed: (suppressed: boolean) => void,
  viewKey: string,
  restoreSequence: number,
  options?: WriteTerminalHistoryPreservingViewOptions,
): Promise<void> {
  const restoreViewportY = resolveHistoryScrollViewportY(
    peekTerminalViewState(viewKey),
    restoreSequence,
    options?.scrollToBottom === undefined
      ? undefined
      : { scrollToBottom: options.scrollToBottom },
  );
  await writeTerminalHistory(terminal, data, setInputSuppressed, {
    restoreViewportY,
    preserveBuffer: options?.preserveBuffer,
  });
  const baseY = Math.max(0, terminal.buffer.active.baseY);
  const resolvedViewportY =
    restoreViewportY !== null
      ? Math.max(0, Math.min(restoreViewportY, baseY))
      : baseY;
  const nextState: TerminalViewState = {
    sequence: restoreSequence,
    viewportY: resolvedViewportY,
    isAtBottom: resolvedViewportY >= baseY,
    ...(options?.scrollToBottom === undefined
      ? {}
      : { wasTurnRunning: options.scrollToBottom }),
  };
  persistViewState(viewKey, nextState, options?.writer);
}

/**
 * 跳过全量历史重写时（切回或窗口重聚焦），按最新决策对齐返回视口：
 * - `bottom`：滚到底部
 * - `viewport`：clamp 到 `[0, baseY]`，仅当视口发生漂移时调 `scrollToLine`
 * 随后刷新缓存中的 sequence、viewportY、isAtBottom 与暂留 wasTurnRunning。
 */
export function reconcileTerminalReturnViewport(input: {
  terminal: TerminalViewportTarget;
  viewKey: string;
  restoreSequence: number;
  scrollToBottom?: boolean;
  writer?: TerminalViewStateWriter;
}): void {
  const decision = resolveReturnScrollDecision(
    peekTerminalViewState(input.viewKey),
    input.restoreSequence,
    input.scrollToBottom === undefined
      ? undefined
      : { scrollToBottom: input.scrollToBottom },
  );

  const baseY = Math.max(0, input.terminal.buffer.active.baseY);
  let nextViewportY: number;

  if (decision.kind === "bottom") {
    input.terminal.scrollToBottom();
    nextViewportY = Math.max(0, input.terminal.buffer.active.baseY);
  } else {
    const target = Math.max(0, Math.min(decision.viewportY, baseY));
    if (input.terminal.buffer.active.viewportY !== target) {
      input.terminal.scrollToLine(target);
    }
    nextViewportY = target;
  }

  const nextState: TerminalViewState = {
    sequence: input.restoreSequence,
    viewportY: nextViewportY,
    isAtBottom: decision.kind === "bottom" ? true : nextViewportY >= baseY,
    ...(input.scrollToBottom === undefined
      ? {}
      : { wasTurnRunning: input.scrollToBottom }),
  };
  persistViewState(input.viewKey, nextState, input.writer);
}

export function persistTerminalViewPosition(
  viewKey: string,
  sequence: number,
  viewportY: number,
): void {
  saveTerminalViewState(viewKey, { sequence, viewportY });
}

/** 零高度上报的 viewport 0 不覆盖已记录位置与贴底态。 */
export function persistMeasuredTerminalViewport(input: {
  viewKey: string;
  sequence: number;
  reportedViewportY: number;
  baseY: number;
  hostWidth: number;
  hostHeight: number;
  wasTurnRunning?: boolean;
  writer?: TerminalViewStateWriter;
}): void {
  const snapshot = resolveViewportSnapshotToPersist({
    reportedViewportY: input.reportedViewportY,
    baseY: input.baseY,
    hostWidth: input.hostWidth,
    hostHeight: input.hostHeight,
    saved: peekTerminalViewState(input.viewKey),
  });
  if (snapshot === null) {
    return;
  }
  const nextState: TerminalViewState = {
    sequence: input.sequence,
    viewportY: snapshot.viewportY,
    isAtBottom: snapshot.isAtBottom,
    ...(input.wasTurnRunning === undefined
      ? {}
      : { wasTurnRunning: input.wasTurnRunning }),
  };
  persistViewState(input.viewKey, nextState, input.writer);
}
