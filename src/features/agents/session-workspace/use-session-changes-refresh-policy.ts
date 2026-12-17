import { useSyncExternalStore } from "react";

import type { SessionSidePanelTab } from "./session-workspace-types";

/** 抽屉停留在未提交变更或文件树 Tab 时的未提交变更轮询间隔（2s）。 */
export const CHANGES_PANEL_POLL_INTERVAL_MS = 2_000;
/** 抽屉关闭或停留在非代码变更 Tab 时的右栏徽标兜底轮询间隔（5s）。 */
export const CHANGES_BADGE_POLL_INTERVAL_MS = 5_000;

export interface UseSessionChangesRefreshPolicyInput {
  sessionId: number | null;
  isWorkspaceVisible: boolean;
  isWindowFocused: boolean;
  isSidePanelOpen: boolean;
  sidePanelTab: SessionSidePanelTab;
  committedChangesExpanded: boolean;
  isChangesUnavailable: boolean;
}

export interface SessionChangesRefreshPolicy {
  /** 允许刷新未提交变更时的有效会话 ID；不可刷新时为 null。 */
  changesRefreshSessionId: number | null;
  /** 未提交变更轮询间隔：交互看面板时 2s，后台仅维系右栏徽标时 5s。 */
  changesPollIntervalMs: number;
  /** 允许刷新已提交历史时的有效会话 ID；未展开或非 changes tab 时为 null。 */
  commitHistoryRefreshSessionId: number | null;
  /** 是否允许轮询文件树。 */
  isFileTreeRefreshActive: boolean;
}

function getDocumentVisibilitySnapshot(): boolean {
  return document.visibilityState === "visible";
}

function getDocumentVisibilityServerSnapshot(): boolean {
  return true;
}

function subscribeDocumentVisibility(listener: () => void): () => void {
  // useSyncExternalStore 仅在客户端挂载时调用 subscribe，SSR 走 getServerSnapshot。
  document.addEventListener("visibilitychange", listener);
  return () => {
    document.removeEventListener("visibilitychange", listener);
  };
}

function useDocumentVisibility(): boolean {
  return useSyncExternalStore(
    subscribeDocumentVisibility,
    getDocumentVisibilitySnapshot,
    getDocumentVisibilityServerSnapshot,
  );
}

/**
 * 会话右侧栏未提交变更、已提交历史与文件树的统一刷新策略。
 *
 * 将「有效会话 / 窗口可见聚焦 / 面板与 Tab 态 / 仓库可访问性」收敛为单门控真源，
 * 使右栏变更徽标在抽屉关闭或停留在非代码 Tab 时以 5s + 会话事件保持更新，同时确保
 * 已提交历史与文件树仅在用户实际打开对应面板时按需轮询。
 */
export function useSessionChangesRefreshPolicy({
  sessionId,
  isWorkspaceVisible,
  isWindowFocused,
  isSidePanelOpen,
  sidePanelTab,
  committedChangesExpanded,
  isChangesUnavailable,
}: UseSessionChangesRefreshPolicyInput): SessionChangesRefreshPolicy {
  const isDocumentVisible = useDocumentVisibility();

  const validSessionId = sessionId != null && sessionId > 0 ? sessionId : null;
  const isEnvironmentActive = isDocumentVisible && isWindowFocused;
  const isChangesTarget = sidePanelTab === "changes";
  const isFilesTarget = sidePanelTab === "files";
  const isPanelInteractive =
    isSidePanelOpen && (isChangesTarget || isFilesTarget);

  const changesRefreshSessionId =
    validSessionId !== null &&
    isWorkspaceVisible &&
    isEnvironmentActive &&
    !isChangesUnavailable
      ? validSessionId
      : null;
  const changesPollIntervalMs = isPanelInteractive
    ? CHANGES_PANEL_POLL_INTERVAL_MS
    : CHANGES_BADGE_POLL_INTERVAL_MS;
  const commitHistoryRefreshSessionId =
    validSessionId !== null &&
    isEnvironmentActive &&
    isSidePanelOpen &&
    isChangesTarget &&
    committedChangesExpanded &&
    !isChangesUnavailable
      ? validSessionId
      : null;
  const isFileTreeRefreshActive =
    validSessionId !== null &&
    isEnvironmentActive &&
    isSidePanelOpen &&
    isFilesTarget;

  return {
    changesRefreshSessionId,
    changesPollIntervalMs,
    commitHistoryRefreshSessionId,
    isFileTreeRefreshActive,
  };
}
