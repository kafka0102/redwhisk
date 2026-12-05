import {
  Bolt,
  FolderCode,
  GitPullRequest,
  Kanban,
  LoaderCircle,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactElement,
} from "react";

import type { AgentSessionListItem } from "../../features/agents/agent-session-commands";
import {
  formatSessionTitle,
  shouldShowRunningSpinner,
} from "../../features/agents/agent-session-formatters";
import { formatAgentTypeLabel } from "../../features/agents/agent-visuals";
import {
  countSessionsByStatusTab,
  filterSessionsForTab,
  type SingleWindowSessionStatusTab,
} from "../../features/agents/single-window/single-window-session-grouping";
import { useI18n } from "../../shared/i18n/i18n";
import { SIDEBAR_RESIZE_STEP } from "../../shared/layout/sidebar-width";
import { getProjectIconColor } from "../../shared/project/project-icon-color";
import type { ProjectSummary } from "../app";
import {
  NewSessionTrigger,
  ProjectScopePopover,
} from "./single-window-sidebar-popovers";
import {
  clampSingleWindowSidebarWidth,
  formatRelativeSessionTime,
  SINGLE_WINDOW_SIDEBAR_DEFAULT_WIDTH,
  SINGLE_WINDOW_SIDEBAR_MAX_WIDTH,
  SINGLE_WINDOW_SIDEBAR_MIN_WIDTH,
  type SingleWindowPrimaryView,
  type SingleWindowProjectScope,
} from "./single-window-types";

export type { SingleWindowPrimaryView, SingleWindowProjectScope };

export interface SingleWindowSidebarProps {
  projects: ProjectSummary[];
  allSessions: AgentSessionListItem[];
  projectScope: SingleWindowProjectScope;
  anchoredProject: ProjectSummary | null;
  statusTab: SingleWindowSessionStatusTab;
  activeView: SingleWindowPrimaryView;
  selectedSessionId: number | null;
  isDraftActive: boolean;
  hasPendingRestart: boolean;
  onSelectProjectScope: (scope: SingleWindowProjectScope) => void;
  onStartDraft: (projectId: number) => void;
  onSelectStatusTab: (tab: SingleWindowSessionStatusTab) => void;
  onSelectSession: (session: AgentSessionListItem) => void;
  onSelectPrimaryView: (view: SingleWindowPrimaryView) => void;
  onRequestAddProject: () => void;
}

const STATUS_TABS: ReadonlyArray<{
  key: SingleWindowSessionStatusTab;
  labelKey: string;
}> = [
  { key: "running", labelKey: "agentsFeature.singleWindowTabRunning" },
  { key: "review", labelKey: "agentsFeature.singleWindowTabReview" },
  { key: "completed", labelKey: "agentsFeature.singleWindowTabCompleted" },
];

