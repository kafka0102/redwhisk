import { ClipboardAddon } from "@xterm/addon-clipboard";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import {
  memo,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from "react";

import {
  createTerminalSurfaceHandle,
  type TerminalSurfaceHandle,
} from "./terminal-surface-handle";

import { attachTerminalDragDrop } from "./terminal-drag-drop";
import {
  applyTerminalBottomInset,
  clearTerminalBottomInset,
} from "./terminal-fit-inset";
import { installTerminalImeInputGuard } from "./terminal-ime-input-guard";
import { createTerminalInputWriter } from "./terminal-input-writer";
import {
  attachTerminalScrollNav,
  type TerminalScrollNavTarget,
} from "./terminal-scroll-nav";
import { TerminalScrollNavButton } from "./terminal-scroll-nav-button";
import { createTerminalShiftWheelScrollHandler } from "./terminal-shift-wheel-scroll";
import {
  createTerminalSurfaceLiveHandlers,
  type TerminalStatusSource,
} from "./terminal-surface-live-handlers";
import {
  attachTerminalVisibilityAndReturnScroll,
  useTerminalSurfaceReturnScroll,
  type TerminalConfirmReturnScroll,
} from "./terminal-surface-return-scroll";
import {
  syncTerminalSurfaceSize,
  type TerminalSurfaceDimensions,
} from "./terminal-surface-size";
import { createTerminalStatusPoll } from "./terminal-status-poll";
import { createTerminalWebglSession } from "./terminal-webgl-session";
import { createTerminalXtermOptions } from "./terminal-xterm-options";
import { TerminalLivePipeline } from "./terminal-live-pipeline";
import {
  isCopyShortcut,
  supportsXtermRuntime,
} from "./terminal-surface-runtime";
import { installTerminalSurfaceDataHandler } from "./terminal-surface-data-handler";
import { getTerminalTheme } from "./terminal-theme";
import type { TerminalTransport } from "./terminal-types";
import { createTerminalViewStateWriter } from "./terminal-view-state";
import { getCommandErrorMessage } from "../../shared/commands/command-error";
import { useI18n } from "../../shared/i18n/i18n";
import { useWindowFocus } from "../../shared/window/use-window-focus";

const TERMINAL_STATUS_MAX_BYTES = 1;
const TERMINAL_STATUS_POLL_MS = 2_000;

export type { TerminalConfirmReturnScroll, TerminalSurfaceHandle };

interface TerminalSurfaceProps {
  ariaLabel: string;
  confirmReturnScroll?: TerminalConfirmReturnScroll | null;
  /** 只读回放：不接收键盘输入，也不把按键写回进程。 */
  disableInput?: boolean;
  /** 表面当前是否可见/激活；切走时在 layoutEffect 同步落盘并退订 live。 */
  isActive?: boolean;
  ref?: Ref<TerminalSurfaceHandle | null>;
  shellClassName?: string;
  terminalClassName?: string;
  transport: TerminalTransport;
  transportKey: string | number;
  /** 视口状态缓存键；默认 `String(transportKey)`。 */
  viewStateKey?: string;
  /** 未传时按输出序号决定。true 切回滚到底，false 停在离开前的视口。 */
  scrollToBottomOnReturn?: boolean;
  /** 是否在离底且有足够历史时显示右下角滚动跳转按钮。 */
  showScrollNav?: boolean;
}

export const TerminalSurface = memo(function TerminalSurface({
  ariaLabel,
  confirmReturnScroll,
  disableInput = false,
  isActive = true,
  ref,
  shellClassName = "terminal-surface-shell",
  terminalClassName = "terminal-surface",
  scrollToBottomOnReturn,
  showScrollNav = false,
  transport,
  transportKey,
  viewStateKey,
}: TerminalSurfaceProps) {
  const { theme, contentFontSize, t } = useI18n();
  const isWindowFocused = useWindowFocus();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const scrollNavJumpRef = useRef<
    ((target: Exclude<TerminalScrollNavTarget, "hidden">) => void) | null
  >(null);
  const transportRef = useRef(transport);
  const statusSourceRef = useRef<TerminalStatusSource | null>(null);
  const themeRef = useRef(theme);
  const contentFontSizeRef = useRef(contentFontSize);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [scrollNavTarget, setScrollNavTarget] =
    useState<TerminalScrollNavTarget>("hidden");
  const [statusTransportKey, setStatusTransportKey] = useState(transportKey);
  // transportKey 切换时组件实例会复用；在 render 阶段同步清掉上一 session 文案与导航状态。
  if (statusTransportKey !== transportKey) {
    setStatusTransportKey(transportKey);
    if (statusMessage !== null) {
      setStatusMessage(null);
    }
    if (scrollNavTarget !== "hidden") {
      setScrollNavTarget("hidden");
    }
  }
  const resolvedViewStateKey = viewStateKey ?? String(transportKey);
  const canBootXterm = supportsXtermRuntime();
  const {
    controllerRef: returnScrollControllerRef,
    isActiveRef,
    isWindowFocusedRef,
    scrollToBottomOnReturnRef,
    consumeConfirmReturnScroll,
  } = useTerminalSurfaceReturnScroll({
    isActive,
    isWindowFocused,
    scrollToBottomOnReturn,
    confirmReturnScroll,
  });

  useImperativeHandle(ref, () =>
    createTerminalSurfaceHandle(() => terminalRef.current),
  );

  useEffect(() => {
    transportRef.current = transport;
  }, [transport]);

  useEffect(() => {
    themeRef.current = theme;
    const terminal = terminalRef.current;
    if (!terminal) {
      return;
    }

    terminal.options.theme = getTerminalTheme(theme);
  }, [theme]);

  useEffect(() => {
    contentFontSizeRef.current = contentFontSize;
    const terminal = terminalRef.current;
    const fitAddon = fitAddonRef.current;
    if (!terminal || !fitAddon) {
      return;
    }

    terminal.options.fontSize = contentFontSize;
    const host = hostRef.current;
    if (!host) {
      return;
    }
    clearTerminalBottomInset(terminal);
    fitAddon.fit();
    applyTerminalBottomInset(terminal, host);
  }, [contentFontSize]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !canBootXterm) {
      return;
    }

    let terminal: Terminal;
    let fitAddon: FitAddon;
    let isDisposed = false;
    let webglSession: ReturnType<typeof createTerminalWebglSession> | null =
      null;
    let imeInputGuard: ReturnType<typeof installTerminalImeInputGuard> | null =
      null;
    const imeFallbackSendRef: { current: ((data: string) => void) | null } = {
      current: null,
    };
    const lastSentSizeRef: { current: TerminalSurfaceDimensions | null } = {
      current: null,
    };

    const showStatusMessage = (
      source: TerminalStatusSource,
      message: string,
    ) => {
      statusSourceRef.current = source;
      setStatusMessage(message);
    };
    const clearStatusMessage = (source?: TerminalStatusSource) => {
      if (source && statusSourceRef.current !== source) {
        return;
      }

      statusSourceRef.current = null;
      setStatusMessage(null);
    };

    try {
      terminal = new Terminal(
        createTerminalXtermOptions({
          contentFontSize: contentFontSizeRef.current,
          disableStdin: disableInput,
          theme: themeRef.current,
        }),
      );
      fitAddon = new FitAddon();
      terminal.loadAddon(fitAddon);
      terminal.loadAddon(new ClipboardAddon());
      terminal.open(host);
      imeInputGuard = terminal.textarea
        ? installTerminalImeInputGuard(host, terminal.textarea, {
            sendFallbackData: (data) => {
              imeFallbackSendRef.current?.(data);
            },
          })
        : null;
      // 不在 boot 时立刻挂 WebGL：多终端 keep-alive 会共享 addon-webgl 的
      // texture atlas，隐藏实例挂着 WebGL 时容易「一个花屏全家花屏」。
      // 仅在 layout 可见时 setActive(true)。
      webglSession = createTerminalWebglSession(terminal, {
        isCurrent: () => !isDisposed && terminalRef.current === terminal,
      });
      fitAddon.fit();
    } catch (error) {
      const message = getCommandErrorMessage(error, t);
      const bootErrorTimer = window.setTimeout(() => {
        showStatusMessage("boot", message);
      }, 0);
      return () => {
        window.clearTimeout(bootErrorTimer);
      };
    }

    terminalRef.current = terminal;
    fitAddonRef.current = fitAddon;
    const scrollNav = showScrollNav
      ? attachTerminalScrollNav(terminal, setScrollNavTarget)
      : null;
    scrollNavJumpRef.current = scrollNav
      ? (target) => scrollNav.jump(target, { disableInput })
      : null;

    const syncSize = () => {
      if (!isActiveRef.current) {
        return;
      }
      syncTerminalSurfaceSize({
        host,
        terminal,
        fitAddon,
        isStillMounted: () => terminalRef.current !== null,
        lastSentSizeRef,
        showResizeError: (message) => {
          showStatusMessage("resize", message);
        },
        resize: (rows, cols) => transportRef.current.resize(rows, cols),
        t,
      });
    };

    syncSize();

    // 串行写入 + 在途合并：连打时不并发 invoke，并把积压键合成一次 write。
    const inputWriter = createTerminalInputWriter(
      (data) => transportRef.current.write(data),
      (error) => {
        showStatusMessage("input", getCommandErrorMessage(error, t));
      },
    );
    // restore 回放期间抑制：历史中的 CSI/OSC 查询会被 xterm 应答，
    // 若写回 PTY 会在 shell 回显成乱码，并在每次切页时累积。
    let suppressPtyInput = false;
    imeFallbackSendRef.current = (data: string) => {
      if (suppressPtyInput) {
        return;
      }
      inputWriter.push(data);
    };
    const disposeData = installTerminalSurfaceDataHandler({
      disableInput,
      inputWriter,
      isSuppressed: () => suppressPtyInput,
      imeInputGuard,
      terminal,
    });
    terminal.attachCustomKeyEventHandler((event) => {
      if (isCopyShortcut(event) && terminal.hasSelection()) {
        void navigator.clipboard
          ?.writeText(terminal.getSelection())
          ?.catch(() => {
            // Ignore clipboard failures; selection remains available in xterm.
          });
        return false;
      }

      return true;
    });

    terminal.attachCustomWheelEventHandler(
      createTerminalShiftWheelScrollHandler(terminal),
    );

    statusSourceRef.current = null;

    let unlistenOutput: (() => void) | null = null;

    // Tauri 默认拦截 HTML5 drop（dragDropEnabled:true），xterm 容器收不到浏览器
    // drop 事件；改监听原生 webview 拖拽事件，落点命中终端宿主时把文件路径写入
    // stdin —— 对齐 iTerm2 / Warp 拖入文件「插入路径」，使 Codex / Claude Code
    // 输入框能接收拖入文件。
    const disposeDragDrop = attachTerminalDragDrop({
      host,
      isDisposed: () => isDisposed,
      shouldSuppressInput: () => suppressPtyInput,
      onDropText: (text) => inputWriter.push(text),
    });

    const pipelineTransport: TerminalTransport = {
      readSnapshot: (maxBytes) => transportRef.current.readSnapshot(maxBytes),
      resize: (rows, cols) => transportRef.current.resize(rows, cols),
      restore: (sinceSequence) => transportRef.current.restore(sinceSequence),
      setLiveSubscription: (active) =>
        transportRef.current.setLiveSubscription(active),
      subscribeOutput: (handler) =>
        transportRef.current.subscribeOutput(handler),
      write: (data) => transportRef.current.write(data),
    };

    const viewStateWriter = createTerminalViewStateWriter(resolvedViewStateKey);
    const pipeline = new TerminalLivePipeline(
      pipelineTransport,
      createTerminalSurfaceLiveHandlers({
        clearStatusMessage,
        onReturnScrollApplied: consumeConfirmReturnScroll,
        setInputSuppressed: (suppressed) => {
          suppressPtyInput = suppressed;
        },
        showStatusMessage,
        t,
        terminal,
        transportKey,
        viewStateKey: resolvedViewStateKey,
        writer: viewStateWriter,
      }),
      {
        readTurnRunning: () => scrollToBottomOnReturnRef.current,
      },
    );

    const refreshStatus = async () => {
      try {
        const result = await transportRef.current.readSnapshot(
          TERMINAL_STATUS_MAX_BYTES,
        );
        if (isDisposed) {
          return;
        }

        if (!result.isActive) {
          showStatusMessage(
            "inactive",
            "Session terminal is no longer active. Showing the saved session output.",
          );
          return;
        }

        if (statusSourceRef.current === "poll") {
          clearStatusMessage("poll");
        }
      } catch (error) {
        if (!isDisposed) {
          showStatusMessage("poll", getCommandErrorMessage(error, t));
        }
      }
    };

    // 仅可见终端保留 2s 快照轮询：隐藏即停表，重新可见由 refreshLiveVisibility 重启。
    const statusPoll = createTerminalStatusPoll(TERMINAL_STATUS_POLL_MS, () => {
      void refreshStatus();
    });

    const visibility = attachTerminalVisibilityAndReturnScroll({
      host,
      terminal,
      pipeline,
      viewStateKey: resolvedViewStateKey,
      writer: viewStateWriter,
      webglSession,
      statusPoll,
      isDisposed: () => isDisposed,
      isActiveRef,
      isWindowFocusedRef,
      scrollToBottomOnReturnRef,
      syncSize,
    });
    returnScrollControllerRef.current = visibility.controller;

    const startTerminal = async () => {
      try {
        unlistenOutput = await transportRef.current.subscribeOutput((event) => {
          pipeline.handleOutput(event);
        });
        if (isDisposed) {
          unlistenOutput();
          unlistenOutput = null;
          return;
        }
      } catch (error) {
        if (!isDisposed) {
          setStatusMessage(getCommandErrorMessage(error, t));
        }
        return;
      }

      visibility.markOutputSubscribed();
      await visibility.refreshLiveVisibility();
      if (visibility.isTerminalVisible()) {
        await refreshStatus();
      }
      statusPoll.sync(visibility.isTerminalVisible());
    };

    void startTerminal();

    return () => {
      isDisposed = true;
      scrollNav?.dispose();
      scrollNavJumpRef.current = null;
      visibility.dispose();
      if (returnScrollControllerRef.current === visibility.controller) {
        returnScrollControllerRef.current = null;
      }
      pipeline.dispose();
      inputWriter.dispose();
      unlistenOutput?.();
      disposeDragDrop();
      statusPoll.dispose();
      disposeData.dispose();
      imeInputGuard?.dispose();
      webglSession?.dispose();
      terminal.dispose();
      terminalRef.current = null;
      fitAddonRef.current = null;
      statusSourceRef.current = null;
    };
  }, [
    canBootXterm,
    consumeConfirmReturnScroll,
    disableInput,
    isActiveRef,
    isWindowFocusedRef,
    resolvedViewStateKey,
    returnScrollControllerRef,
    scrollToBottomOnReturnRef,
    showScrollNav,
    t,
    transportKey,
  ]);

  return (
    <div className={shellClassName}>
      {statusMessage ? (
        <p className="terminal-surface-shell__status" role="status">
          {statusMessage}
        </p>
      ) : null}
      <div ref={hostRef} aria-label={ariaLabel} className={terminalClassName} />
      <TerminalScrollNavButton
        navTarget={showScrollNav ? scrollNavTarget : "hidden"}
        onJump={(target) => scrollNavJumpRef.current?.(target)}
      />
      {!canBootXterm ? (
        <p className="terminal-surface-shell__status" role="status">
          Terminal preview is unavailable in this environment. Runtime PTY/xterm
          behavior is verified in the desktop app.
        </p>
      ) : null}
    </div>
  );
});
