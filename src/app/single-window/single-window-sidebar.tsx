import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  PanelLeftClose,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
} from "react";

import type { AgentSessionListItem } from "../../features/agents/agent-session-commands";
import {
  countExecutionSessions,
  EMPTY_EXECUTION_ATTENTION_CONTEXT,
  filterExecutionSessions,
  type ExecutionActiveFilter,
  type ExecutionAttentionContext,
  type ExecutionPanelFocus,
} from "../../features/agents/single-window/execution-attention";
import type { ExecutionDisplayMeta } from "../../features/agents/single-window/execution-card-model";
import type { SingleWindowSessionStatusTab } from "../../features/agents/single-window/single-window-session-grouping";
import { useI18n } from "../../shared/i18n/i18n";
import { SIDEBAR_RESIZE_STEP } from "../../shared/layout/sidebar-width";
import type { ProjectSummary } from "../app";
import { NewSessionTrigger } from "./single-window-sidebar-popovers";
import { SingleWindowSidebarSessionRow } from "./single-window-sidebar-session-row";
import {
  clampSingleWindowSidebarWidth,
  formatStatusTabCount,
  SINGLE_WINDOW_SIDEBAR_DEFAULT_WIDTH,
  SINGLE_WINDOW_SIDEBAR_MAX_WIDTH,
  SINGLE_WINDOW_SIDEBAR_MIN_WIDTH,
  type SingleWindowProjectScope,
} from "./single-window-types";

export type { SingleWindowProjectScope };

export interface SingleWindowSidebarProps {
  projects: ProjectSummary[];
  allSessions: AgentSessionListItem[];
  projectScope: SingleWindowProjectScope;
  statusTab?: SingleWindowSessionStatusTab;
  execPanelFocus?: ExecutionPanelFocus;
  execActiveFilter?: ExecutionActiveFilter;
  attentionContext?: ExecutionAttentionContext;
  unreadAttentionSessionIds?: ReadonlySet<number>;
  executionMetaBySessionId?: Readonly<Record<number, ExecutionDisplayMeta>>;
  selectedSessionId: number | null;
  isDraftActive: boolean;
  isCollapsed?: boolean;
  onToggleCollapse?: () => void;
  onStartDraft: (projectId: number) => void;
  onSelectStatusTab?: (tab: SingleWindowSessionStatusTab) => void;
  onChangePanelFocus?: (focus: ExecutionPanelFocus) => void;
  onSelectActiveFilter?: (filter: ExecutionActiveFilter) => void;
  onSelectSession: (session: AgentSessionListItem) => void;
  onRenameSession?: (sessionId: number, title: string) => Promise<void>;
  onRequestAddProject: () => void;
}

const ACTIVE_FILTERS: ReadonlyArray<{
  key: ExecutionActiveFilter;
  labelKey: string;
}> = [
  { key: "all", labelKey: "agentsFeature.singleWindowTabAll" },
  { key: "confirm", labelKey: "agentsFeature.singleWindowTabConfirm" },
  { key: "running", labelKey: "agentsFeature.singleWindowTabRunning" },
];

function resolveInitialFilter(
  statusTab?: SingleWindowSessionStatusTab,
): ExecutionActiveFilter {
  if (statusTab === "confirm" || statusTab === "review") {
    return "confirm";
  }
  if (statusTab === "running") {
    return "running";
  }
  return "all";
}

