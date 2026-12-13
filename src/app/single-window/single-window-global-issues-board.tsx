import { Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";

import { Button } from "@/components/ui/button";
import {
  AGENT_SESSION_LIST_CHANGED_EVENT,
  type AgentSessionListChangedEvent,
} from "../../features/agents/agent-session-events";
import { ISSUE_PAGE_SIZE } from "../../features/issues/issue-activity-types";
import {
  listIssues,
  type IssueStatus,
} from "../../features/issues/issue-commands";
import {
  canRunIssueFor,
  markdownToExcerpt,
} from "../../features/issues/issue-form/issue-description-serializer";
import {
  computeLaneLoadState,
  deriveLaneTotals,
  INITIAL_LANE_LOAD_STATE,
  INITIAL_LANE_TOTALS,
  mergeIssues,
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
import { IssueSurfaceHeader } from "../../features/issues/issue-surface-header";
import { IssuesKanban } from "../../features/issues/issues-kanban";
import { getCommandErrorMessage } from "../../shared/commands/command-error";
import {
  PROJECT_LIST_CHANGED_EVENT,
  type ProjectListChangedEvent,
} from "../../shared/commands/project-management-commands";
import { useI18n } from "../../shared/i18n/i18n";
import { ISSUE_BOARD_STAGE_SETTINGS_CHANGED_EVENT } from "../../shared/issues/issue-board-stage-commands";
import {
  getEnabledStages,
  getIssueStageLabel,
} from "../../shared/issues/issue-stages";
import {
  isIssueBoardStageSettingsChangedEvent,
  useIssueBoardStageSettings,
} from "../../shared/issues/use-issue-board-stage-settings";
import { getProjectIconColor } from "../../shared/project/project-icon-color";
import { subscribeTauriEvent } from "../../shared/tauri-event/use-tauri-event";
import type { ProjectSummary } from "../app";
import { SingleWindowProjectPickerPopover } from "./single-window-project-picker-content";

const GLOBAL_ISSUES_REFRESH_DEBOUNCE_MS = 120;

export interface SingleWindowGlobalIssuesBoardProps {
  projects: ProjectSummary[];
  hideHeader?: boolean;
  onIssueCountChange?: (count: number) => void;
  onOpenIssue: (projectId: number, request: IssueOpenRequest) => void;
  onCreateIssueInProject: (projectId: number) => void;
  onRequestAddProject: () => void;
}

export function SingleWindowGlobalIssuesCreateButton({
  projects,
  onCreateIssueInProject,
  onRequestAddProject,
}: {
  projects: ProjectSummary[];
  onCreateIssueInProject: (projectId: number) => void;
  onRequestAddProject: () => void;
}): ReactElement {
  const { t } = useI18n();
  // 全局看板新建入口统一过滤隐藏项目，避免各调用方重复叠写门控。
  const visibleProjects = useMemo(
    () => projects.filter((project) => !project.hiddenInAll),
    [projects],
  );
  return (
    <SingleWindowProjectPickerPopover
      projects={visibleProjects}
      align="end"
      listAriaLabel={t("singleWindow.newIssueProjectListAriaLabel")}
      renderTrigger={() => (
        <Button type="button" size="sm">
          <Plus aria-hidden="true" size={14} strokeWidth={2} />
          {t("singleWindow.newIssueButton")}
        </Button>
      )}
      onSelectProject={onCreateIssueInProject}
      onRequestAddProject={onRequestAddProject}
    />
  );
}

/** All 态全局聚合 Issues 看板（只做看板模式，支持分页加载与项目选择新建）。 */
export function SingleWindowGlobalIssuesBoard({
  projects,
  hideHeader = false,
  onIssueCountChange,
  onOpenIssue,
  onCreateIssueInProject,
  onRequestAddProject,
}: SingleWindowGlobalIssuesBoardProps): ReactElement {
  const { messages, t } = useI18n();
  const { settings: stageSettings } = useIssueBoardStageSettings();
  const [issues, setIssues] = useState<IssueBoardRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [laneLoadState, setLaneLoadState] = useState<LaneLoadStateMap>(
    INITIAL_LANE_LOAD_STATE,
  );
  const [laneTotals, setLaneTotals] =
    useState<LaneTotalsMap>(INITIAL_LANE_TOTALS);
  const cardRefs = useRef(new Map<number, HTMLButtonElement>());
  const loadingMoreRef = useRef<Set<IssueStatus>>(new Set());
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

  const projectsById = useMemo(() => {
    const map = new Map<number, ProjectSummary>();
    for (const project of projects) {
      map.set(project.id, project);
    }
    return map;
  }, [projects]);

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

  const totalIssueCount = useMemo(
    () => lanes.reduce((sum, lane) => sum + lane.total, 0),
    [lanes],
  );

  useEffect(() => {
    if (!isLoading) {
      onIssueCountChange?.(totalIssueCount);
    }
  }, [isLoading, onIssueCountChange, totalIssueCount]);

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

  return (
    <section
      className="sw-global-issues-shell"
      aria-label={t("singleWindow.globalIssuesBoardAriaLabel")}
    >
      {hideHeader ? null : (
        <IssueSurfaceHeader
          title={t("singleWindow.globalIssuesTitle")}
          titleLevel={2}
          variant="activity"
          dragRegion
          actions={
            <SingleWindowGlobalIssuesCreateButton
              projects={projects}
              onCreateIssueInProject={onCreateIssueInProject}
              onRequestAddProject={onRequestAddProject}
            />
          }
        />
      )}

      <div className="sw-global-issues-body">
        <IssuesKanban
          isLoading={isLoading}
          lanes={lanes}
          selectedIssueId={null}
          cardRefs={cardRefs}
          laneLoadState={laneLoadState}
          onOpenIssue={(issue) =>
            onOpenIssue(issue.projectId, { issueId: issue.id })
          }
          onRunIssue={(runIssue) => {
            const target = issues.find((item) => item.id === runIssue.id);
            if (!target) {
              return;
            }
            onOpenIssue(target.projectId, {
              issueId: target.id,
              intent: "run",
            });
          }}
          canRunIssue={canRunIssueFor}
          toDescriptionExcerpt={markdownToExcerpt}
          onLoadMore={(status) => void handleLoadMore(status)}
          renderIssueProjectBadge={(issue) => {
            const project = projectsById.get(issue.projectId);
            if (!project) {
              return null;
            }
            return (
              <span className="sw-issue-project-badge">
                <span
                  aria-hidden="true"
                  className="sw-project-dot"
                  style={{ backgroundColor: getProjectIconColor(project) }}
                />
                <span className="sw-issue-project-badge__name">
                  {project.name}
                </span>
              </span>
            );
          }}
        />
        {errorMessage ? (
          <p
            className="issues-status"
            role="status"
            aria-label={messages.issues.issuesStatus}
          >
            {errorMessage}
          </p>
        ) : null}
      </div>
    </section>
  );
}
