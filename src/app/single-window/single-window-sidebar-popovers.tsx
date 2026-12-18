import { ChevronDown, EyeOff, Pin, Plus } from "lucide-react";
import { Fragment, useMemo, useState, type ReactElement } from "react";

import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useI18n } from "../../shared/i18n/i18n";
import { getProjectIconColor } from "../../shared/project/project-icon-color";
import type { ProjectSummary } from "../app";
import { SingleWindowProjectPickerPopover } from "./single-window-project-picker-content";
import type { SingleWindowProjectScope } from "./single-window-types";

export interface ProjectScopePopoverProps {
  projects: ProjectSummary[];
  projectScope: SingleWindowProjectScope;
  currentProject: ProjectSummary | null;
  variant?: "sidebar" | "header";
  onSelectProjectScope: (scope: SingleWindowProjectScope) => void;
  onRequestAddProject: () => void;
}

export function ProjectScopePopover({
  projects,
  projectScope,
  currentProject,
  variant = "sidebar",
  onSelectProjectScope,
  onRequestAddProject,
}: ProjectScopePopoverProps): ReactElement {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const isAllScope = projectScope === "all";
  const isHeaderVariant = variant === "header";

  const filteredProjects = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) {
      return projects;
    }
    return projects.filter((project) =>
      project.name.toLowerCase().includes(query),
    );
  }, [projects, search]);

  const projectSections = useMemo(() => {
    const pinned: ProjectSummary[] = [];
    const normal: ProjectSummary[] = [];
    const hidden: ProjectSummary[] = [];

    for (const project of filteredProjects) {
      // 先分流全局隐藏，确保置顶且隐藏的项目沉底并保留双图标
      if (project.hiddenInAll) {
        hidden.push(project);
      } else if (project.pinnedAt != null) {
        pinned.push(project);
      } else {
        normal.push(project);
      }
    }

    return [
      { key: "pinned", projects: pinned },
      { key: "normal", projects: normal },
      { key: "hidden", projects: hidden },
    ].filter((section) => section.projects.length > 0);
  }, [filteredProjects]);

  function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen);
    if (!nextOpen) {
      setSearch("");
    }
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        className={
          isHeaderVariant
            ? "sw-project-trigger sw-project-trigger--header"
            : "sw-project-trigger"
        }
        data-tauri-drag-region={isHeaderVariant ? "false" : undefined}
        aria-label={
          currentProject
            ? `${currentProject.name} (${t("singleWindow.projectFilterAriaLabel")})`
            : t("singleWindow.allProjects")
        }
      >
        <span className="sw-project-trigger__main">
          {currentProject ? (
            <span
              aria-hidden="true"
              className="sw-project-dot"
              style={{ backgroundColor: getProjectIconColor(currentProject) }}
            />
          ) : null}
          <span className="sw-project-trigger__label">
            {currentProject
              ? currentProject.name
              : t("singleWindow.allProjects")}
          </span>
        </span>
        <ChevronDown
          aria-hidden="true"
          size={13}
          strokeWidth={2}
          className="sw-project-trigger__chevron"
        />
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="start"
        sideOffset={4}
        className={
          isHeaderVariant ? "sw-popover sw-popover--header" : "sw-popover"
        }
      >
        <button
          type="button"
          className={`sw-menu-item${isAllScope ? " is-active" : ""}`}
          onClick={() => {
            onSelectProjectScope("all");
            handleOpenChange(false);
          }}
        >
          <span className="sw-menu-item__label">
            {t("singleWindow.allProjects")}
          </span>
        </button>
        <div className="sw-popover-divider" />
        <div className="sw-popover-list">
          {projectSections.length > 0 ? (
            projectSections.map((section, sectionIndex) => (
              <Fragment key={section.key}>
                {sectionIndex > 0 ? (
                  <div className="sw-popover-divider" />
                ) : null}
                {section.projects.map((project) => {
                  const isPinned = project.pinnedAt != null;
                  const isHidden = Boolean(project.hiddenInAll);
                  return (
                    <button
                      key={project.id}
                      type="button"
                      className={`sw-menu-item${
                        projectScope === project.id ? " is-active" : ""
                      }`}
                      onClick={() => {
                        onSelectProjectScope(project.id);
                        handleOpenChange(false);
                      }}
                    >
                      <span className="sw-menu-item__main">
                        <span
                          aria-hidden="true"
                          className="sw-project-dot"
                          style={{
                            backgroundColor: getProjectIconColor(project),
                          }}
                        />
                        <span className="sw-menu-item__label">
                          {project.name}
                        </span>
                      </span>
                      {isPinned || isHidden ? (
                        <span className="sw-menu-item__status-icons">
                          {isHidden ? (
                            <span
                              className="sw-menu-item__status-icon sw-menu-item__hidden-icon"
                              role="img"
                              aria-label={t("singleWindow.hiddenInAllBadge")}
                              title={t("singleWindow.hiddenInAllBadge")}
                            >
                              <EyeOff
                                aria-hidden="true"
                                size={12}
                                strokeWidth={1.9}
                              />
                            </span>
                          ) : null}
                          {isPinned ? (
                            <span
                              className="sw-menu-item__status-icon sw-menu-item__pin-icon"
                              aria-hidden="true"
                              title={t("settings.projects.pinnedBadge")}
                            >
                              <Pin
                                aria-hidden="true"
                                size={12}
                                strokeWidth={1.9}
                              />
                            </span>
                          ) : null}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </Fragment>
            ))
          ) : (
            <div className="sw-popover-empty">
              {t("singleWindow.noMatchingProjects")}
            </div>
          )}
        </div>
        <button
          type="button"
          className="sw-menu-item"
          onClick={() => {
            handleOpenChange(false);
            onRequestAddProject();
          }}
        >
          <span className="sw-menu-item__main">
            <Plus aria-hidden="true" size={13} strokeWidth={2} />
            <span className="sw-menu-item__label">
              {t("singleWindow.addProject")}
            </span>
          </span>
        </button>
        <div className="sw-popover-divider" />
        <Input
          type="text"
          className="sw-popover-search"
          aria-label={t("singleWindow.searchProjectPlaceholder")}
          placeholder={t("singleWindow.searchProjectPlaceholder")}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </PopoverContent>
    </Popover>
  );
}

export interface NewSessionTriggerProps {
  projects: ProjectSummary[];
  projectScope: SingleWindowProjectScope;
  isDraftActive: boolean;
  onStartDraft: (projectId: number) => void;
  onRequestAddProject: () => void;
}

export function NewSessionTrigger({
  projects,
  projectScope,
  isDraftActive,
  onStartDraft,
  onRequestAddProject,
}: NewSessionTriggerProps): ReactElement {
  const { t } = useI18n();

  if (projectScope !== "all") {
    return (
      <button
        type="button"
        className={`sw-icon-btn${isDraftActive ? " is-active" : ""}`}
        aria-label={t("singleWindow.newSessionButton")}
        title={t("singleWindow.newSessionButton")}
        onClick={() => onStartDraft(projectScope)}
      >
        <Plus aria-hidden="true" size={15} strokeWidth={2} />
      </button>
    );
  }

  return (
    <SingleWindowProjectPickerPopover
      projects={projects}
      align="end"
      listAriaLabel={t("singleWindow.newSessionProjectListAriaLabel")}
      renderTrigger={({ open }) => (
        <button
          type="button"
          className={`sw-icon-btn${open || isDraftActive ? " is-active" : ""}`}
          aria-label={t("singleWindow.newSessionButton")}
          title={t("singleWindow.newSessionButton")}
        >
          <Plus aria-hidden="true" size={15} strokeWidth={2} />
        </button>
      )}
      onSelectProject={onStartDraft}
      onRequestAddProject={onRequestAddProject}
    />
  );
}
