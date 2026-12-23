import type { TFunction } from "i18next";
import type { Terminal } from "@xterm/xterm";

import {
  reconcileTerminalReturnViewport,
  writeTerminalHistoryPreservingView,
} from "./terminal-history-writer";
import type {
  TerminalLivePipelineCallbacks,
  WriteTerminalHistoryMeta,
} from "./terminal-live-pipeline";
import type { TerminalViewStateWriter } from "./terminal-view-state";
import { getCommandErrorMessage } from "../../shared/commands/command-error";

export type TerminalStatusSource =
  | "boot"
  | "input"
  | "inactive"
  | "output"
  | "poll"
  | "resize"
  | "restore";

export interface TerminalSurfaceLiveHandlerDeps {
  clearStatusMessage: (source?: TerminalStatusSource) => void;
  /** 切回历史/增量/视口对齐或空快照就绪落地后通知外层消费一次性滚底意图。 */
  onReturnScrollApplied?: (meta: { scrolledToBottom: boolean }) => void;
  setInputSuppressed: (suppressed: boolean) => void;
  showStatusMessage: (source: TerminalStatusSource, message: string) => void;
  t: TFunction;
  terminal: Terminal;
  transportKey: string | number;
  viewStateKey?: string;
  writer?: TerminalViewStateWriter;
}

/** 长会话 TUI 高频重绘后，周期性重建 WebGL 字形图集，避免纹理损坏导致「看起来乱码、复制却正常」。 */
export const TERMINAL_WEBGL_ATLAS_HEAL_EVERY_BYTES = 512 * 1024;

/**
 * 强制终端可见区域按当前 buffer 重绘。
 * WebGL 在 bulk write / display:none→显示 / 系统休眠恢复 后可能保留损坏的字形纹理；
 * clearTextureAtlas 是 xterm 官方针对纹理损坏的恢复手段，再配合 refresh 拉回画面。
 */
export function healTerminalViewport(terminal: Terminal): void {
  terminal.clearTextureAtlas();
  const bottom = Math.max(0, terminal.rows - 1);
  terminal.refresh(0, bottom);
}

export function createTerminalSurfaceLiveHandlers(
  deps: TerminalSurfaceLiveHandlerDeps,
): TerminalLivePipelineCallbacks {
  let liveBytesSinceHeal = 0;
  const viewKey = deps.viewStateKey ?? String(deps.transportKey);

  const writeSnapshotOrDelta = async (
    data: string | Uint8Array,
    meta: WriteTerminalHistoryMeta,
    preserveBuffer: boolean | undefined,
  ): Promise<void> => {
    await writeTerminalHistoryPreservingView(
      deps.terminal,
      data,
      deps.setInputSuppressed,
      viewKey,
      meta.restoreSequence,
      {
        preserveBuffer,
        scrollToBottom: meta.scrollToBottom,
        writer: deps.writer,
      },
    );
    liveBytesSinceHeal = 0;
    healTerminalViewport(deps.terminal);
    deps.onReturnScrollApplied?.({
      scrolledToBottom: meta.scrollToBottom === true,
    });
  };

  return {
    writeBytes: (bytes) => {
      try {
        deps.terminal.write(bytes);
        liveBytesSinceHeal += bytes.byteLength;
        if (liveBytesSinceHeal >= TERMINAL_WEBGL_ATLAS_HEAL_EVERY_BYTES) {
          liveBytesSinceHeal = 0;
          healTerminalViewport(deps.terminal);
        }
      } catch (error) {
        deps.showStatusMessage("output", getCommandErrorMessage(error, deps.t));
      }
    },
    writeHistory: (text, meta) =>
      writeSnapshotOrDelta(text, meta, meta.preserveBuffer),
    writeDelta: (bytes, meta) => writeSnapshotOrDelta(bytes, meta, true),
    reconcileReturnViewport: (meta) => {
      reconcileTerminalReturnViewport({
        terminal: deps.terminal,
        viewKey,
        restoreSequence: meta.restoreSequence,
        scrollToBottom: meta.scrollToBottom,
        writer: deps.writer,
      });
      deps.onReturnScrollApplied?.({
        scrolledToBottom: meta.scrollToBottom === true,
      });
    },
    scrollToBottom: () => {
      deps.terminal.scrollToBottom();
    },
    onRestoreError: (error) => {
      deps.showStatusMessage("restore", getCommandErrorMessage(error, deps.t));
    },
    onInactive: () => {
      deps.clearStatusMessage("inactive");
      deps.onReturnScrollApplied?.({ scrolledToBottom: false });
    },
    onLiveReady: () => {
      // 不限定 source：切 session 后 ref 可能已被清空，但仍需去掉粘住的 restore 文案。
      deps.clearStatusMessage();
      // 跳过 rewrite 的 re-visible 路径也依赖这里把 WebGL 纹理刷回来。
      liveBytesSinceHeal = 0;
      healTerminalViewport(deps.terminal);
      deps.onReturnScrollApplied?.({ scrolledToBottom: false });
    },
    onPendingDropped: () => {
      deps.showStatusMessage(
        "restore",
        "Terminal restore is taking longer than expected. Older live output was dropped while waiting for restore.",
      );
    },
  };
}
