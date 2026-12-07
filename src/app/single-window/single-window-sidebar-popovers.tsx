import { ChevronDown, Pin, Plus } from "lucide-react";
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
  globalRunningCount: number;
  onSelectProjectScope: (scope: SingleWindowProjectScope) => void;
  onRequestAddProject: () => void;
}

export function ProjectScopePopover({
  projects,
  projectScope,
  currentProject,
  globalRunningCount,
  onSelectProjectScope,
  onRequestAddProject,
}: ProjectScopePopoverProps): ReactElement {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const isAllScope = projectScope === "all";

  const filteredProjects = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) {
      return projects;
    }
    return projects.filter((project) =>
      project.name.toLowerCase().includes(query),
    );
  }, [projects, search]);

  const firstUnpinnedIndex = useMemo(() => {
    const hasPinned = filteredProjects.some(
      (project) => project.pinnedAt != null,
    );
    const hasUnpinned = filteredProjects.some(
      (project) => project.pinnedAt == null,
    );
    if (!hasPinned || !hasUnpinned) {
      return -1;
    }
    return filteredProjects.findIndex((project) => project.pinnedAt == null);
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
        className="sw-project-trigger"
        aria-label={
          currentProject
            ? `${currentProject.name} (${t("singleWindow.projectFilterAriaLabel")})`
            : t("singleWindow.allProjects")
        }
      >
        {currentProject ? (
          <span
            aria-hidden="true"
            className="sw-project-dot"
            style={{ backgroundColor: getProjectIconColor(currentProject) }}
          />
        ) : null}
        <span className="sw-project-trigger__label">
          {currentProject ? currentProject.name : t("singleWindow.allProjects")}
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
        className="sw-popover"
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
          <span className="sw-menu-item__meta">
            {t("singleWindow.runningCountLabel", {
              count: globalRunningCount,
            })}
          </span>
        </button>
        <div className="sw-popover-divider" />
        <div className="sw-popover-list">
          {filteredProjects.length > 0 ? (
            filteredProjects.map((project, index) => {
              const isPinned = project.pinnedAt != null;
              const isHidden = Boolean(project.hiddenInAll);
              return (
                <Fragment key={project.id}>
                  {index === firstUnpinnedIndex ? (
                    <div className="sw-popover-divider" />
                  ) : null}
                  <button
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
                      {isPinned ? (
                        <Pin
                          aria-hidden="true"
                          size={12}
                          strokeWidth={1.9}
                          className="sw-menu-item__pin-icon"
                        />
                      ) : null}
                    </span>
                    {isHidden ? (
                      <span className="sw-menu-item__meta sw-menu-item__hidden-tag">
                        {t("singleWindow.hiddenInAllBadge")}
                      </span>
                    ) : null}
                  </button>
                </Fragment>
              );
            })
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
