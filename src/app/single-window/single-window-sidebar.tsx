import {
  Bolt,
  CheckCircle2,
  Eye,
  FolderCode,
  GitPullRequest,
  Kanban,
  PanelLeftClose,
  PlayCircle,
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

import appLogo from "../../assets/images/app-logo.png";
import type { AgentSessionListItem } from "../../features/agents/agent-session-commands";
import {
  countSessionsByStatusTab,
  filterSessionsForTab,
  type SingleWindowSessionStatusTab,
} from "../../features/agents/single-window/single-window-session-grouping";
import { useI18n } from "../../shared/i18n/i18n";
import { SIDEBAR_RESIZE_STEP } from "../../shared/layout/sidebar-width";
import type { ProjectSummary } from "../app";
import {
  NewSessionTrigger,
  ProjectScopePopover,
} from "./single-window-sidebar-popovers";
import { SingleWindowSidebarSessionRow } from "./single-window-sidebar-session-row";
import {
  clampSingleWindowSidebarWidth,
  formatStatusTabCount,
  SINGLE_WINDOW_SIDEBAR_DEFAULT_WIDTH,
  SINGLE_WINDOW_SIDEBAR_MAX_WIDTH,
  SINGLE_WINDOW_SIDEBAR_MIN_WIDTH,
  type SingleWindowPrimaryView,
  type SingleWindowProjectScope,
} from "./single-window-types";

export type { SingleWindowPrimaryView, SingleWindowProjectScope };

export interface SingleWindowSidebarProps {
  projects: ProjectSummary[];
  projectIconsById?: Readonly<Record<number, string | null>>;
  allSessions: AgentSessionListItem[];
  projectScope: SingleWindowProjectScope;
  anchoredProject: ProjectSummary | null;
  statusTab: SingleWindowSessionStatusTab;
  activeView: SingleWindowPrimaryView;
  selectedSessionId: number | null;
  isDraftActive: boolean;
  hasPendingRestart: boolean;
  isCollapsed?: boolean;
  isWindowFullscreen?: boolean;
  onToggleCollapse?: () => void;
  onSelectProjectScope: (scope: SingleWindowProjectScope) => void;
  onStartDraft: (projectId: number) => void;
  onSelectStatusTab: (tab: SingleWindowSessionStatusTab) => void;
  onSelectSession: (session: AgentSessionListItem) => void;
  onRenameSession?: (sessionId: number, title: string) => Promise<void>;
  onSelectPrimaryView: (view: SingleWindowPrimaryView) => void;
  onRequestAddProject: () => void;
}

const EMPTY_PROJECT_ICONS: Readonly<Record<number, string | null>> = {};

const STATUS_TABS: ReadonlyArray<{
  key: SingleWindowSessionStatusTab;
  labelKey: string;
  Icon: typeof PlayCircle;
}> = [
  {
    key: "running",
    labelKey: "agentsFeature.singleWindowTabRunning",
    Icon: PlayCircle,
  },
  {
    key: "review",
    labelKey: "agentsFeature.singleWindowTabReview",
    Icon: Eye,
  },
  {
    key: "completed",
    labelKey: "agentsFeature.singleWindowTabCompleted",
    Icon: CheckCircle2,
  },
];

export function SingleWindowSidebar({
  projects,
  projectIconsById = EMPTY_PROJECT_ICONS,
  allSessions,
  projectScope,
  anchoredProject,
  statusTab,
  activeView,
  selectedSessionId,
  isDraftActive,
  hasPendingRestart,
  isCollapsed = false,
  isWindowFullscreen = false,
  onToggleCollapse,
  onSelectProjectScope,
  onStartDraft,
  onSelectStatusTab,
  onSelectSession,
  onRenameSession,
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

  const hiddenProjectIds = useMemo(() => {
    const set = new Set<number>();
    for (const project of projects) {
      if (project.hiddenInAll) {
        set.add(project.id);
      }
    }
    return set;
  }, [projects]);

  const isAllScope = projectScope === "all";
  const currentProject = isAllScope
    ? null
    : (projectsById.get(projectScope) ?? null);

  const statusCounts = useMemo(
    () => countSessionsByStatusTab(allSessions, projectScope, hiddenProjectIds),
    [allSessions, hiddenProjectIds, projectScope],
  );
  const visibleSessions = useMemo(
    () =>
      filterSessionsForTab(
        allSessions,
        projectScope,
        statusTab,
        hiddenProjectIds,
      ),
    [allSessions, hiddenProjectIds, projectScope, statusTab],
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
      className={`sw-sidebar-container${
        isCollapsed ? " sw-sidebar-container--collapsed" : ""
      }`}
      hidden={isCollapsed}
      style={{ "--sw-sidebar-width": `${sidebarWidth}px` } as CSSProperties}
    >
      <aside className="sw-sidebar">
        <div className="sw-sidebar-chrome" data-tauri-drag-region="deep">
          {isWindowFullscreen ? (
            <div className="sw-sidebar-brand">
              <img
                className="sw-sidebar-brand__logo"
                src={appLogo}
                alt=""
                width={18}
                height={18}
                draggable={false}
              />
              <span className="sw-sidebar-brand__name">
                {t("globalSettings.productName")}
              </span>
            </div>
          ) : null}
          {onToggleCollapse ? (
            <button
              type="button"
              className="sw-icon-btn sw-sidebar-collapse-btn"
              aria-label={t("singleWindow.collapseSidebarButton")}
              title={t("singleWindow.collapseSidebarButton")}
              onClick={onToggleCollapse}
            >
              <PanelLeftClose aria-hidden="true" size={15} strokeWidth={1.8} />
            </button>
          ) : null}
        </div>
        <div className="sw-sidebar-head">
          <ProjectScopePopover
            projects={projects}
            projectScope={projectScope}
            currentProject={currentProject}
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
          {STATUS_TABS.map(({ key, labelKey, Icon }) => {
            const isSelected = statusTab === key;
            const exactCount = statusCounts[key];
            const tabAccessibleLabel = `${t(labelKey)} (${exactCount})`;
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={isSelected}
                aria-label={tabAccessibleLabel}
                title={tabAccessibleLabel}
                className={`sw-status-tab${isSelected ? " is-active" : ""}`}
                onClick={() => onSelectStatusTab(key)}
              >
                <Icon
                  aria-hidden="true"
                  size={13}
                  strokeWidth={1.9}
                  className={`sw-status-tab-icon sw-status-tab-icon--${key}`}
                />
                <span className="sw-status-tab__count">
                  {formatStatusTabCount(exactCount)}
                </span>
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
              const isActive =
                activeView === "sessions" &&
                !isDraftActive &&
                selectedSessionId === session.sessionId;

              return (
                <SingleWindowSidebarSessionRow
                  key={session.sessionId}
                  session={session}
                  project={projectsById.get(session.projectId)}
                  projectIconDataUri={
                    projectIconsById[session.projectId] ?? null
                  }
                  isActive={isActive}
                  onSelectSession={onSelectSession}
                  onRenameSession={onRenameSession}
                />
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
