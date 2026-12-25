export interface TerminalVisibilityFrameSchedulerOptions {
  requestFrame?: (callback: FrameRequestCallback) => number;
  cancelFrame?: (handle: number) => void;
  onMeasureAndShow: () => boolean;
  onActivateWebgl: (options: { recreateWebgl: boolean }) => void;
}

export interface TerminalVisibilityFrameScheduler {
  scheduleVisibleRestore: (options?: { recreateWebgl?: boolean }) => void;
  cancel: () => void;
}

/**
 * 双帧终端可见恢复调度器：
 * - Frame 1：执行尺寸测量与可见状态切换（暂不启用 WebGL）
 * - Frame 2：确认仍可见且未取消后，启用（或按休眠恢复要求重建）WebGL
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

  return { scheduleVisibleRestore, cancel };
}
