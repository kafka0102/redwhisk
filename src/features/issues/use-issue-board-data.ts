import {
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
  useEffect,
  useMemo,
  useRef,
} from "react";

import { getCommandErrorMessage } from "../../shared/commands/command-error";
import type { useI18n } from "../../shared/i18n/i18n";
import {
  ISSUE_BOARD_STAGE_SETTINGS_CHANGED_EVENT,
  type IssueBoardStageSettingsRecord,
} from "../../shared/issues/issue-board-stage-commands";
import {
  DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
  getEnabledStages,
  getIssueStageLabel,
} from "../../shared/issues/issue-stages";
import { isIssueBoardStageSettingsChangedEvent } from "../../shared/issues/use-issue-board-stage-settings";
import { useTauriEvent } from "../../shared/tauri-event/use-tauri-event";
import { reloadIssueBoard } from "./issue-board-reload";
import {
  EMPTY_FORM,
  ISSUE_PAGE_SIZE,
  type DialogMode,
  type IssueFormState,
} from "./issue-activity-types";
import { issueBoardListInput } from "./issue-board-query";
import { listIssues, type IssueStatus } from "./issue-commands";
import {
  INITIAL_LANE_LOAD_STATE,
  INITIAL_LANE_TOTALS,
  type LaneLoadStateMap,
  type LaneTotalsMap,
  mergeIssues,
} from "./issue-lane-helpers";
import type { IssueBoardRecord } from "./issue-mirror-commands";
import type { IssueOpenIntent } from "./issue-open-request";
import { resolveLoadedIssuePage } from "./issue-page-restore";
import type { IssueSourceFilter } from "./issue-source-filter";
import {
  issuePageStateCache,
  markIssueOpenRequestApplied,
  shouldApplyIssueOpenRequest,
} from "./issues-activity-cache";
import type { RunDialogIssue } from "./use-issue-run-dialog";

type Messages = ReturnType<typeof useI18n>["messages"];
type Translate = ReturnType<typeof useI18n>["t"];

interface UseIssueBoardDataOptions {
  projectId: number;
  sourceFilter: IssueSourceFilter;
  openRequestToken: number;
  hasRequestedIssue: boolean;
  requestedIssueId: number | null;
  openIntent: IssueOpenIntent | null;
  hasRequestedChangeRequest: boolean;
  issues: IssueBoardRecord[];
  laneTotals: LaneTotalsMap;
  laneLoadState: LaneLoadStateMap;
  activeProjectIdRef: MutableRefObject<number>;
  loadingMoreRef: MutableRefObject<Set<IssueStatus>>;
  previousSelectedIssueIdRef: MutableRefObject<number | null>;
  setIsLoading: Dispatch<SetStateAction<boolean>>;
  setErrorMessage: Dispatch<SetStateAction<string | null>>;
  setRunDialogIssue: Dispatch<SetStateAction<RunDialogIssue | null>>;
  setIsSaving: Dispatch<SetStateAction<boolean>>;
  setDialogErrorMessage: Dispatch<SetStateAction<string | null>>;
  setTitleError: Dispatch<SetStateAction<string | null>>;
  hideCompletionLoadingDialog: () => void;
  setIsDeletingIssue: Dispatch<SetStateAction<boolean>>;
  setIsAdvancingStatus: Dispatch<SetStateAction<boolean>>;
  setIssues: Dispatch<SetStateAction<IssueBoardRecord[]>>;
  setLaneLoadState: Dispatch<SetStateAction<LaneLoadStateMap>>;
  setLaneTotals: Dispatch<SetStateAction<LaneTotalsMap>>;
  setSelectedIssueId: Dispatch<SetStateAction<number | null>>;
  setDialogMode: Dispatch<SetStateAction<DialogMode | null>>;
  setIsReadOnlyEditRequested: Dispatch<SetStateAction<boolean>>;
  setForm: Dispatch<SetStateAction<IssueFormState>>;
  onOpenRunIntent: (issue: RunDialogIssue) => void;
  stageSettings?: Pick<
    IssueBoardStageSettingsRecord,
    "enablePlanningStage" | "enableBlockedStage" | "enableCancelledStage"
  >;
  messages: Messages;
  t: Translate;
}

