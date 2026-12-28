import type { MutableRefObject } from "react";

import { clearLinkedSessionClientState } from "./clear-linked-session-client-state";
import { deleteCachedSessionStatesForSession } from "./message-stream/message-stream-cache";

export interface CleanupAndCloseCompletedSessionViewInput {
  projectId: number;
  completedSessionId: number;
  currentSessionIdRef: MutableRefObject<number | null>;
  clearShellTerminalsForSession: (sessionId: number) => void;
  clearToolTabsForSession: (sessionId: number) => void;
  clearSubagentsForSession: (sessionId: number) => void;
  removeCachedSession: (sessionId: number) => void;
  onSelectSession?: (sessionId: number | null) => void;
}

/**
 * 会话完成后的统一清理与关闭视图收口：
 * 复用 `clearLinkedSessionClientState` 清理壳终端、工具 Tab、子代理、DOM 保活、
 * 滚动与工作区等本地缓存，并清除该会话的主视图与全部 Subagent Tab 消息流缓存；
 * 仅当当前仍选中该会话时取消选中回到空态，防止等待完成期间误关新切换的会话。
 */
export function cleanupAndCloseCompletedSessionView({
  projectId,
  completedSessionId,
  currentSessionIdRef,
  clearShellTerminalsForSession,
  clearToolTabsForSession,
  clearSubagentsForSession,
  removeCachedSession,
  onSelectSession,
}: CleanupAndCloseCompletedSessionViewInput): void {
  clearLinkedSessionClientState({
    projectId,
    sessionId: completedSessionId,
    clearShellTerminalsForSession,
    clearToolTabsForSession,
    clearSubagentsForSession,
    removeCachedSession,
  });
  deleteCachedSessionStatesForSession(projectId, completedSessionId);
  if (currentSessionIdRef.current === completedSessionId) {
    onSelectSession?.(null);
  }
}
