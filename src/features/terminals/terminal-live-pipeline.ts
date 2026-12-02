import type { TerminalOutputChunk, TerminalTransport } from "./terminal-types";

export type TerminalLivePhase = "idle" | "catchingUp" | "live";

// Codex/Claude TUI 一帧就可能数十 KB；过小会导致 catch-up 只剩半屏，
// 且旧实现若在 CSI 中间截断会短暂乱码。后端现已安全截断，这里保留更大 tail。
const TERMINAL_HISTORY_MAX_BYTES = 2 * 1024 * 1024;
const TERMINAL_PENDING_OUTPUT_MAX_BYTES = 64 * 1024;

export interface WriteTerminalHistoryMeta {
  /** restore 对齐后的 live sequence 头。用于判断隐藏期间是否有新输出。 */
  restoreSequence: number;
  /**
   * 终端实例已有有效 buffer 时为 true。
   * catch-up 不得 reset：Codex 等 in-place TUI 的 log tail 往往只剩 CUP 补丁，
   * reset 后再灌会留下近乎空白的一屏。
   */
  preserveBuffer?: boolean;
  /**
   * 未设置：按序号决定是否滚到底（项目终端）。
   * true：切回滚到底。false：停在离开前的 viewport。
   */
  scrollToBottom?: boolean;
}

export interface TerminalLivePipelineCallbacks {
  writeBytes: (bytes: Uint8Array) => void;
  writeHistory: (
    text: string,
    meta: WriteTerminalHistoryMeta,
  ) => void | Promise<void>;
  /** 保活切回拿到精确字节增量时调用，保留现有 buffer 原样写入 Uint8Array。 */
  writeDelta?: (
    bytes: Uint8Array,
    meta: WriteTerminalHistoryMeta,
  ) => void | Promise<void>;
  onRestoreError: (error: unknown) => void;
  onInactive: () => void;
  onLiveReady: () => void;
  onPendingDropped: () => void;
  /** 跳过整段回放时，对齐返回视口。 */
  reconcileReturnViewport?: (meta: {
    restoreSequence: number;
    scrollToBottom?: boolean;
  }) => void;
  /** 跳过整段回放且未提供 reconcileReturnViewport 时的兼容回落。 */
  scrollToBottom?: () => void;
}

export interface TerminalLivePipelineOptions {
  /** 构造时的 Turn 状态。项目终端不传。 */
  isTurnRunning?: boolean;
  /** 每次切回时读取。Agent 表面用它跟上后来的 Turn 变化，且不在可见期间改视口。 */
  readTurnRunning?: () => boolean | undefined;
}

/**
 * 终端 live 输出状态机：
 * - idle：不可见，不写 xterm，不依赖 IPC 队列
 * - catchingUp：已订阅后端，live 只入队，禁止写 xterm
 * - live：log 回放与 sequence 对齐完成后，rAF 合并写入
 */
export class TerminalLivePipeline {
  private phase: TerminalLivePhase = "idle";
  private latestSequence = 0;
  private hasLoadedHistory = false;
  private disposed = false;
  private generation = 0;
  private readonly pendingEvents: TerminalOutputChunk[] = [];
  private pendingBytes = 0;
  private rafId: number | null = null;
  private readonly rafChunks: Uint8Array[] = [];
  private rafBytes = 0;
  /** 已进入 rAF 缓冲但尚未写进 xterm 的最大 sequence；flush 后再提交给 latestSequence。 */
  private rafMaxSequence = 0;
  private readonly readTurnRunning: () => boolean | undefined;

  constructor(
    private readonly transport: TerminalTransport,
    private readonly callbacks: TerminalLivePipelineCallbacks,
    options?: TerminalLivePipelineOptions,
  ) {
    this.readTurnRunning =
      options?.readTurnRunning ?? (() => options?.isTurnRunning);
  }

  getPhase(): TerminalLivePhase {
    return this.phase;
  }

  getLatestSequence(): number {
    return this.latestSequence;
  }

  hasLoaded(): boolean {
    return this.hasLoadedHistory;
  }

  handleOutput(event: TerminalOutputChunk): void {
    if (this.disposed) {
      return;
    }

    if (this.phase === "idle") {
      // 全局 event 在无本实例订阅时仍可能到达（其它窗口订阅同一 session）。
      // 本实例不可见时丢弃；再次可见走 log catch-up。
      return;
    }

    if (this.phase === "catchingUp") {
      this.enqueue(event);
      return;
    }

    this.writeLiveEvent(event);
  }

