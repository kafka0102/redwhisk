import {
  useCallback,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";

import type { useConfirmDialog } from "@/components/ui/use-confirm-dialog";
import { getCommandErrorMessage } from "../../shared/commands/command-error";
import type { useI18n } from "../../shared/i18n/i18n";
import {
  confirmReturnToBacklogPrompts,
  deleteIssueWorktree,
  getIssueWorktreeStatus,
  returnIssueToBacklog,
} from "../../shared/issues/issue-backlog-commands";
import { invalidateWorktreeWorkspaceCaches } from "../../shared/workspace/workspace-cache-invalidation";
import type { AgentSessionListItem } from "./agent-session-commands";
import { clearLinkedSessionClientState } from "./clear-linked-session-client-state";

type Messages = ReturnType<typeof useI18n>["messages"];
type Translate = ReturnType<typeof useI18n>["t"];
type Confirm = ReturnType<typeof useConfirmDialog>["confirm"];

export interface UseLinkedIssueBacklogReturnOptions {
  projectId: number;
  messages: Messages;
  t: Translate;
  allSessions: AgentSessionListItem[];
  setAllSessions: Dispatch<SetStateAction<AgentSessionListItem[]>>;
  refreshSessions: () => Promise<AgentSessionListItem[]>;
  selectedSession: AgentSessionListItem | null;
  currentSessionId: number | null;
  confirm: Confirm;
  showCommandErrorAlert: (error: unknown) => void;
  setIsTransitionMenuOpen: Dispatch<SetStateAction<boolean>>;
  reviewedIssueIdsRef: MutableRefObject<Set<number>>;
  completedIssueIdsRef: MutableRefObject<Set<number>>;
  closedSessionIdsRef: MutableRefObject<Set<number>>;
  clearShellTerminalsForSession: (sessionId: number) => void;
  clearToolTabsForSession: (sessionId: number) => void;
  clearSubagentsForSession: (sessionId: number) => void;
  removeCachedSession: (sessionId: number) => void;
  resolveProjectIdForSession?: (sessionId: number) => number | undefined;
  onSelectSession?: (sessionId: number | null) => void;
  onLinkedIssueReturnedToBacklog?: (
    projectId: number,
    issueId: number,
    errorMessage?: string | null,
  ) => void;
}

/**
 * 在 Session 页面将关联 Issue 退回至待办（backlog）：
 * 复用与 Issue 页一致的两步确认（终止运行提示 + 残留 worktree 删除询问），
 * 退回成功后清理客户端缓存、overlay 状态与列表选中项，并交由上层跳转看板。
 */
export function useLinkedIssueBacklogReturn({
  projectId,
  messages,
  t,
  allSessions,
  setAllSessions,
  refreshSessions,
  selectedSession,
  currentSessionId,
  confirm,
  showCommandErrorAlert,
  setIsTransitionMenuOpen,
  reviewedIssueIdsRef,
  completedIssueIdsRef,
  closedSessionIdsRef,
  clearShellTerminalsForSession,
  clearToolTabsForSession,
  clearSubagentsForSession,
  removeCachedSession,
  resolveProjectIdForSession,
  onSelectSession,
  onLinkedIssueReturnedToBacklog,
}: UseLinkedIssueBacklogReturnOptions) {
  const [isReturningToBacklog, setIsReturningToBacklog] = useState(false);
  const isReturningRef = useRef(false);

  const handleReturnToBacklog = useCallback(async () => {
    if (
      !selectedSession ||
      selectedSession.issueId == null ||
      isReturningRef.current
    ) {
      return;
    }

    setIsTransitionMenuOpen(false);
    isReturningRef.current = true;

    try {
      const currentSession =
        allSessions.find(
          (session) => session.sessionId === selectedSession.sessionId,
        ) ?? selectedSession;
      const targetSessionId = currentSession.sessionId;
      const targetIssueId = selectedSession.issueId;
      const targetProjectId =
        resolveProjectIdForSession?.(targetSessionId) ?? projectId;

      let promptResult;
      try {
        promptResult = await confirmReturnToBacklogPrompts({
          projectId: targetProjectId,
          issueId: targetIssueId,
          isLinkedSessionRunning: currentSession.status === "running",
          messages,
          confirm,
          getWorktreeStatus: getIssueWorktreeStatus,
        });
      } catch (error) {
        showCommandErrorAlert(error);
        return;
      }

      if (!promptResult.confirmed) {
        return;
      }

      setIsReturningToBacklog(true);
      try {
        await returnIssueToBacklog({
          projectId: targetProjectId,
          issueId: targetIssueId,
        });
      } catch (error) {
        showCommandErrorAlert(error);
        try {
          await refreshSessions();
        } catch {
          // Keep the command failure visible; future session events can retry refresh.
        }
        return;
      }

      let postReturnError: unknown = null;
      if (promptResult.shouldDeleteWorktree) {
        try {
          const deleteResult = await deleteIssueWorktree({
            projectId: targetProjectId,
            issueId: targetIssueId,
          });
          if (deleteResult.deleted && deleteResult.workspacePath) {
            invalidateWorktreeWorkspaceCaches(
              targetProjectId,
              deleteResult.workspacePath,
            );
          }
        } catch (error) {
          postReturnError = error;
        }
      }

      clearLinkedSessionClientState({
        projectId: targetProjectId,
        sessionId: targetSessionId,
        clearShellTerminalsForSession,
        clearToolTabsForSession,
        clearSubagentsForSession,
        removeCachedSession,
      });
      reviewedIssueIdsRef.current.delete(targetIssueId);
      completedIssueIdsRef.current.delete(targetIssueId);
      closedSessionIdsRef.current.delete(targetSessionId);

      setAllSessions((currentSessions) =>
        currentSessions.filter(
          (session) =>
            session.sessionId !== targetSessionId &&
            session.issueId !== targetIssueId,
        ),
      );

      try {
        await refreshSessions();
      } catch (error) {
        postReturnError ??= error;
      }

      if (currentSessionId === targetSessionId) {
        onSelectSession?.(null);
      }

      if (onLinkedIssueReturnedToBacklog) {
        onLinkedIssueReturnedToBacklog(
          targetProjectId,
          targetIssueId,
          postReturnError ? getCommandErrorMessage(postReturnError, t) : null,
        );
      } else if (postReturnError) {
        showCommandErrorAlert(postReturnError);
      }
    } finally {
      isReturningRef.current = false;
      setIsReturningToBacklog(false);
    }
  }, [
    allSessions,
    clearShellTerminalsForSession,
    clearSubagentsForSession,
    clearToolTabsForSession,
    closedSessionIdsRef,
    completedIssueIdsRef,
    confirm,
    currentSessionId,
    messages,
    onLinkedIssueReturnedToBacklog,
    onSelectSession,
    projectId,
    refreshSessions,
    removeCachedSession,
    resolveProjectIdForSession,
    reviewedIssueIdsRef,
    selectedSession,
    setAllSessions,
    setIsTransitionMenuOpen,
    showCommandErrorAlert,
    t,
  ]);

  return {
    isReturningToBacklog,
    handleReturnToBacklog,
  };
}
