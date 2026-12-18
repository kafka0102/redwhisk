import { useEffect, useRef, useState } from "react";

import { useWindowFocus } from "../../../shared/window/use-window-focus";
import {
  ACTIVE_FILE_REFRESH_INTERVAL_MS,
  buildActiveFileSignature,
  isTransientWorkspaceCapacityError,
} from "../../../shared/workspace/use-active-file-refresh";
import { registerWorkspaceCacheCleaner } from "../../../shared/workspace/workspace-cache-invalidation";
import { statProjectWorktreeFile } from "../../../shared/workspace/workspace-commands";
import type { SessionCacheUpdater } from "./session-workspace-cache-types";
import { readProjectWorktreeDiff } from "./session-workspace-commands";
import {
  isSingleFileChangeTab,
  type SessionWorkspaceSingleFileChangeTab,
} from "./session-workspace-types";

/** 侧栏已加载的未提交变更列表中该路径的存在性辅助信号。 */
export type SessionChangePresence = "unknown" | "present" | "absent";

/** 文件在磁盘上不存在时记录的哨兵签名，区分尚未建立基线的 `null`。 */
const MISSING_DISK_SIGNATURE = "missing";

export interface UseSessionActiveChangeRefreshOptions {
  projectId: number;
  sessionId: number | null;
  /** 当前激活的未提交单文件变更 Tab；非未提交单文件变更时传 null。 */
  changeTab: SessionWorkspaceSingleFileChangeTab | null;
  enabled: boolean;
  /** 侧栏已加载变更列表的辅助信号，用于识别磁盘 mtime 未变但已 commit 的情况。 */
  changesPresence: SessionChangePresence;
  updateSessionCache: SessionCacheUpdater;
  resolveErrorMessage: (error: unknown) => string;
}

interface SessionChangeRefreshState {
  /** 最近一次已落地的磁盘签名（`size:mtime` 或 `"missing"`）；`null` 表示尚未建立基线。 */
  diskSignature: string | null;
  /** 最近一次检测观测到的侧栏变更列表存在性。 */
  changesPresence: SessionChangePresence;
  /** 最近一次 diff 读取是否落入非临时错误态（如文件不再有未提交变更）。 */
  hasError: boolean;
  /** 最近一次检测完成时间；`null` 表示尚未检测过。 */
  lastCheckedAt: number | null;
}

const refreshStateByKey = new Map<string, SessionChangeRefreshState>();
const inFlightByKey = new Map<string, Promise<void>>();

function buildStateKey(
  projectId: number,
  sessionId: number,
  filePath: string,
): string {
  return JSON.stringify([projectId, sessionId, filePath]);
}

function getRefreshState(key: string): SessionChangeRefreshState {
  const existing = refreshStateByKey.get(key);
  if (existing) {
    return existing;
  }
  const state: SessionChangeRefreshState = {
    diskSignature: null,
    changesPresence: "unknown",
    hasError: false,
    lastCheckedAt: null,
  };
  refreshStateByKey.set(key, state);
  return state;
}

/** 仅供测试隔离：清空跨实例共享的未提交变更检测基线与在途登记。 */
export function resetSessionChangeRefreshStateForTests(): void {
  refreshStateByKey.clear();
  inFlightByKey.clear();
}

function deleteMatchingRefreshState(
  predicate: (projectId: number, sessionId: number) => boolean,
): void {
  for (const key of [...refreshStateByKey.keys()]) {
    const [entryProjectId, entrySessionId] = JSON.parse(key) as [
      number,
      number,
      string,
    ];
    if (predicate(entryProjectId, entrySessionId)) {
      refreshStateByKey.delete(key);
    }
  }
  for (const key of [...inFlightByKey.keys()]) {
    const [entryProjectId, entrySessionId] = JSON.parse(key) as [
      number,
      number,
      string,
    ];
    if (predicate(entryProjectId, entrySessionId)) {
      inFlightByKey.delete(key);
    }
  }
}

