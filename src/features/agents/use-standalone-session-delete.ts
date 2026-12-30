import {
  useCallback,
  useMemo,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";

import { useI18n } from "../../shared/i18n/i18n";
import type { DeleteProgressDialogProps } from "../../shared/issues/delete-progress-dialog";
import { useDeleteProgress } from "../../shared/issues/use-delete-progress";
import {
  agentTuiTerminalViewKey,
  clearTerminalViewState,
} from "../../shared/terminal/terminal-view-state";
import { toast } from "../../shared/toast";
import { invalidateWorktreeWorkspaceCaches } from "../../shared/workspace/workspace-cache-invalidation";
import {
  deleteAgentSession,
  type AgentSessionListItem,
} from "./agent-session-commands";
import { clearComposerDraft } from "./composer/use-agent-composer";
import { clearMessageStreamReturnState } from "./message-stream/message-stream-return-state";
import { clearArchiveReviewScrollState } from "./session-pane/archive-review-scroll-state";
import { clearSessionWorkspaceCache } from "./session-workspace/use-session-workspace-cache";
import {
  clearConfirmReturnScrollIntent,
  sessionConfirmReturnScrollKey,
} from "./single-window/confirm-return-scroll-intent";

type Messages = ReturnType<typeof useI18n>["messages"];

interface UseStandaloneSessionDeleteOptions {
  selectedSession: AgentSessionListItem | null;
  currentSessionId: number | null;
  setAllSessions: Dispatch<SetStateAction<AgentSessionListItem[]>>;
  refreshSessions: () => Promise<AgentSessionListItem[]>;
  setIsTransitionMenuOpen: Dispatch<SetStateAction<boolean>>;
  showCommandErrorAlert: (error: unknown) => void;
  messages: Messages;
  clearToolTabsForSession: (sessionId: number) => void;
  clearSubagentsForSession: (sessionId: number) => void;
  removeCachedSession: (sessionId: number) => void;
  onSelectSession?: (sessionId: number | null) => void;
  resolveNextSelectedSessionId?: (
    refreshedSessions: AgentSessionListItem[],
    deletedSessionId: number,
  ) => number | null;
}

/**
 * 独立 Session 删除流程：确认弹窗状态、调用 delete_agent_session、清理前端会话缓存与刷新列表。
 */
export function useStandaloneSessionDelete({
  selectedSession,
  currentSessionId,
  setAllSessions,
  refreshSessions,
  setIsTransitionMenuOpen,
  showCommandErrorAlert,
  messages,
  clearToolTabsForSession,
  clearSubagentsForSession,
  removeCachedSession,
  onSelectSession,
  resolveNextSelectedSessionId,
}: UseStandaloneSessionDeleteOptions) {
  const { t } = useI18n();
  const [isDeletingSession, setIsDeletingSession] = useState(false);
  const [deleteTargetSession, setDeleteTargetSession] =
    useState<AgentSessionListItem | null>(null);
  const [progressTarget, setProgressTarget] = useState<{
    projectId: number;
    sessionId: number;
  } | null>(null);

  const {
    title: deleteProgressTitle,
    steps: deleteProgressSteps,
    activeStepIndex: deleteProgressActiveStepIndex,
    reset: resetDeleteProgress,
  } = useDeleteProgress({
    scope: "standalone_session",
    projectId: progressTarget?.projectId ?? null,
    sessionId: progressTarget?.sessionId ?? null,
    active: progressTarget !== null,
  });

  const clearProgressTarget = useCallback(() => {
    setProgressTarget(null);
    resetDeleteProgress();
  }, [resetDeleteProgress]);

  const handleDeleteSession = useCallback(() => {
    if (!selectedSession || selectedSession.issueId !== null) {
      return;
    }
    setDeleteTargetSession(selectedSession);
  }, [selectedSession]);

  const executeDeleteSession = useCallback(
    async (targetSession: AgentSessionListItem, deleteWorktree: boolean) => {
      const deletedSessionId = targetSession.sessionId;
      const deletedProjectId = targetSession.projectId;
      setIsTransitionMenuOpen(false);
      setIsDeletingSession(true);
      setProgressTarget({
        projectId: deletedProjectId,
        sessionId: deletedSessionId,
      });

      try {
        await deleteAgentSession({
          projectId: deletedProjectId,
          sessionId: deletedSessionId,
          deleteWorktree,
        });
        clearComposerDraft(deletedSessionId);
        clearToolTabsForSession(deletedSessionId);
        clearSubagentsForSession(deletedSessionId);
        clearSessionWorkspaceCache(deletedSessionId);
        if (deleteWorktree && targetSession.workspacePath) {
          invalidateWorktreeWorkspaceCaches(
            deletedProjectId,
            targetSession.workspacePath,
          );
        }
        clearMessageStreamReturnState(deletedSessionId);
        clearConfirmReturnScrollIntent(
          sessionConfirmReturnScrollKey(deletedSessionId),
        );
        clearArchiveReviewScrollState(deletedSessionId);
        clearTerminalViewState(
          agentTuiTerminalViewKey(deletedProjectId, deletedSessionId),
        );
        removeCachedSession(deletedSessionId);
        setAllSessions((currentSessions) =>
          currentSessions.filter(
            (session) => session.sessionId !== deletedSessionId,
          ),
        );
        const refreshedSessions = await refreshSessions();
        if (resolveNextSelectedSessionId) {
          onSelectSession?.(
            resolveNextSelectedSessionId(refreshedSessions, deletedSessionId),
          );
        } else if (currentSessionId === deletedSessionId) {
          onSelectSession?.(null);
        }
        toast.success(messages.toast.deleteSuccess);
      } catch (error) {
        clearProgressTarget();
        showCommandErrorAlert(error);
        try {
          await refreshSessions();
        } catch {
          // Keep the command failure visible; future session events can retry refresh.
        }
      } finally {
        clearProgressTarget();
        setIsDeletingSession(false);
      }
    },
    [
      clearProgressTarget,
      clearSubagentsForSession,
      clearToolTabsForSession,
      currentSessionId,
      messages.toast.deleteSuccess,
      onSelectSession,
      refreshSessions,
      removeCachedSession,
      resolveNextSelectedSessionId,
      setAllSessions,
      setIsTransitionMenuOpen,
      showCommandErrorAlert,
    ],
  );

  const deleteProgressDialogProps: DeleteProgressDialogProps = useMemo(
    () => ({
      open: progressTarget !== null,
      title: deleteProgressTitle ?? undefined,
      steps: deleteProgressSteps,
      activeStepIndex: deleteProgressActiveStepIndex,
      fallbackMessage: t("deleteProgress.fallback.standaloneSession"),
    }),
    [
      deleteProgressActiveStepIndex,
      deleteProgressSteps,
      deleteProgressTitle,
      progressTarget,
      t,
    ],
  );

  return {
    isDeletingSession,
    deleteTargetSession,
    setDeleteTargetSession,
    handleDeleteSession,
    executeDeleteSession,
    deleteProgressDialogProps,
  };
}
