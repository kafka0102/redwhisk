export interface TerminalVisibilityFrameSchedulerOptions {
  requestFrame?: (callback: FrameRequestCallback) => number;
  cancelFrame?: (handle: number) => void;
  onMeasureAndShow: () => boolean;
  onActivateWebgl: (options: { recreateWebgl: boolean }) => void;
}

export interface TerminalVisibilityFrameScheduler {
  scheduleVisibleRestore: (options?: { recreateWebgl?: boolean }) => void;
  isMeasurePending: () => boolean;
  isPending: () => boolean;
  cancel: () => void;
}

/**
 * 系统休眠/文档隐藏恢复（`visibilitychange`）双帧调度器：
 * - Frame 1：执行尺寸测量与可见状态切换（暂不启用 WebGL）
 * - Frame 2：确认仍可见且未取消后，启用（或按休眠恢复要求重建）WebGL
 * 普通切页恢复走 `useLayoutEffect` 同步挂载 WebGL，不使用本调度器延后。
 */
export function createTerminalVisibilityFrameScheduler({
  requestFrame = (callback) => requestAnimationFrame(callback),
  cancelFrame = (handle) => cancelAnimationFrame(handle),
  onMeasureAndShow,
  onActivateWebgl,
}: TerminalVisibilityFrameSchedulerOptions): TerminalVisibilityFrameScheduler {
  let frame1Id: number | null = null;
  let frame2Id: number | null = null;
  let pendingRecreateWebgl = false;

  const cancel = (): void => {
    if (frame1Id !== null) {
      cancelFrame(frame1Id);
      frame1Id = null;
    }
    if (frame2Id !== null) {
      cancelFrame(frame2Id);
      frame2Id = null;
    }
    pendingRecreateWebgl = false;
  };

  const scheduleVisibleRestore = (options?: {
    recreateWebgl?: boolean;
  }): void => {
    const nextRecreateWebgl =
      pendingRecreateWebgl || options?.recreateWebgl === true;
    cancel();
    pendingRecreateWebgl = nextRecreateWebgl;
    frame1Id = requestFrame(() => {
      frame1Id = null;
      if (!onMeasureAndShow()) {
        pendingRecreateWebgl = false;
        return;
      }
      frame2Id = requestFrame(() => {
        frame2Id = null;
        const shouldRecreate = pendingRecreateWebgl;
        pendingRecreateWebgl = false;
        onActivateWebgl({ recreateWebgl: shouldRecreate });
      });
    });
  };

  const isMeasurePending = (): boolean => frame1Id !== null;
  const isPending = (): boolean => frame1Id !== null || frame2Id !== null;

  return { scheduleVisibleRestore, isMeasurePending, isPending, cancel };
}