/** 清理指定项目下全部 session 的单文件变更刷新状态与在途登记。 */
export function clearSessionChangeRefreshStateForProject(
  projectId: number,
): void {
  deleteMatchingRefreshState((entryProjectId) => entryProjectId === projectId);
}

/** 清理指定 session 的单文件变更刷新状态与在途登记。 */
export function clearSessionChangeRefreshStateForSession(
  sessionId: number,
): void {
  deleteMatchingRefreshState(
    (_entryProjectId, entrySessionId) => entrySessionId === sessionId,
  );
}

registerWorkspaceCacheCleaner({
  clearProject: clearSessionChangeRefreshStateForProject,
});

function isDocumentVisible(): boolean {
  return (
    typeof document === "undefined" || document.visibilityState === "visible"
  );
}

/**
 * Session 未提交单文件变更（`SessionChangeDiff`）的 3 秒静默自动刷新：
 * - 门控：工作区可见、当前停留在 `changes` Tab、打开的是未提交单文件变更、
 *   文档可见且窗口聚焦；不依赖右侧栏展开状态。
 * - 检测：按 3000ms 调用 `statProjectWorktreeFile({ projectId, sessionId, filePath })`，
 *   结合侧栏已加载变更列表辅助信号判定是否需要重读 `readProjectWorktreeDiff`。
 * - 静默：更新 `changeTab.diff` 全程保持 `isLoading: false`，签名未变不替换引用。
 * - 在途失活保护：切走 Tab / 隐藏 / 失焦 / 卸载后不提交新签名、不落地旧响应，
 *   恢复可见后重新检测并交付最新 diff。
 */
