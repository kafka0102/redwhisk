import {
  useCallback,
  useMemo,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";

import { useI18n } from "../../shared/i18n/i18n";
import type { DeleteProgressDialogProps } from "../../shared/issues/delete-progress-dialog";
import { deleteIssue } from "../../shared/issues/issue-delete-command";
import { useDeleteProgress } from "../../shared/issues/use-delete-progress";
import { toast } from "../../shared/toast";
import { invalidateWorktreeWorkspaceCaches } from "../../shared/workspace/workspace-cache-invalidation";
import type { AgentSessionListItem } from "./agent-session-commands";
import { clearLinkedSessionClientState } from "./clear-linked-session-client-state";

type Messages = ReturnType<typeof useI18n>["messages"];

interface UseLinkedIssueSessionDeleteOptions {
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
  /** 可选：双行模式自定义删除后的下一条选中项；未传时仅在当前选中被删时传 null。 */
  resolveNextSelectedSessionId?: (
    refreshedSessions: AgentSessionListItem[],
    deletedSessionId: number,
  ) => number | null;
  onLinkedIssueDeleted?: (projectId: number, issueId: number) => void;
}

/**
 * 在 Session 页面触发删除关联 Issue：调用 delete_issue（含可选宿主同步删除），
 * 成功后清理全部 8 项前端会话缓存、触发 issuePageStateCache 失效、更新选中并刷新列表。
 */
export function useLinkedIssueSessionDelete({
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
  onLinkedIssueDeleted,
}: UseLinkedIssueSessionDeleteOptions) {
  const { t } = useI18n();
  const [isDeletingLinkedIssue, setIsDeletingLinkedIssue] = useState(false);
  const [deleteTargetLinkedSession, setDeleteTargetLinkedSession] =
    useState<AgentSessionListItem | null>(null);
  const [progressTarget, setProgressTarget] = useState<{
    projectId: number;
    issueId: number;
  } | null>(null);

  const {
    title: deleteProgressTitle,
    steps: deleteProgressSteps,
    activeStepIndex: deleteProgressActiveStepIndex,
    reset: resetDeleteProgress,
  } = useDeleteProgress({
    scope: "issue",
    projectId: progressTarget?.projectId ?? null,
    issueId: progressTarget?.issueId ?? null,
    active: progressTarget !== null,
  });

  const clearProgressTarget = useCallback(() => {
    setProgressTarget(null);
    resetDeleteProgress();
  }, [resetDeleteProgress]);

  const handleRequestDeleteLinkedIssue = useCallback(() => {
    if (!selectedSession || selectedSession.issueId == null) {
      return;
    }
    setIsTransitionMenuOpen(false);
    setDeleteTargetLinkedSession(selectedSession);
  }, [selectedSession, setIsTransitionMenuOpen]);

  const executeDeleteLinkedIssue = useCallback(
    async (targetSession: AgentSessionListItem, syncDeleteHost: boolean) => {
      const deletedIssueId = targetSession.issueId;
      if (deletedIssueId == null) {
        return;
      }

      const deletedSessionId = targetSession.sessionId;
      const deletedProjectId = targetSession.projectId;
      setIsTransitionMenuOpen(false);
      setIsDeletingLinkedIssue(true);
      setProgressTarget({
        projectId: deletedProjectId,
        issueId: deletedIssueId,
      });

      try {
        const deleteResult = await deleteIssue({
          projectId: deletedProjectId,
          issueId: deletedIssueId,
          syncDeleteHost,
        });

        clearLinkedSessionClientState({
          projectId: deletedProjectId,
          sessionId: deletedSessionId,
          clearToolTabsForSession,
          clearSubagentsForSession,
          removeCachedSession,
        });
        const cleanedWorkspacePath =
          deleteResult.worktreeCleanup?.workspacePath;
        if (cleanedWorkspacePath) {
          invalidateWorktreeWorkspaceCaches(
            deletedProjectId,
            cleanedWorkspacePath,
          );
        }

        onLinkedIssueDeleted?.(deletedProjectId, deletedIssueId);

        setAllSessions((currentSessions) =>
          currentSessions.filter(
            (session) =>
              session.sessionId !== deletedSessionId &&
              session.issueId !== deletedIssueId,
          ),
        );

        const refreshedSessions = await refreshSessions();
        if (resolveNextSelectedSessionId) {
          const nextId = resolveNextSelectedSessionId(
            refreshedSessions,
            deletedSessionId,
          );
          onSelectSession?.(nextId);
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
        setIsDeletingLinkedIssue(false);
      }
    },
    [
      clearProgressTarget,
      clearSubagentsForSession,
      clearToolTabsForSession,
      currentSessionId,
      messages.toast.deleteSuccess,
      onLinkedIssueDeleted,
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
      fallbackMessage: t("deleteProgress.fallback.issue"),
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
    isDeletingLinkedIssue,
    deleteTargetLinkedSession,
    setDeleteTargetLinkedSession,
    handleRequestDeleteLinkedIssue,
    executeDeleteLinkedIssue,
    deleteProgressDialogProps,
  };
}
