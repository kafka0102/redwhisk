import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";

import type { ProjectSummary } from "../../app/app";
import { useI18n } from "../../shared/i18n/i18n";
import {
  DEFAULT_ACTIVITY_SIDEBAR_WIDTH,
  SIDEBAR_RESIZE_STEP,
} from "../../shared/layout/sidebar-width";
import { AboutPanel } from "./about-panel";
import { GeneralSettingsPanel } from "./settings-general-panel";
import { IssuesSettingsPanel } from "./settings-issues-panel";
import { SettingsIssueBoardPanel } from "./settings-issue-board-panel";
import { SettingsProjectsPanel } from "./settings-projects-panel";
import {
  NoProjectEmptyState,
  SettingsContentFrame,
} from "./unified-settings-chrome";
import { UnifiedSettingsGeneralPanel } from "./unified-settings-general-panel";
import { UnifiedSettingsMenu } from "./unified-settings-menu";
import type {
  UnifiedSettingsActivityProps,
  UnifiedSettingsSection,
} from "./unified-settings-types";
import { UserProfilePanel } from "./user-profile-panel";

const SETTINGS_MENU_DEFAULT_WIDTH = DEFAULT_ACTIVITY_SIDEBAR_WIDTH;
const SETTINGS_MENU_MIN_WIDTH = 180;
const SETTINGS_MENU_MAX_WIDTH = 420;