export function useSessionActiveChangeRefresh({
  projectId,
  sessionId,
  changeTab,
  enabled,
  changesPresence,
  updateSessionCache,
  resolveErrorMessage,
}: UseSessionActiveChangeRefreshOptions): void {
  const [isDocumentVisibleState, setIsDocumentVisibleState] =
    useState(isDocumentVisible);
  const isWindowFocused = useWindowFocus();
  const latestRef = useRef({
    changesPresence,
    updateSessionCache,
    resolveErrorMessage,
  });

  useEffect(() => {
    latestRef.current = {
      changesPresence,
      updateSessionCache,
      resolveErrorMessage,
    };
  }, [changesPresence, updateSessionCache, resolveErrorMessage]);

  useEffect(() => {
    if (typeof document === "undefined") {
      return;
    }
    const handleVisibilityChange = () => {
      setIsDocumentVisibleState(document.visibilityState === "visible");
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, []);

  const filePath =
    changeTab != null && changeTab.commitHash == null
      ? changeTab.filePath
      : null;
  const stateKey =
    sessionId != null && filePath != null
      ? buildStateKey(projectId, sessionId, filePath)
      : null;
  const isActive =
    enabled &&
    isDocumentVisibleState &&
    isWindowFocused &&
    sessionId != null &&
    stateKey != null &&
    filePath != null;

  useEffect(() => {
    if (
      !isActive ||
      sessionId == null ||
      stateKey == null ||
      filePath == null
    ) {
      return;
    }

    const state = getRefreshState(stateKey);
    let isDisposed = false;
    let timerId: number | null = null;

    const clearTimer = () => {
      if (timerId != null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
    };

    const scheduleNextCheck = () => {
      if (isDisposed) {
        return;
      }
      clearTimer();
      const delay =
        state.lastCheckedAt == null
          ? 0
          : Math.max(
              0,
              ACTIVE_FILE_REFRESH_INTERVAL_MS -
                (Date.now() - state.lastCheckedAt),
            );
      if (delay === 0) {
        void check();
        return;
      }
      timerId = window.setTimeout(() => {
        timerId = null;
        void check();
      }, delay);
    };

    const isCheckValid = (): boolean =>
      !isDisposed && refreshStateByKey.get(stateKey) === state;

    const performCheck = async (): Promise<void> => {
      let diskSignature: string;
      try {
        const stat = await statProjectWorktreeFile({
          projectId,
          sessionId,
          filePath,
        });
        diskSignature = buildActiveFileSignature(
          stat.sizeBytes,
          stat.modifiedAt,
        );
      } catch (error) {
        if (isTransientWorkspaceCapacityError(error)) {
          if (isCheckValid()) {
            state.lastCheckedAt = Date.now();
          }
          return;
        }
        diskSignature = MISSING_DISK_SIGNATURE;
      }

      const currentChangesPresence = latestRef.current.changesPresence;

      // 首轮检测只建立磁盘与存在性基线，不重复调用 readProjectWorktreeDiff（首次打开已由 openChange 加载）。
      if (state.diskSignature == null) {
        if (!isCheckValid()) {
          return;
        }
        state.diskSignature = diskSignature;
        state.changesPresence = currentChangesPresence;
        state.lastCheckedAt = Date.now();
        return;
      }

      const shouldReadDiff =
        diskSignature !== state.diskSignature ||
        (state.changesPresence !== "absent" &&
          currentChangesPresence === "absent") ||
        (state.hasError && currentChangesPresence === "present");

      if (!shouldReadDiff) {
        if (isCheckValid()) {
          state.changesPresence = currentChangesPresence;
          state.lastCheckedAt = Date.now();
        }
        return;
      }

      if (!isCheckValid()) {
        return;
      }

      try {
        const diff = await readProjectWorktreeDiff({
          projectId,
          sessionId,
          filePath,
        });
        // 请求在途期间若已失活（切 Tab / 隐藏 / 失焦 / 卸载 / 缓存清理），不提交新签名也不交付旧响应，
        // 保证恢复可见后重新检测并交付最新 diff。
        if (!isCheckValid()) {
          return;
        }
        state.diskSignature = diskSignature;
        state.changesPresence = currentChangesPresence;
        state.hasError = false;
        state.lastCheckedAt = Date.now();
        latestRef.current.updateSessionCache(sessionId, (cache) => {
          if (
            !isSingleFileChangeTab(cache.changeTab) ||
            cache.changeTab.filePath !== filePath ||
            cache.changeTab.commitHash != null
          ) {
            return cache;
          }
          return {
            ...cache,
            changeTab: {
              ...cache.changeTab,
              diff,
              errorMessage: null,
              isLoading: false,
            },
          };
        });
      } catch (error) {
        if (!isCheckValid()) {
          return;
        }
        if (isTransientWorkspaceCapacityError(error)) {
          state.lastCheckedAt = Date.now();
          return;
        }
        state.diskSignature = diskSignature;
        state.changesPresence = currentChangesPresence;
        state.hasError = true;
        state.lastCheckedAt = Date.now();
        const errorMessage = latestRef.current.resolveErrorMessage(error);
        latestRef.current.updateSessionCache(sessionId, (cache) => {
          if (
            !isSingleFileChangeTab(cache.changeTab) ||
            cache.changeTab.filePath !== filePath ||
            cache.changeTab.commitHash != null
          ) {
            return cache;
          }
          return {
            ...cache,
            changeTab: {
              ...cache.changeTab,
              diff: null,
              errorMessage,
              isLoading: false,
            },
          };
        });
      }
    };

    const check = async (): Promise<void> => {
      if (isDisposed) {
        return;
      }
      const inFlight = inFlightByKey.get(stateKey);
      if (inFlight) {
        await inFlight;
        if (!isDisposed) {
          scheduleNextCheck();
        }
        return;
      }

      const task = performCheck();
      inFlightByKey.set(stateKey, task);
      try {
        await task;
      } finally {
        if (inFlightByKey.get(stateKey) === task) {
          inFlightByKey.delete(stateKey);
        }
        if (isCheckValid()) {
          scheduleNextCheck();
        }
      }
    };

    scheduleNextCheck();

    return () => {
      isDisposed = true;
      clearTimer();
    };
  }, [
    enabled,
    filePath,
    isActive,
    isDocumentVisibleState,
    isWindowFocused,
    projectId,
    sessionId,
    stateKey,
  ]);
}

export {
  createWorkspacePathOpeners,
  openWorkspaceChangePathTab,
  type OpenWorkspaceChangePathTabOptions,
} from "./session-workspace-change-path-tab";