export function SingleWindowSidebar({
  projects,
  allSessions,
  projectScope,
  anchoredProject,
  statusTab,
  activeView,
  selectedSessionId,
  isDraftActive,
  hasPendingRestart,
  onSelectProjectScope,
  onStartDraft,
  onSelectStatusTab,
  onSelectSession,
  onSelectPrimaryView,
  onRequestAddProject,
}: SingleWindowSidebarProps): ReactElement {
  const { t } = useI18n();
  const [sidebarWidth, setSidebarWidth] = useState(
    SINGLE_WINDOW_SIDEBAR_DEFAULT_WIDTH,
  );
  const dragStateRef = useRef<{ startWidth: number; startX: number } | null>(
    null,
  );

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

  const isAllScope = projectScope === "all";
  const currentProject = isAllScope
    ? null
    : (projectsById.get(projectScope) ?? null);

  const globalRunningCount = useMemo(
    () => countSessionsByStatusTab(allSessions, "all").running,
    [allSessions],
  );
  const statusCounts = useMemo(
    () => countSessionsByStatusTab(allSessions, projectScope),
    [allSessions, projectScope],
  );
  const visibleSessions = useMemo(
    () => filterSessionsForTab(allSessions, projectScope, statusTab),
    [allSessions, projectScope, statusTab],
  );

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

  const workspaceTooltip =
    isAllScope && anchoredProject
      ? t("singleWindow.navWorkspaceWithProject", {
          projectName: anchoredProject.name,
        })
      : t("singleWindow.navWorkspace");

  const settingsTooltip = hasPendingRestart
    ? t("settings.unified.pendingRestartTooltip")
    : t("app.settings");

  return (
    <div
      className="sw-sidebar-container"
      style={{ "--sw-sidebar-width": `${sidebarWidth}px` } as CSSProperties}
    >
      <aside className="sw-sidebar">
        <div className="sw-sidebar-head">
          <ProjectScopePopover
            projects={projects}
            projectScope={projectScope}
            currentProject={currentProject}
            globalRunningCount={globalRunningCount}
            onSelectProjectScope={onSelectProjectScope}
            onRequestAddProject={onRequestAddProject}
          />
          <NewSessionTrigger
            projects={projects}
            projectScope={projectScope}
            isDraftActive={isDraftActive}
            onStartDraft={onStartDraft}
            onRequestAddProject={onRequestAddProject}
          />
        </div>

        <div
          role="tablist"
          aria-label={t("singleWindow.statusTabsAriaLabel")}
          className="sw-status-tabs"
        >
          {STATUS_TABS.map(({ key, labelKey }) => {
            const isSelected = statusTab === key;
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={isSelected}
                className={`sw-status-tab${isSelected ? " is-active" : ""}`}
                onClick={() => onSelectStatusTab(key)}
              >
                <span
                  aria-hidden="true"
                  className={`sw-status-dot sw-status-dot--${key}`}
                />
                <span>{t(labelKey)}</span>
                <span>{statusCounts[key]}</span>
              </button>
            );
          })}
        </div>

        <div
          role="list"
          aria-label={t("singleWindow.sessionListAriaLabel")}
          className="sw-session-list"
        >
          {visibleSessions.length > 0 ? (
            visibleSessions.map((session) => {
              const project = projectsById.get(session.projectId);
              const projectName = project?.name ?? session.projectName;
              const projectColor = getProjectIconColor({
                id: session.projectId,
                name: projectName,
                path: project?.path ?? session.workingDir,
              });
              const isActive =
                activeView === "sessions" &&
                !isDraftActive &&
                selectedSessionId === session.sessionId;
              const agentName =
                session.agentProfileName.trim() ||
                formatAgentTypeLabel(session.agentType);
              const timeLabel = formatRelativeSessionTime(
                session.lastActiveAt || session.startedAt,
                t,
              );

              return (
                <div key={session.sessionId} role="listitem">
                  <button
                    type="button"
                    aria-pressed={isActive}
                    className={`sw-session-item${isActive ? " is-active" : ""}`}
                    onClick={() => onSelectSession(session)}
                  >
                    <span className="sw-session-row-top">
                      <span className="sw-session-title">
                        {formatSessionTitle(session)}
                      </span>
                      {shouldShowRunningSpinner(session) ? (
                        <LoaderCircle
                          aria-hidden="true"
                          size={12}
                          strokeWidth={2}
                          className="sw-session-running-spinner"
                        />
                      ) : session.status === "running" ? (
                        <span
                          aria-hidden="true"
                          className="sw-status-dot sw-status-dot--running"
                        />
                      ) : null}
                    </span>
                    <span className="sw-session-meta">
                      {isAllScope ? (
                        <>
                          <span
                            className="sw-proj-chip"
                            data-testid="session-project-chip"
                          >
                            <span
                              aria-hidden="true"
                              className="sw-project-dot"
                              style={{ backgroundColor: projectColor }}
                            />
                            <span className="sw-proj-chip__name">
                              {projectName}
                            </span>
                          </span>
                          <span aria-hidden="true">·</span>
                        </>
                      ) : null}
                      <span className="sw-session-agent">{agentName}</span>
                      {timeLabel ? (
                        <span className="sw-session-time">{timeLabel}</span>
                      ) : null}
                    </span>
                  </button>
                </div>
              );
            })
          ) : (
            <div className="sw-empty-box">
              {t("singleWindow.noSessionsInTab")}
            </div>
          )}
        </div>

        <nav
          aria-label={t("singleWindow.primaryNavAriaLabel")}
          className="sw-sidebar-footer"
        >
          <button
            type="button"
            className={`sw-nav-icon-btn${activeView === "issues" ? " is-active" : ""}`}
            aria-label={t("app.issues")}
            title={t("app.issues")}
            aria-pressed={activeView === "issues"}
            onClick={() => onSelectPrimaryView("issues")}
          >
            <Kanban aria-hidden="true" size={16} strokeWidth={1.8} />
          </button>
          <button
            type="button"
            className={`sw-nav-icon-btn${activeView === "prs" ? " is-active" : ""}`}
            aria-label={t("singleWindow.navPrs")}
            title={t("singleWindow.navPrs")}
            aria-pressed={activeView === "prs"}
            onClick={() => onSelectPrimaryView("prs")}
          >
            <GitPullRequest aria-hidden="true" size={16} strokeWidth={1.8} />
          </button>
          <button
            type="button"
            className={`sw-nav-icon-btn${activeView === "workspace" ? " is-active" : ""}`}
            aria-label={t("singleWindow.navWorkspace")}
            title={workspaceTooltip}
            aria-pressed={activeView === "workspace"}
            onClick={() => onSelectPrimaryView("workspace")}
          >
            <FolderCode aria-hidden="true" size={16} strokeWidth={1.8} />
          </button>
          <button
            type="button"
            className={`sw-nav-icon-btn${activeView === "settings" ? " is-active" : ""}`}
            aria-label={t("app.settings")}
            title={settingsTooltip}
            aria-pressed={activeView === "settings"}
            onClick={() => onSelectPrimaryView("settings")}
          >
            <Bolt aria-hidden="true" size={16} strokeWidth={1.8} />
            {hasPendingRestart ? (
              <span
                aria-hidden="true"
                className="sw-nav-dot"
                data-testid="settings-pending-restart-dot"
              />
            ) : null}
          </button>
        </nav>
      </aside>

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
    </div>
  );
}