export function SingleWindowSidebar({
  projects,
  allSessions,
  projectScope,
  statusTab,
  execPanelFocus: controlledPanelFocus,
  execActiveFilter: controlledActiveFilter,
  attentionContext = EMPTY_EXECUTION_ATTENTION_CONTEXT,
  unreadAttentionSessionIds,
  executionMetaBySessionId,
  selectedSessionId,
  isDraftActive,
  isCollapsed = false,
  onToggleCollapse,
  onStartDraft,
  onSelectStatusTab,
  onChangePanelFocus,
  onSelectActiveFilter,
  onSelectSession,
  onRenameSession,
  onRequestAddProject,
}: SingleWindowSidebarProps): ReactElement {
  const { t } = useI18n();
  const [sidebarWidth, setSidebarWidth] = useState(
    SINGLE_WINDOW_SIDEBAR_DEFAULT_WIDTH,
  );
  const [internalPanelFocus, setInternalPanelFocus] =
    useState<ExecutionPanelFocus>(() =>
      statusTab === "completed" ? "completed" : "active",
    );
  const [internalActiveFilter, setInternalActiveFilter] =
    useState<ExecutionActiveFilter>(() => resolveInitialFilter(statusTab));
  const [lastSyncedStatusTab, setLastSyncedStatusTab] = useState(statusTab);

  if (lastSyncedStatusTab !== statusTab) {
    setLastSyncedStatusTab(statusTab);
    if (controlledPanelFocus === undefined) {
      setInternalPanelFocus(statusTab === "completed" ? "completed" : "active");
    }
    if (controlledActiveFilter === undefined && statusTab !== "completed") {
      setInternalActiveFilter(resolveInitialFilter(statusTab));
    }
  }

  const dragStateRef = useRef<{ startWidth: number; startX: number } | null>(
    null,
  );

  const panelFocus = controlledPanelFocus ?? internalPanelFocus;
  const activeFilter = controlledActiveFilter ?? internalActiveFilter;
  const activeExpanded = panelFocus === "active";
  const completedExpanded = panelFocus === "completed";

  const clearDragState = useCallback(() => {
    if (!dragStateRef.current) {
      return;
    }
    dragStateRef.current = null;
    window.document.body.style.cursor = "";
    window.document.body.style.userSelect = "";
  }, []);

  useEffect(() => {
    function handleMouseMove(event: MouseEvent) {
      if (!dragStateRef.current) {
        return;
      }
      const nextWidth =
        dragStateRef.current.startWidth +
        event.clientX -
        dragStateRef.current.startX;
      setSidebarWidth(clampSingleWindowSidebarWidth(nextWidth));
    }

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", clearDragState);
    window.addEventListener("blur", clearDragState);
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", clearDragState);
      window.removeEventListener("blur", clearDragState);
      clearDragState();
    };
  }, [clearDragState]);

  const projectsById = useMemo(() => {
    const map = new Map<number, ProjectSummary>();
    for (const project of projects) {
      map.set(project.id, project);
    }
    return map;
  }, [projects]);

  const hiddenProjectIds = useMemo(() => {
    const set = new Set<number>();
    for (const project of projects) {
      if (project.hiddenInAll) {
        set.add(project.id);
      }
    }
    return set;
  }, [projects]);

  const counts = useMemo(
    () =>
      countExecutionSessions(
        allSessions,
        projectScope,
        attentionContext,
        hiddenProjectIds,
      ),
    [allSessions, attentionContext, hiddenProjectIds, projectScope],
  );

  const activeSessions = useMemo(
    () =>
      filterExecutionSessions(
        allSessions,
        projectScope,
        activeFilter,
        attentionContext,
        hiddenProjectIds,
      ),
    [
      activeFilter,
      allSessions,
      attentionContext,
      hiddenProjectIds,
      projectScope,
    ],
  );

  const completedSessions = useMemo(
    () =>
      filterExecutionSessions(
        allSessions,
        projectScope,
        "completed",
        attentionContext,
        hiddenProjectIds,
      ),
    [allSessions, attentionContext, hiddenProjectIds, projectScope],
  );

  function setPanelFocus(nextFocus: ExecutionPanelFocus) {
    if (controlledPanelFocus === undefined) {
      setInternalPanelFocus(nextFocus);
    }
    onChangePanelFocus?.(nextFocus);
  }

  function handleSelectActiveFilter(nextFilter: ExecutionActiveFilter) {
    if (controlledActiveFilter === undefined) {
      setInternalActiveFilter(nextFilter);
    }
    setPanelFocus("active");
    onSelectActiveFilter?.(nextFilter);
    onSelectStatusTab?.(nextFilter);
  }

  function handleToggleCompletedPanel() {
    const nextFocus: ExecutionPanelFocus = completedExpanded
      ? "active"
      : "completed";
    setPanelFocus(nextFocus);
    onSelectStatusTab?.(nextFocus === "completed" ? "completed" : activeFilter);
  }

  function handleActiveHeadClick(event: ReactMouseEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement | null;
    if (
      target?.closest(".sw-sidebar-head__actions") ||
      target?.closest(".sw-status-tabs")
    ) {
      return;
    }
    if (!activeExpanded) {
      setPanelFocus("active");
      onSelectStatusTab?.(activeFilter);
    }
  }

  function handleSplitterKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      setSidebarWidth((current) =>
        clampSingleWindowSidebarWidth(current - SIDEBAR_RESIZE_STEP),
      );
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      setSidebarWidth((current) =>
        clampSingleWindowSidebarWidth(current + SIDEBAR_RESIZE_STEP),
      );
    }
  }

  function renderSessionList(
    sessions: AgentSessionListItem[],
    emptyText: string,
    ariaLabel: string,
  ): ReactElement {
    return (
      <div
        role="list"
        aria-label={ariaLabel}
        className="sw-session-list exec-panel__list"
      >
        {sessions.length > 0 ? (
          sessions.map((session) => {
            const isActive =
              !isDraftActive && selectedSessionId === session.sessionId;

            return (
              <SingleWindowSidebarSessionRow
                key={session.sessionId}
                session={session}
                project={projectsById.get(session.projectId)}
                executionMeta={executionMetaBySessionId?.[session.sessionId]}
                attentionContext={attentionContext}
                hasUnreadAttention={
                  unreadAttentionSessionIds?.has(session.sessionId) ?? false
                }
                isActive={isActive}
                onSelectSession={onSelectSession}
                onRenameSession={onRenameSession}
              />
            );
          })
        ) : (
          <div className="sw-empty-box">{emptyText}</div>
        )}
      </div>
    );
  }

  return (
    <div
      className={`sw-sidebar-container${
        isCollapsed ? " sw-sidebar-container--collapsed" : ""
      }`}
      hidden={isCollapsed}
      style={{ "--sw-sidebar-width": `${sidebarWidth}px` } as CSSProperties}
    >
      <aside className="sw-sidebar exec-sidebar">
        <section
          className={`exec-panel ${
            activeExpanded ? "exec-panel--expanded" : "exec-panel--collapsed"
          }`}
        >
          <div
            className="sw-sidebar-head exec-panel__head"
            onClick={handleActiveHeadClick}
          >
            <div
              role="tablist"
              aria-label={t("singleWindow.statusTabsAriaLabel")}
              className="sw-status-tabs exec-tabs"
            >
              {ACTIVE_FILTERS.map(({ key, labelKey }) => {
                const isSelected = activeExpanded && activeFilter === key;
                const exactCount = counts[key];
                const label = t(labelKey);
                const tabAccessibleLabel = `${label} (${exactCount})`;
                return (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    aria-label={tabAccessibleLabel}
                    title={tabAccessibleLabel}
                    className={`sw-status-tab exec-tab${isSelected ? " is-active" : ""}`}
                    onClick={() => handleSelectActiveFilter(key)}
                  >
                    <span className="exec-tab__label">{label}</span>
                    <span
                      className={`sw-status-tab__count tab-count${
                        key === "confirm" && exactCount > 0
                          ? " tab-count--danger"
                          : ""
                      }`}
                    >
                      {formatStatusTabCount(exactCount)}
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="sw-sidebar-head__actions">
              <NewSessionTrigger
                projects={projects}
                projectScope={projectScope}
                isDraftActive={isDraftActive}
                onStartDraft={onStartDraft}
                onRequestAddProject={onRequestAddProject}
              />
              {onToggleCollapse ? (
                <button
                  type="button"
                  className="sw-icon-btn sw-sidebar-collapse-btn"
                  aria-label={t("singleWindow.collapseSidebarButton")}
                  title={t("singleWindow.collapseSidebarButton")}
                  onClick={onToggleCollapse}
                >
                  <PanelLeftClose
                    aria-hidden="true"
                    size={15}
                    strokeWidth={1.8}
                  />
                </button>
              ) : null}
            </div>
          </div>

          {activeExpanded
            ? renderSessionList(
                activeSessions,
                t("singleWindow.noSessionsInTab"),
                t("singleWindow.sessionListAriaLabel"),
              )
            : null}
        </section>

        <section
          className={`exec-panel exec-panel--bottom ${
            completedExpanded ? "exec-panel--expanded" : "exec-panel--collapsed"
          }`}
        >
          <button
            type="button"
            className="exec-panel__head exec-panel__head--bottom"
            aria-expanded={completedExpanded}
            onClick={handleToggleCompletedPanel}
          >
            <span className="exec-panel__bottom-title">
              {completedExpanded ? (
                <ChevronDown aria-hidden="true" size={13} strokeWidth={2} />
              ) : (
                <ChevronRight aria-hidden="true" size={13} strokeWidth={2} />
              )}
              <CheckCircle2 aria-hidden="true" size={13} strokeWidth={1.9} />
              <strong>{t("agentsFeature.singleWindowTabCompleted")}</strong>
              <span className="tab-count">
                {formatStatusTabCount(counts.completed)}
              </span>
            </span>
            <span className="exec-panel__toggle-hint">
              {completedExpanded
                ? t("singleWindow.collapseCompletedPanel")
                : t("singleWindow.expandCompletedPanel")}
            </span>
          </button>

          {completedExpanded
            ? renderSessionList(
                completedSessions,
                t("singleWindow.noCompletedSessions"),
                t("singleWindow.completedListAriaLabel"),
              )
            : null}
        </section>
      </aside>

      {isCollapsed ? null : (
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label={t("singleWindow.resizeSidebarAriaLabel")}
          aria-valuemin={SINGLE_WINDOW_SIDEBAR_MIN_WIDTH}
          aria-valuemax={SINGLE_WINDOW_SIDEBAR_MAX_WIDTH}
          aria-valuenow={sidebarWidth}
          className="sw-sidebar-splitter"
          onMouseDown={(event) => {
            event.preventDefault();
            dragStateRef.current = {
              startWidth: sidebarWidth,
              startX: event.clientX,
            };
            window.document.body.style.cursor = "col-resize";
            window.document.body.style.userSelect = "none";
          }}
          onKeyDown={handleSplitterKeyDown}
        />
      )}
    </div>
  );
}
