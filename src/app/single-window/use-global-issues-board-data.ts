import { useEffect, useRef, useState } from "react";

import { useAlertDialog } from "@/components/ui/use-alert-dialog";
import { useConfirmDialog } from "@/components/ui/use-confirm-dialog";
import {
  AGENT_SESSION_LIST_CHANGED_EVENT,
  type AgentSessionListChangedEvent,
} from "../../features/agents/agent-session-events";
import { ISSUE_PAGE_SIZE } from "../../features/issues/issue-activity-types";
import {
  advanceIssueStatus,
  listIssues,
  markIssueReview,
  type IssueRecord,
  type IssueStatus,
} from "../../features/issues/issue-commands";
import { canReopenCompletedIssue } from "../../features/issues/issue-detail/can-reopen-completed-issue";
import {
  confirmIssueStatusTransition,
  isIssueStatusOptionDisabled,
} from "../../features/issues/issue-detail/issue-status-transition-helpers";
import { mergeIssue } from "../../features/issues/issue-form/issue-description-serializer";
import {
  computeLaneLoadState,
  deriveLaneTotals,
  INITIAL_LANE_LOAD_STATE,
  INITIAL_LANE_TOTALS,
  mergeIssues,
  shiftLaneTotals,
  sortIssuesByStatusChangedAtDesc,
  type LaneLoadStateMap,
  type LaneTotalsMap,
} from "../../features/issues/issue-lane-helpers";
import {
  ISSUE_SYNC_CHANGED_EVENT,
  type IssueBoardRecord,
} from "../../features/issues/issue-mirror-commands";
import { toBoardRecord } from "../../features/issues/issue-mirror-fields";
import type { IssueOpenRequest } from "../../features/issues/issue-open-request";
import { getCommandErrorMessage } from "../../shared/commands/command-error";
import {
  PROJECT_LIST_CHANGED_EVENT,
  type ProjectListChangedEvent,
} from "../../shared/commands/project-management-commands";
import { useI18n } from "../../shared/i18n/i18n";
import { ISSUE_BOARD_STAGE_SETTINGS_CHANGED_EVENT } from "../../shared/issues/issue-board-stage-commands";
import { isIssueBoardStageSettingsChangedEvent } from "../../shared/issues/use-issue-board-stage-settings";
import {
  advanceIssueStatusWithRemoteCloseRetry,
  useRemoteCloseRetryPrompt,
} from "../../shared/issues/use-remote-close-retry-prompt";
import { subscribeTauriEvent } from "../../shared/tauri-event/use-tauri-event";

const GLOBAL_ISSUES_REFRESH_DEBOUNCE_MS = 120;

