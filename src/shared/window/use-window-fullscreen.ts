import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState } from "react";

/**
 * macOS 原生退出全屏动画结束（`windowDidExitFullScreen:`）后 tao 才清理
 * `shared_state.fullscreen`；在 resize 触发后安排一次延迟复核以接住最终稳态。
 */
export const FULLSCREEN_TRANSITION_RECHECK_MS = 450;

/**
 * 监听当前 Tauri 窗口是否处于 OS 原生全屏状态。
 *
 * 非 Tauri 环境或查询失败时回退 `false`（按常规带红黄绿灯窗口布局）。
 */
export function useWindowFullscreen(): boolean {
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    let isDisposed = false;
    let requestSeq = 0;
    let unlistenResize: (() => void) | undefined;
    let recheckTimerId: number | undefined;

    const syncFullscreen = () => {
      if (isDisposed) {
        return;
      }
      requestSeq += 1;
      const seq = requestSeq;

      try {
        void getCurrentWindow()
          .isFullscreen()
          .then((next) => {
            if (!isDisposed && seq === requestSeq) {
              setIsFullscreen(Boolean(next));
            }
          })
          .catch(() => {});
      } catch {
        // 非窗口环境（测试 / 浏览器预览）：保持非全屏布局。
      }
    };

    const scheduleSync = () => {
      syncFullscreen();
      if (recheckTimerId !== undefined) {
        window.clearTimeout(recheckTimerId);
      }
      recheckTimerId = window.setTimeout(
        syncFullscreen,
        FULLSCREEN_TRANSITION_RECHECK_MS,
      );
    };

    syncFullscreen();
    window.addEventListener("resize", scheduleSync);

    try {
      void getCurrentWindow()
        .onResized(scheduleSync)
        .then((nextUnlisten) => {
          if (isDisposed) {
            nextUnlisten();
            return;
          }
          unlistenResize = nextUnlisten;
        })
        .catch(() => {});
    } catch {
      // 非窗口环境（测试 / 浏览器预览）：忽略 Tauri 事件监听。
    }

    return () => {
      isDisposed = true;
      if (recheckTimerId !== undefined) {
        window.clearTimeout(recheckTimerId);
      }
      window.removeEventListener("resize", scheduleSync);
      unlistenResize?.();
    };
  }, []);

  return isFullscreen;
}