/** 负责 Issues 看板首屏加载、openRequest 恢复与分页加载。 */
export function useIssueBoardData({
  projectId,
  sourceFilter,
  openRequestToken,
  hasRequestedIssue,
  requestedIssueId,
  openIntent,
  hasRequestedChangeRequest,
  issues,
  laneTotals,
  laneLoadState,
  activeProjectIdRef,
  loadingMoreRef,
  previousSelectedIssueIdRef,
  setIsLoading,
  setErrorMessage,
  setRunDialogIssue,
  setIsSaving,
  setDialogErrorMessage,
  setTitleError,
  hideCompletionLoadingDialog,
  setIsDeletingIssue,
  setIsAdvancingStatus,
  setIssues,
  setLaneLoadState,
  setLaneTotals,
  setSelectedIssueId,
  setDialogMode,
  setIsReadOnlyEditRequested,
  setForm,
  onOpenRunIntent,
  stageSettings = DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
  t,
}: UseIssueBoardDataOptions) {
  const onOpenRunIntentRef = useRef(onOpenRunIntent);
  const hasRequestedChangeRequestRef = useRef(hasRequestedChangeRequest);
  useEffect(() => {
    onOpenRunIntentRef.current = onOpenRunIntent;
    hasRequestedChangeRequestRef.current = hasRequestedChangeRequest;
  }, [hasRequestedChangeRequest, onOpenRunIntent]);

  useEffect(() => {
    let isMounted = true;

    async function loadIssues() {
      const cachedState = issuePageStateCache.get(projectId) ?? null;
      const applyOpenRequest = shouldApplyIssueOpenRequest(
        projectId,
        openRequestToken,
        hasRequestedIssue,
      );
      const suppressIssueRestore = hasRequestedChangeRequestRef.current;
      const effectiveApplyOpenRequest =
        applyOpenRequest && !suppressIssueRestore;
      const openDetailImmediately =
        effectiveApplyOpenRequest && openIntent !== "run";
      setIsLoading(true);
      setErrorMessage(null);
      loadingMoreRef.current.clear();
      setRunDialogIssue(null);
      setIsSaving(false);
      setDialogErrorMessage(null);
      setTitleError(null);
      hideCompletionLoadingDialog();
      setIsDeletingIssue(false);
      setIsAdvancingStatus(false);
      if (
        applyOpenRequest ||
        suppressIssueRestore ||
        !cachedState?.dialogMode
      ) {
        setIssues([]);
        setLaneLoadState(INITIAL_LANE_LOAD_STATE);
        setLaneTotals(INITIAL_LANE_TOTALS);
        setSelectedIssueId(effectiveApplyOpenRequest ? requestedIssueId : null);
        setDialogMode(openDetailImmediately ? "edit" : null);
        setIsReadOnlyEditRequested(false);
        setForm(EMPTY_FORM);
        previousSelectedIssueIdRef.current = null;
      }

      try {
        const response = await listIssues(
          issueBoardListInput(projectId, sourceFilter, {
            perStatusLimit: ISSUE_PAGE_SIZE,
          }),
        );
        if (!isMounted || activeProjectIdRef.current !== projectId) {
          return;
        }

        const suppressAfterLoad = hasRequestedChangeRequestRef.current;
        const restored = resolveLoadedIssuePage({
          issues: response.issues,
          statusTotals: response.statusTotals,
          applyOpenRequest: applyOpenRequest && !suppressAfterLoad,
          requestedIssueId,
          openIntent,
          cached:
            applyOpenRequest || suppressAfterLoad
              ? null
              : (issuePageStateCache.get(projectId) ?? null),
        });
        if (applyOpenRequest) {
          markIssueOpenRequestApplied(projectId, openRequestToken);
        }
        if (restored.clearCache) {
          issuePageStateCache.delete(projectId);
        }
        setIssues(restored.issues);
        setLaneLoadState(restored.laneLoadState);
        setLaneTotals(restored.laneTotals);
        setSelectedIssueId(restored.selectedIssueId);
        setDialogMode(restored.dialogMode);
        setIsReadOnlyEditRequested(restored.isReadOnlyEditRequested);
        setForm(restored.form);
        previousSelectedIssueIdRef.current = restored.previousSelectedIssueId;
        if (restored.runIntentIssue) {
          onOpenRunIntentRef.current(restored.runIntentIssue);
        }
      } catch (error) {
        if (isMounted) {
          setErrorMessage(getCommandErrorMessage(error, t));
        }
      } finally {
        if (isMounted) {
          setIsLoading(false);
        }
      }
    }

    void loadIssues();

    return () => {
      isMounted = false;
    };
  }, [
    activeProjectIdRef,
    hasRequestedIssue,
    hideCompletionLoadingDialog,
    loadingMoreRef,
    openIntent,
    openRequestToken,
    previousSelectedIssueIdRef,
    projectId,
    requestedIssueId,
    setDialogErrorMessage,
    setDialogMode,
    setErrorMessage,
    setForm,
    setIsAdvancingStatus,
    setIsDeletingIssue,
    setIsLoading,
    setIsReadOnlyEditRequested,
    setIsSaving,
    setIssues,
    setLaneLoadState,
    setLaneTotals,
    setRunDialogIssue,
    setSelectedIssueId,
    setTitleError,
    sourceFilter,
    t,
  ]);

  useTauriEvent<unknown>(
    ISSUE_BOARD_STAGE_SETTINGS_CHANGED_EVENT,
    (payload) => {
      if (
        isIssueBoardStageSettingsChangedEvent(payload) &&
        payload.migratedIssueCount > 0 &&
        payload.affectedProjectIds.includes(projectId)
      ) {
        reloadIssueBoard(
          projectId,
          sourceFilter,
          setIssues,
          setLaneTotals,
          activeProjectIdRef,
        );
      }
    },
  );

  const enabledStages = useMemo(
    () => getEnabledStages(stageSettings),
    [stageSettings],
  );

  const lanes = useMemo(
    () =>
      enabledStages.map((stage) => ({
        status: stage.key,
        label: getIssueStageLabel(stage.key, t),
        issues: issues.filter((issue) => issue.status === stage.key),
        total: laneTotals[stage.key],
      })),
    [enabledStages, issues, laneTotals, t],
  );

  const issueCount = useMemo(
    () => lanes.reduce((sum, lane) => sum + lane.total, 0),
    [lanes],
  );

  async function loadMoreIssues(status: IssueStatus) {
    if (loadingMoreRef.current.has(status)) {
      return;
    }
    const state = laneLoadState[status];
    if (!state || !state.hasMore) {
      return;
    }
    loadingMoreRef.current.add(status);
    setLaneLoadState((prev) => ({
      ...prev,
      [status]: { ...prev[status], isLoadingMore: true },
    }));
    const requestProjectId = projectId;
    try {
      const response = await listIssues({
        ...issueBoardListInput(requestProjectId, sourceFilter, {
          status,
          limit: ISSUE_PAGE_SIZE,
          offset: state.loadedCount,
        }),
      });
      if (activeProjectIdRef.current !== requestProjectId) {
        return;
      }
      setIssues((prevIssues) => mergeIssues(prevIssues, response.issues));
      setLaneLoadState((prev) => ({
        ...prev,
        [status]: {
          loadedCount: state.loadedCount + response.issues.length,
          hasMore: response.issues.length >= ISSUE_PAGE_SIZE,
          isLoadingMore: false,
        },
      }));
    } catch (error) {
      if (activeProjectIdRef.current === requestProjectId) {
        setErrorMessage(getCommandErrorMessage(error, t));
        setLaneLoadState((prev) => ({
          ...prev,
          [status]: { ...prev[status], isLoadingMore: false },
        }));
      }
    } finally {
      loadingMoreRef.current.delete(status);
    }
  }

  return {
    lanes,
    issueCount,
    loadMoreIssues,
  };
}
