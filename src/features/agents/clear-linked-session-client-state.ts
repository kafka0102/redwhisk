import {
  agentTuiTerminalViewKey,
  clearTerminalViewState,
} from "../../shared/terminal/terminal-view-state";
import { clearComposerDraft } from "./composer/use-agent-composer";
import { clearMessageStreamReturnState } from "./message-stream/message-stream-return-state";
import { clearArchiveReviewScrollState } from "./session-pane/archive-review-scroll-state";
import { clearSessionWorkspaceCache } from "./session-workspace/use-session-workspace-cache";

export interface ClearLinkedSessionClientStateOptions {
  projectId: number;
  sessionId: number;
  clearToolTabsForSession: (sessionId: number) => void;
  clearSubagentsForSession: (sessionId: number) => void;
  removeCachedSession: (sessionId: number) => void;
  clearShellTerminalsForSession?: (sessionId: number) => void;
}

/**
 * 集中清理关联 Issue 会话在前端的全部 8 项本地缓存及可选 shell 终端状态，
 * 供删除关联 Issue 与退回待办两条路径共用。
 */
export function clearLinkedSessionClientState({
  projectId,
  sessionId,
  clearToolTabsForSession,
  clearSubagentsForSession,
  removeCachedSession,
  clearShellTerminalsForSession,
}: ClearLinkedSessionClientStateOptions): void {
  clearComposerDraft(sessionId);
  clearToolTabsForSession(sessionId);
  clearSubagentsForSession(sessionId);
  clearSessionWorkspaceCache(sessionId);
  clearMessageStreamReturnState(sessionId);
  clearArchiveReviewScrollState(sessionId);
  clearTerminalViewState(agentTuiTerminalViewKey(projectId, sessionId));
  removeCachedSession(sessionId);
  clearShellTerminalsForSession?.(sessionId);
}
