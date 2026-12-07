import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";

import { Button } from "@/components/ui";
import { LoadingDialog } from "@/components/ui/loading-dialog";
import { useConfirmDialog } from "@/components/ui/use-confirm-dialog";
import type { ProjectSummary } from "../../app/app";
import { useI18n } from "../../shared/i18n/i18n";
import {
  DEFAULT_ACTIVITY_SIDEBAR_WIDTH,
  SIDEBAR_RESIZE_STEP,
} from "../../shared/layout/sidebar-width";
import { useWindowMode } from "../../shared/window-mode/use-window-mode";
import { AboutPanel } from "./about-panel";
import { AgentsSettingsPanel } from "./settings-agents-panel";
import { GeneralSettingsPanel } from "./settings-general-panel";
import { IssuesSettingsPanel } from "./settings-issues-panel";
import { LabelsSettingsPanel } from "./settings-labels-panel";
import { SettingsProjectsPanel } from "./settings-projects-panel";
import { SkillsSettingsPanel } from "./settings-skills-panel";
import {
  NoProjectEmptyState,
  ScopeFilterBar,
  SettingsContentFrame,
} from "./unified-settings-chrome";
import { UnifiedSettingsGeneralPanel } from "./unified-settings-general-panel";
import { UnifiedSettingsMenu } from "./unified-settings-menu";
import type {
  SettingsScopeFilter,
  UnifiedSettingsActivityProps,
  UnifiedSettingsSection,
} from "./unified-settings-types";
import { useUnifiedSettingsResources } from "./use-unified-settings-resources";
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
  runningWindowMode: runningWindowModeProp,
}: UnifiedSettingsActivityProps) {
  const { messages, t } = useI18n();
  const { runningWindowMode: contextRunningWindowMode } = useWindowMode();
  const effectiveRunningWindowMode =
    runningWindowModeProp ?? contextRunningWindowMode;
  const isSingleWindowMode = effectiveRunningWindowMode === "single";

  const { confirm, confirmationDialog } = useConfirmDialog();
  const [internalActiveSection, setInternalActiveSection] =
    useState<UnifiedSettingsSection>(requestedSection);
  const [settingsMenuWidth, setSettingsMenuWidth] = useState(
    SETTINGS_MENU_DEFAULT_WIDTH,
  );
  const [scopeFilter, setScopeFilter] = useState<SettingsScopeFilter>("all");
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
    if (effectiveRunningWindowMode === "multi") {
      return activeProject;
    }
    if (singleModeProjectId !== null) {
      const matched = availableProjects.find(
        (project) => project.id === singleModeProjectId,
      );
      if (matched) {
        return matched;
      }
    }
    return activeProject ?? availableProjects[0] ?? null;
  }, [
    activeProject,
    availableProjects,
    effectiveRunningWindowMode,
    singleModeProjectId,
  ]);

  const selectedProjectId = selectedProject?.id ?? null;

  const resources = useUnifiedSettingsResources({
    selectedProjectId,
    activeSection,
    scopeFilter,
    confirm,
  });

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
          runningWindowMode={effectiveRunningWindowMode}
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

        <div
          className={
            isSingleWindowMode
              ? "settings-content-pane settings-content-pane--with-drag-strip"
              : "settings-content-pane"
          }
        >
          {isSingleWindowMode ? (
            <div
              className="settings-drag-strip"
              data-tauri-drag-region="deep"
              aria-hidden="true"
            />
          ) : null}
          <div className={getContentClassName(activeSection)}>
            {activeSection === "general" ? (
              <UnifiedSettingsGeneralPanel />
            ) : activeSection === "profile" ? (
              <UserProfilePanel />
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
            ) : activeSection === "agents" ? (
              <SettingsContentFrame
                sectionClassKey="agents"
                label={messages.settings.agents}
                headerAction={
                  <div className="flex flex-wrap items-center gap-2">
                    <ScopeFilterBar
                      hasProject={selectedProjectId !== null}
                      value={resources.effectiveScopeFilter}
                      onChange={setScopeFilter}
                    />
                    <Button
                      variant="outline"
                      type="button"
                      aria-label={messages.settings.newAgent}
                      disabled={!resources.hasAgentProfileCapacity}
                      title={
                        resources.hasAgentProfileCapacity
                          ? undefined
                          : t("settings.agentProfileLimitReached")
                      }
                      onClick={() => {
                        resources.setAddForm({ projectId: selectedProjectId });
                        resources.setEditingProfile(null);
                      }}
                    >
                      <span>{messages.settings.newAgent}</span>
                    </Button>
                  </div>
                }
              >
                <AgentsSettingsPanel
                  addForm={resources.currentAddForm}
                  deletingProfileId={resources.deletingProfileId}
                  editingProfile={resources.currentEditingProfile}
                  errorMessage={resources.profilesErrorMessage}
                  loadState={resources.profilesLoadState}
                  profiles={resources.filteredProfiles}
                  projectId={selectedProjectId}
                  scopeProfileCounts={resources.scopeProfileCounts}
                  onAddFormChange={resources.setAddForm}
                  onDeleteProfile={(profile) => {
                    void resources.handleDeleteProfile(profile);
                  }}
                  onEditingProfileChange={resources.setEditingProfile}
                  onProfileSaved={resources.handleProfileSaved}
                  onReorderProfiles={(orderedIds) => {
                    void resources.handleReorderProfiles(orderedIds);
                  }}
                />
              </SettingsContentFrame>
            ) : activeSection === "skills" ? (
              <SettingsContentFrame
                sectionClassKey="skills"
                label={messages.settings.skills}
                headerAction={
                  <div className="flex flex-wrap items-center gap-2">
                    <ScopeFilterBar
                      hasProject={selectedProjectId !== null}
                      value={resources.effectiveScopeFilter}
                      onChange={setScopeFilter}
                    />
                    <Button
                      variant="outline"
                      type="button"
                      aria-label={messages.settings.refreshSkills}
                      disabled={resources.isRefreshingSkills}
                      onClick={() => {
                        void resources.handleRefreshSkills();
                      }}
                    >
                      <span>{messages.settings.refreshSkills}</span>
                    </Button>
                    <Button
                      variant="outline"
                      type="button"
                      aria-label={messages.settings.newSkill}
                      onClick={() => {
                        resources.setAddSkillForm({
                          projectId: selectedProjectId,
                        });
                        resources.setEditingSkill(null);
                      }}
                    >
                      <span>{messages.settings.newSkill}</span>
                    </Button>
                  </div>
                }
              >
                <SkillsSettingsPanel
                  addForm={resources.currentAddSkillForm}
                  deletingSkillId={resources.deletingSkillId}
                  editingSkill={resources.currentEditingSkill}
                  errorMessage={resources.skillsErrorMessage}
                  skills={resources.filteredSkills}
                  loadState={resources.skillsLoadState}
                  projectId={selectedProjectId}
                  onAddFormChange={resources.setAddSkillForm}
                  onDeleteSkill={(skill) => {
                    void resources.handleDeleteSkill(skill);
                  }}
                  onEditingSkillChange={resources.setEditingSkill}
                  onSkillSaved={resources.handleSkillSaved}
                />
              </SettingsContentFrame>
            ) : activeSection === "labels" ? (
              <SettingsContentFrame
                sectionClassKey="labels"
                label={messages.settings.labels}
                headerAction={
                  <div className="flex flex-wrap items-center gap-2">
                    <ScopeFilterBar
                      hasProject={selectedProjectId !== null}
                      value={resources.effectiveScopeFilter}
                      onChange={setScopeFilter}
                    />
                    <Button
                      variant="outline"
                      type="button"
                      aria-label={messages.settings.newLabel}
                      onClick={() => {
                        resources.setAddLabelForm({
                          projectId: selectedProjectId,
                        });
                        resources.setEditingLabel(null);
                      }}
                    >
                      <span>{messages.settings.newLabel}</span>
                    </Button>
                  </div>
                }
              >
                <LabelsSettingsPanel
                  addForm={resources.currentAddLabelForm}
                  allProjectLabels={resources.currentProjectLabels}
                  deletingLabelId={resources.deletingLabelId}
                  editingLabel={resources.currentEditingLabel}
                  errorMessage={resources.labelsErrorMessage}
                  labels={resources.filteredLabels}
                  loadState={resources.labelsLoadState}
                  projectId={selectedProjectId}
                  onAddFormChange={resources.setAddLabelForm}
                  onDeleteLabel={(label) => {
                    void resources.handleDeleteLabel(label);
                  }}
                  onEditingLabelChange={resources.setEditingLabel}
                  onLabelSaved={resources.handleLabelSaved}
                  onOpenSkillsMenu={() => handleSelectSection("skills")}
                />
              </SettingsContentFrame>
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

      <LoadingDialog
        dismissible={false}
        message={messages.settings.scanningSkills}
        open={resources.isRefreshingSkills}
      />
      {confirmationDialog}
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
  if (section === "agents") {
    return "settings-content settings-content--agents";
  }
  return `settings-content settings-content--${section}`;
}

function clampSettingsMenuWidth(width: number): number {
  return Math.min(
    SETTINGS_MENU_MAX_WIDTH,
    Math.max(SETTINGS_MENU_MIN_WIDTH, width),
  );
}