export function UnifiedSettingsActivity({
  activeSection: requestedSection = "general",
  onSectionChange,
  activeProject = null,
  projects = [],
  onProjectUpdated,
  onProjectRemoved,
}: UnifiedSettingsActivityProps) {
  const { messages, t } = useI18n();

  const [internalActiveSection, setInternalActiveSection] =
    useState<UnifiedSettingsSection>(requestedSection);
  const [settingsMenuWidth, setSettingsMenuWidth] = useState(
    SETTINGS_MENU_DEFAULT_WIDTH,
  );
  const dragStateRef = useRef<{
    startWidth: number;
    startX: number;
  } | null>(null);

  const activeSection = onSectionChange
    ? requestedSection
    : internalActiveSection;

  const handleSelectSection = useCallback(
    (nextSection: UnifiedSettingsSection) => {
      if (!onSectionChange) {
        setInternalActiveSection(nextSection);
      }
      onSectionChange?.(nextSection);
    },
    [onSectionChange],
  );

  const availableProjects = useMemo<ProjectSummary[]>(() => {
    if (!activeProject) {
      return projects;
    }
    if (projects.some((project) => project.id === activeProject.id)) {
      return projects;
    }
    return [activeProject, ...projects];
  }, [activeProject, projects]);

  const [singleModeProjectId, setSingleModeProjectId] = useState<number | null>(
    () => activeProject?.id ?? availableProjects[0]?.id ?? null,
  );

  const selectedProject = useMemo<ProjectSummary | null>(() => {
    if (singleModeProjectId !== null) {
      const matched = availableProjects.find(
        (project) => project.id === singleModeProjectId,
      );
      if (matched) {
        return matched;
      }
    }
    return activeProject ?? availableProjects[0] ?? null;
  }, [activeProject, availableProjects, singleModeProjectId]);

  const selectedProjectId = selectedProject?.id ?? null;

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
      setSettingsMenuWidth(clampSettingsMenuWidth(nextWidth));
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

  return (
    <main
      className="activity-surface activity-surface--settings"
      style={
        {
          "--settings-menu-width": `${settingsMenuWidth}px`,
        } as CSSProperties
      }
    >
      <div className="settings-layout">
        <UnifiedSettingsMenu
          activeSection={activeSection}
          onSelectSection={handleSelectSection}
          projects={availableProjects}
          selectedProjectId={selectedProjectId}
          onSelectProject={setSingleModeProjectId}
        />

        <div
          aria-label={messages.settings.splitterLabel}
          aria-orientation="vertical"
          aria-valuemax={SETTINGS_MENU_MAX_WIDTH}
          aria-valuemin={SETTINGS_MENU_MIN_WIDTH}
          aria-valuenow={settingsMenuWidth}
          className="settings-splitter"
          role="separator"
          tabIndex={0}
          onMouseDown={(event) => {
            if (event.button !== 0) {
              return;
            }
            event.preventDefault();
            dragStateRef.current = {
              startWidth: settingsMenuWidth,
              startX: event.clientX,
            };
            window.document.body.style.cursor = "col-resize";
            window.document.body.style.userSelect = "none";
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft") {
              event.preventDefault();
              setSettingsMenuWidth((current) =>
                clampSettingsMenuWidth(current - SIDEBAR_RESIZE_STEP),
              );
            }
            if (event.key === "ArrowRight") {
              event.preventDefault();
              setSettingsMenuWidth((current) =>
                clampSettingsMenuWidth(current + SIDEBAR_RESIZE_STEP),
              );
            }
            if (event.key === "Home") {
              event.preventDefault();
              setSettingsMenuWidth(SETTINGS_MENU_MIN_WIDTH);
            }
            if (event.key === "End") {
              event.preventDefault();
              setSettingsMenuWidth(SETTINGS_MENU_MAX_WIDTH);
            }
          }}
        />

        <div className="settings-content-pane">
          <div className={getContentClassName(activeSection)}>
            {activeSection === "general" ? (
              <UnifiedSettingsGeneralPanel />
            ) : activeSection === "profile" ? (
              <UserProfilePanel />
            ) : activeSection === "board" ? (
              <SettingsContentFrame
                sectionClassKey="board"
                label={t("settings.unified.issueBoard")}
              >
                <SettingsIssueBoardPanel />
              </SettingsContentFrame>
            ) : activeSection === "projects" ? (
              <SettingsContentFrame
                sectionClassKey="projects"
                label={t("settings.unified.projects")}
              >
                <SettingsProjectsPanel
                  projects={availableProjects}
                  onProjectUpdated={onProjectUpdated}
                  onProjectRemoved={onProjectRemoved}
                  onOpenProjectGeneral={(projectId) => {
                    setSingleModeProjectId(projectId);
                    handleSelectSection("project-general");
                  }}
                />
              </SettingsContentFrame>
            ) : activeSection === "about" ? (
              <AboutPanel />
            ) : activeSection === "project-general" ? (
              <SettingsContentFrame
                sectionClassKey="general"
                label={t("settings.unified.projectGeneral")}
              >
                {selectedProject ? (
                  <GeneralSettingsPanel
                    projectId={selectedProject.id}
                    projectName={selectedProject.name}
                    projectPath={selectedProject.path}
                    worktreeLocation={selectedProject.worktreeLocation}
                    worktreeSetupCommand={selectedProject.worktreeSetupCommand}
                    defaultWorkflowId={
                      selectedProject.defaultWorkflowId ?? null
                    }
                    onProjectUpdated={onProjectUpdated}
                  />
                ) : (
                  <NoProjectEmptyState />
                )}
              </SettingsContentFrame>
            ) : (
              <SettingsContentFrame
                sectionClassKey="issues"
                label={t("settings.unified.projectIssues")}
              >
                {selectedProject ? (
                  <IssuesSettingsPanel
                    key={selectedProject.id}
                    projectId={selectedProject.id}
                    projectName={selectedProject.name}
                    projectPath={selectedProject.path}
                    worktreeLocation={selectedProject.worktreeLocation}
                    worktreeSetupCommand={selectedProject.worktreeSetupCommand}
                  />
                ) : (
                  <NoProjectEmptyState />
                )}
              </SettingsContentFrame>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}

function getContentClassName(section: UnifiedSettingsSection): string {
  if (section === "about") {
    return "settings-content settings-content--global-about";
  }
  if (section === "general" || section === "profile") {
    return "settings-content settings-content--global-preferences";
  }
  return `settings-content settings-content--${section}`;
}

function clampSettingsMenuWidth(width: number): number {
  return Math.min(
    SETTINGS_MENU_MAX_WIDTH,
    Math.max(SETTINGS_MENU_MIN_WIDTH, width),
  );
}