  async becomeVisible(): Promise<void> {
    if (this.disposed || this.phase !== "idle") {
      return;
    }

    this.phase = "catchingUp";
    const generation = ++this.generation;
    // 隐藏期间若 sequence 未前进，xterm 缓冲区仍有效；跳过整段 log 回放。
    // sequence 前进时若实例还在（keep-alive）：
    // 1. 优先按 sinceSequence 从后端恢复环取精确字节增量（deltaBase64）原样追加；
    // 2. 增量断档或会话已退出时回退磁盘 readSnapshot：完整未截断文件（isTruncated===false）
    //    走 reset+全量重放避免主屏 TUI 重复叠加，已截断长尾保留 buffer 追加。
    const previousSequence = this.latestSequence;
    const hasExistingBuffer = this.hasLoadedHistory || previousSequence > 0;
    const requestedSinceSequence =
      hasExistingBuffer && previousSequence > 0 ? previousSequence : undefined;

    try {
      await this.transport.setLiveSubscription(true);
      if (!this.isCurrentGeneration(generation)) {
        return;
      }

      const restoreResult = await this.transport.restore(
        requestedSinceSequence,
      );
      if (!this.isCurrentGeneration(generation)) {
        return;
      }

      const turnRunning = this.readTurnRunning();
      const sequenceUnchanged =
        hasExistingBuffer && restoreResult.sequence === previousSequence;
      const decodedDelta =
        !sequenceUnchanged &&
        hasExistingBuffer &&
        restoreResult.isActive &&
        restoreResult.deltaBase64 !== undefined
          ? decodeBase64ToUint8Array(restoreResult.deltaBase64)
          : null;

      if (sequenceUnchanged) {
        this.latestSequence = restoreResult.sequence;
        this.reconcileSkippedRewriteViewport(
          restoreResult.sequence,
          turnRunning,
        );
      } else if (decodedDelta !== null) {
        if (decodedDelta.length > 0) {
          const deltaMeta: WriteTerminalHistoryMeta = {
            restoreSequence: restoreResult.sequence,
            preserveBuffer: true,
            scrollToBottom: turnRunning,
          };
          if (this.callbacks.writeDelta) {
            await this.callbacks.writeDelta(decodedDelta, deltaMeta);
          } else {
            await this.callbacks.writeHistory(
              new TextDecoder().decode(decodedDelta),
              deltaMeta,
            );
          }
          if (!this.isCurrentGeneration(generation)) {
            return;
          }
        } else {
          this.reconcileSkippedRewriteViewport(
            restoreResult.sequence,
            turnRunning,
          );
        }
        this.hasLoadedHistory = true;
        this.latestSequence = restoreResult.sequence;
      } else {
        const snapshotResult = await this.transport.readSnapshot(
          TERMINAL_HISTORY_MAX_BYTES,
        );
        if (!this.isCurrentGeneration(generation)) {
          return;
        }

        const preserveBuffer =
          hasExistingBuffer && snapshotResult.isTruncated !== false;
        if (snapshotResult.snapshot) {
          await this.callbacks.writeHistory(snapshotResult.snapshot, {
            restoreSequence: restoreResult.sequence,
            preserveBuffer,
            scrollToBottom: turnRunning,
          });
          if (!this.isCurrentGeneration(generation)) {
            return;
          }
        }
        this.hasLoadedHistory = true;
        this.latestSequence = restoreResult.sequence;
      }

      if (!restoreResult.isActive) {
        this.clearPendingEvents();
        this.phase = "idle";
        this.callbacks.onInactive();
        await this.safeSetLiveSubscription(false);
        return;
      }

      // 历史一律从增量或磁盘 log 回放；restore.isComplete 只表示内存缓冲是否自 session
      // 起点完整，不影响可见内容与 live sequence 对齐，故不向用户展示噪音提示。
      // view 未变时也走 onLiveReady：用于 WebGL 在 display:none 后强制重绘。
      this.callbacks.onLiveReady();
      this.phase = "live";
      this.flushPendingEvents();
    } catch (error) {
      if (!this.isCurrentGeneration(generation)) {
        return;
      }
      this.callbacks.onRestoreError(error);
      // 失败时仍进入 live，避免永久卡在 catchingUp；已入队事件按 sequence 过滤后写出。
      this.phase = "live";
      this.flushPendingEvents();
    }
  }