/** 封装 All 态全局聚合 Issues 的分页加载、事件订阅重载与跨列状态流转。 */
export function useGlobalIssuesBoardData(
  onOpenIssue: (projectId: number, request: IssueOpenRequest) => void,
) {
  const { messages, t } = useI18n();
  const { confirm, confirmationDialog } = useConfirmDialog();
  const { alertDialog, showAlert } = useAlertDialog();
  const {
    dialogState: remoteCloseRetryDialog,
    requestDecision: requestRemoteCloseRetryDecision,
    resolveDecision: resolveRemoteCloseRetryDecision,
  } = useRemoteCloseRetryPrompt();
  const [issues, setIssues] = useState<IssueBoardRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [completingTarget, setCompletingTarget] = useState<{
    projectId: number;
    issueId: number;
  } | null>(null);
  const [laneLoadState, setLaneLoadState] = useState<LaneLoadStateMap>(
    INITIAL_LANE_LOAD_STATE,
  );
  const [laneTotals, setLaneTotals] =
    useState<LaneTotalsMap>(INITIAL_LANE_TOTALS);
  const loadingMoreRef = useRef<Set<IssueStatus>>(new Set());
  const isMovingIssueRef = useRef(false);
  const isMountedRef = useRef(true);
  const tRef = useRef(t);
  const laneLoadStateRef = useRef(laneLoadState);
  /** 每次成功追加分页或整板重载落地都会自增，用于丢弃基于旧窗口的过期结果。 */
  const pageEpochRef = useRef(0);

  useEffect(() => {
    tRef.current = t;
  }, [t]);

  useEffect(() => {
    laneLoadStateRef.current = laneLoadState;
  }, [laneLoadState]);

  useEffect(() => {
    isMountedRef.current = true;
    let refreshTimer: number | null = null;
    let isRefreshInFlight = false;
    let hasPendingRefresh = false;

    /** 返回 `true` 表示结果已过期被丢弃（期间追加了分页），调用方应补一次重载。 */
    async function loadBoard(options?: { silent?: boolean }): Promise<boolean> {
      loadingMoreRef.current.clear();
      const startEpoch = pageEpochRef.current;
      // 静默重载沿用用户已翻到的深度，避免把已加载的多页截回第一页导致滚动位置跳变。
      const loadedDepth = Math.max(
        ...Object.values(laneLoadStateRef.current).map(
          (state) => state.loadedCount,
        ),
      );
      const pageLimit = Math.max(ISSUE_PAGE_SIZE, loadedDepth);

      try {
        const response = await listIssues({
          projectId: null,
          perStatusLimit: pageLimit,
        });
        if (!isMountedRef.current) {
          return false;
        }
        if (pageEpochRef.current !== startEpoch) {
          return true;
        }
        const sorted = sortIssuesByStatusChangedAtDesc(
          response.issues.map((issue) => toBoardRecord(issue)),
        );
        pageEpochRef.current += 1;
        setErrorMessage(null);
        setIssues(sorted);
        setLaneLoadState(computeLaneLoadState(sorted, pageLimit));
        setLaneTotals(deriveLaneTotals(response.statusTotals, sorted));
      } catch (error: unknown) {
        if (isMountedRef.current) {
          setErrorMessage(getCommandErrorMessage(error, tRef.current));
        }
      } finally {
        if (isMountedRef.current && !options?.silent) {
          setIsLoading(false);
        }
      }
      return false;
    }

    async function runLoad(options?: { silent?: boolean }) {
      if (isRefreshInFlight) {
        hasPendingRefresh = true;
        return;
      }
      isRefreshInFlight = true;
      try {
        if (await loadBoard(options)) {
          hasPendingRefresh = true;
        }
      } finally {
        isRefreshInFlight = false;
        if (hasPendingRefresh && isMountedRef.current) {
          hasPendingRefresh = false;
          scheduleReload();
        }
      }
    }

    function scheduleReload() {
      if (refreshTimer !== null) {
        window.clearTimeout(refreshTimer);
      }
      refreshTimer = window.setTimeout(() => {
        refreshTimer = null;
        void runLoad({ silent: true });
      }, GLOBAL_ISSUES_REFRESH_DEBOUNCE_MS);
    }

    void runLoad();

    const unsubscribeSession =
      subscribeTauriEvent<AgentSessionListChangedEvent>(
        AGENT_SESSION_LIST_CHANGED_EVENT,
        () => {
          scheduleReload();
        },
      );
    const unsubscribeSync = subscribeTauriEvent(
      ISSUE_SYNC_CHANGED_EVENT,
      () => {
        scheduleReload();
      },
    );
    const unsubscribeProjectList = subscribeTauriEvent<ProjectListChangedEvent>(
      PROJECT_LIST_CHANGED_EVENT,
      () => {
        scheduleReload();
      },
    );
    const unsubscribeStageSettings = subscribeTauriEvent<unknown>(
      ISSUE_BOARD_STAGE_SETTINGS_CHANGED_EVENT,
      (payload) => {
        if (
          isIssueBoardStageSettingsChangedEvent(payload) &&
          payload.migratedIssueCount > 0
        ) {
          scheduleReload();
        }
      },
    );

    return () => {
      isMountedRef.current = false;
      if (refreshTimer !== null) {
        window.clearTimeout(refreshTimer);
      }
      unsubscribeSession();
      unsubscribeSync();
      unsubscribeProjectList();
      unsubscribeStageSettings();
    };
  }, []);

  async function handleLoadMore(status: IssueStatus) {
    if (loadingMoreRef.current.has(status)) {
      return;
    }
    const state = laneLoadState[status];
    if (!state || !state.hasMore) {
      return;
    }
    loadingMoreRef.current.add(status);
    const startEpoch = pageEpochRef.current;
    setLaneLoadState((prev) => ({
      ...prev,
      [status]: { ...prev[status], isLoadingMore: true },
    }));

    try {
      const response = await listIssues({
        projectId: null,
        status,
        limit: ISSUE_PAGE_SIZE,
        offset: state.loadedCount,
      });
      if (!isMountedRef.current || pageEpochRef.current !== startEpoch) {
        // 期间整板已重载，offset 基于旧窗口，结果作废。
        return;
      }
      pageEpochRef.current += 1;
      setIssues((prevIssues) => mergeIssues(prevIssues, response.issues));
      setLaneLoadState((prev) => ({
        ...prev,
        [status]: {
          loadedCount: state.loadedCount + response.issues.length,
          hasMore: response.issues.length >= ISSUE_PAGE_SIZE,
          isLoadingMore: false,
        },
      }));
    } catch (error: unknown) {
      if (isMountedRef.current) {
        setErrorMessage(getCommandErrorMessage(error, tRef.current));
        setLaneLoadState((prev) => ({
          ...prev,
          [status]: { ...prev[status], isLoadingMore: false },
        }));
      }
    } finally {
      loadingMoreRef.current.delete(status);
    }
  }

  async function handleMoveIssueStatus(
    issue: IssueRecord,
    targetStatus: IssueStatus,
  ): Promise<void> {
    if (isMovingIssueRef.current || issue.status === targetStatus) {
      return;
    }
    if (
      isIssueStatusOptionDisabled({
        currentStatus: issue.status,
        targetStatus,
        canReopenRunning: canReopenCompletedIssue(issue),
      })
    ) {
      return;
    }
    if (
      (issue.status === "completed" && targetStatus === "running") ||
      (targetStatus === "completed" && issue.linkedSessionId != null)
    ) {
      onOpenIssue(issue.projectId, { issueId: issue.id });
      return;
    }
    isMovingIssueRef.current = true;
    try {
      const promptResult = await confirmIssueStatusTransition({
        projectId: issue.projectId,
        currentIssue: issue,
        targetStatus,
        messages,
        t,
        confirm,
      });
      if (!promptResult.confirmed || !isMountedRef.current) {
        return;
      }
      const updated =
        targetStatus === "review" &&
        issue.status === "running" &&
        issue.linkedSessionStatus === "running"
          ? await markIssueReview({
              projectId: issue.projectId,
              issueId: issue.id,
            })
          : targetStatus === "completed"
            ? await advanceIssueStatusWithRemoteCloseRetry({
                projectId: issue.projectId,
                issueId: issue.id,
                targetStatus,
                advance: advanceIssueStatus,
                requestRemoteCloseRetry: (prompt) => {
                  if (!isMountedRef.current) {
                    return Promise.reject(new Error("unmounted"));
                  }
                  return requestRemoteCloseRetryDecision(prompt);
                },
                t: tRef.current,
                onLoadingChange: (loading) => {
                  setCompletingTarget(
                    loading
                      ? { projectId: issue.projectId, issueId: issue.id }
                      : null,
                  );
                },
              })
            : await advanceIssueStatus({
                projectId: issue.projectId,
                issueId: issue.id,
                targetStatus,
              });
      if (!isMountedRef.current) {
        return;
      }
      setIssues((currentIssues) => mergeIssue(currentIssues, updated));
      setLaneTotals((prev) => shiftLaneTotals(prev, issue, updated));
    } catch (error: unknown) {
      if (isMountedRef.current) {
        showAlert({
          message: getCommandErrorMessage(error, tRef.current),
          type: "error",
        });
      }
    } finally {
      isMovingIssueRef.current = false;
    }
  }

  return {
    issues,
    isLoading,
    errorMessage,
    laneLoadState,
    laneTotals,
    handleLoadMore,
    handleMoveIssueStatus,
    completingTarget,
    remoteCloseRetryDialog,
    resolveRemoteCloseRetryDecision,
    confirmationDialog,
    alertDialog,
  };
}
