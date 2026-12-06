export interface SessionListRefreshScheduler {
  schedule: () => void;
  runImmediate: () => void;
  dispose: () => void;
}

interface CreateSessionListRefreshSchedulerOptions {
  debounceMs: number;
  onRefresh: () => Promise<void>;
}

/**
 * Session 列表后台刷新调度器：普通变更按 debounceMs 合并防抖，高优先级事件（如 session_started）
 * 取消未到期防抖并立即执行；若已有刷新在途，则记录并在完成后按最高优先级续刷一次。
 */
export function createSessionListRefreshScheduler({
  debounceMs,
  onRefresh,
}: CreateSessionListRefreshSchedulerOptions): SessionListRefreshScheduler {
  let isDisposed = false;
  let refreshTimer: number | null = null;
  let isRefreshInFlight = false;
  let hasPendingRefresh = false;
  let isPendingRefreshImmediate = false;

  async function executeRefresh(): Promise<void> {
    if (isDisposed) {
      return;
    }
    if (isRefreshInFlight) {
      hasPendingRefresh = true;
      return;
    }
    isRefreshInFlight = true;
    try {
      await onRefresh();
    } finally {
      isRefreshInFlight = false;
      if (hasPendingRefresh && !isDisposed) {
        const shouldRunImmediately = isPendingRefreshImmediate;
        hasPendingRefresh = false;
        isPendingRefreshImmediate = false;
        if (shouldRunImmediately) {
          void executeRefresh();
        } else {
          schedule();
        }
      }
    }
  }

  function schedule(): void {
    if (isDisposed || refreshTimer !== null) {
      return;
    }
    refreshTimer = window.setTimeout(() => {
      refreshTimer = null;
      void executeRefresh();
    }, debounceMs);
  }

  function runImmediate(): void {
    if (isDisposed) {
      return;
    }
    if (refreshTimer !== null) {
      window.clearTimeout(refreshTimer);
      refreshTimer = null;
    }
    if (isRefreshInFlight) {
      hasPendingRefresh = true;
      isPendingRefreshImmediate = true;
      return;
    }
    void executeRefresh();
  }

  function dispose(): void {
    isDisposed = true;
    if (refreshTimer !== null) {
      window.clearTimeout(refreshTimer);
      refreshTimer = null;
    }
  }

  return {
    schedule,
    runImmediate,
    dispose,
  };
}