  async becomeHidden(): Promise<void> {
    if (this.disposed) {
      return;
    }

    const wasSubscribed = this.phase !== "idle";
    this.phase = "idle";
    this.generation += 1;
    this.clearPendingEvents();
    this.clearRafBuffer();
    if (wasSubscribed) {
      await this.safeSetLiveSubscription(false);
    }
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.generation += 1;
    const wasSubscribed = this.phase !== "idle";
    this.phase = "idle";
    this.clearPendingEvents();
    this.clearRafBuffer();
    if (wasSubscribed) {
      void this.safeSetLiveSubscription(false);
    }
  }

  private writeLiveEvent(event: TerminalOutputChunk): void {
    const committedOrQueued = Math.max(
      this.latestSequence,
      this.rafMaxSequence,
    );
    if (event.sequence <= committedOrQueued) {
      return;
    }

    const bytes = decodeBase64ToUint8Array(event.data);
    if (!bytes) {
      return;
    }

    if (bytes.length === 0) {
      if (this.rafId === null) {
        this.latestSequence = Math.max(this.latestSequence, event.sequence);
      } else {
        this.rafMaxSequence = event.sequence;
      }
      return;
    }

    this.rafMaxSequence = event.sequence;
    this.scheduleRafWrite(bytes);
  }

  private enqueue(event: TerminalOutputChunk): void {
    this.pendingEvents.push(event);
    this.pendingBytes += estimateBase64DecodedLength(event.data);

    while (
      this.pendingBytes > TERMINAL_PENDING_OUTPUT_MAX_BYTES &&
      this.pendingEvents.length > 0
    ) {
      const dropped = this.pendingEvents.shift();
      if (!dropped) {
        break;
      }
      this.pendingBytes = Math.max(
        0,
        this.pendingBytes - estimateBase64DecodedLength(dropped.data),
      );
      this.callbacks.onPendingDropped();
    }
  }

  private flushPendingEvents(): void {
    for (const event of this.pendingEvents.splice(0)) {
      this.pendingBytes = Math.max(
        0,
        this.pendingBytes - estimateBase64DecodedLength(event.data),
      );
      this.writeLiveEvent(event);
    }
    this.pendingBytes = 0;
  }

  private clearPendingEvents(): void {
    this.pendingEvents.length = 0;
    this.pendingBytes = 0;
  }

  private scheduleRafWrite(bytes: Uint8Array): void {
    if (bytes.length === 0) {
      return;
    }
    this.rafChunks.push(bytes);
    this.rafBytes += bytes.length;
    if (this.rafId === null && typeof window !== "undefined") {
      let flushedSynchronously = false;
      const id = window.requestAnimationFrame(() => {
        flushedSynchronously = true;
        this.flushRafWrites();
      });
      if (!flushedSynchronously) {
        this.rafId = id;
      }
    }
  }

  private flushRafWrites(): void {
    this.rafId = null;
    if (this.disposed || this.phase !== "live" || this.rafChunks.length === 0) {
      this.rafChunks.length = 0;
      this.rafBytes = 0;
      this.rafMaxSequence = 0;
      return;
    }

    const merged = new Uint8Array(this.rafBytes);
    let offset = 0;
    for (const chunk of this.rafChunks) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }
    this.rafChunks.length = 0;
    this.rafBytes = 0;
    this.latestSequence = Math.max(this.latestSequence, this.rafMaxSequence);
    this.rafMaxSequence = 0;
    this.callbacks.writeBytes(merged);
  }

  private clearRafBuffer(): void {
    if (this.rafId !== null && typeof window !== "undefined") {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.rafChunks.length = 0;
    this.rafBytes = 0;
    this.rafMaxSequence = 0;
  }

  private isCurrentGeneration(generation: number): boolean {
    return !this.disposed && this.generation === generation;
  }

  private reconcileSkippedRewriteViewport(
    restoreSequence: number,
    scrollToBottom: boolean | undefined,
  ): void {
    if (this.callbacks.reconcileReturnViewport) {
      this.callbacks.reconcileReturnViewport({
        restoreSequence,
        scrollToBottom,
      });
      return;
    }
    if (scrollToBottom === true) {
      this.callbacks.scrollToBottom?.();
    }
  }

  private async safeSetLiveSubscription(active: boolean): Promise<void> {
    try {
      await this.transport.setLiveSubscription(active);
    } catch {
      // 订阅失败不拆毁 surface。
    }
  }
}

export function decodeBase64ToUint8Array(data: string): Uint8Array | null {
  try {
    const binary = atob(data);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch {
    return null;
  }
}

export function estimateBase64DecodedLength(data: string): number {
  if (data.length === 0) {
    return 0;
  }
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((data.length * 3) / 4) - padding);
}

export function encodeBytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index] ?? 0);
  }
  return btoa(binary);
}
