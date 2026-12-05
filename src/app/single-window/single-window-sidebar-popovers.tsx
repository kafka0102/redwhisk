import { ChevronDown, Plus } from "lucide-react";
import {
  useMemo,
  useState,
  type KeyboardEvent,
  type ReactElement,
} from "react";

import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useI18n } from "../../shared/i18n/i18n";
import { getProjectIconColor } from "../../shared/project/project-icon-color";
import type { ProjectSummary } from "../app";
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
            filteredProjects.map((project) => (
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
                    style={{ backgroundColor: getProjectIconColor(project) }}
                  />
                  <span className="sw-menu-item__label">{project.name}</span>
                </span>
              </button>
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

function isImeKeyboardEvent(event: {
  isComposing?: boolean;
  keyCode?: number;
  key?: string;
}): boolean {
  return (
    event.isComposing === true ||
    event.keyCode === 229 ||
    event.key === "Process" ||
    event.key === "Unidentified"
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
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [highlightedIndex, setHighlightedIndex] = useState(0);

  const filteredProjects = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) {
      return projects;
    }
    return projects.filter((project) =>
      project.name.toLowerCase().includes(query),
    );
  }, [projects, search]);

  const effectiveHighlightIndex =
    filteredProjects.length === 0
      ? -1
      : Math.min(highlightedIndex, filteredProjects.length - 1);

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

  function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen);
    if (nextOpen) {
      setHighlightedIndex(0);
    } else {
      setSearch("");
      setHighlightedIndex(0);
    }
  }

  function handleSelectProject(projectId: number) {
    handleOpenChange(false);
    onStartDraft(projectId);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (isImeKeyboardEvent(event.nativeEvent)) {
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      handleOpenChange(false);
      return;
    }
    if (filteredProjects.length === 0) {
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setHighlightedIndex((current) => (current + 1) % filteredProjects.length);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setHighlightedIndex(
        (current) =>
          (current - 1 + filteredProjects.length) % filteredProjects.length,
      );
      return;
    }
    if (event.key === "Enter" && effectiveHighlightIndex >= 0) {
      event.preventDefault();
      const target = filteredProjects[effectiveHighlightIndex];
      if (target) {
        handleSelectProject(target.id);
      }
    }
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        className={`sw-icon-btn${open || isDraftActive ? " is-active" : ""}`}
        aria-label={t("singleWindow.newSessionButton")}
        title={t("singleWindow.newSessionButton")}
      >
        <Plus aria-hidden="true" size={15} strokeWidth={2} />
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="end"
        sideOffset={4}
        className="sw-popover"
        onKeyDown={handleKeyDown}
      >
        <div
          role="listbox"
          aria-label={t("singleWindow.newSessionProjectListAriaLabel")}
          className="sw-popover-list"
        >
          {filteredProjects.length > 0 ? (
            filteredProjects.map((project, index) => (
              <button
                key={project.id}
                type="button"
                role="option"
                aria-selected={index === effectiveHighlightIndex}
                data-highlighted={
                  index === effectiveHighlightIndex ? "true" : undefined
                }
                className="sw-menu-item"
                onMouseEnter={() => setHighlightedIndex(index)}
                onClick={() => handleSelectProject(project.id)}
              >
                <span className="sw-menu-item__main">
                  <span
                    aria-hidden="true"
                    className="sw-project-dot"
                    style={{ backgroundColor: getProjectIconColor(project) }}
                  />
                  <span className="sw-menu-item__label">{project.name}</span>
                </span>
              </button>
            ))
          ) : (
            <div className="sw-popover-empty">
              <p>
                {projects.length === 0
                  ? t("singleWindow.noProjectsAvailable")
                  : t("singleWindow.noMatchingProjects")}
              </p>
              {projects.length === 0 ? (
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
              ) : null}
            </div>
          )}
        </div>
        <div className="sw-popover-divider" />
        <Input
          type="text"
          autoFocus
          className="sw-popover-search"
          aria-label={t("singleWindow.searchProjectPlaceholder")}
          placeholder={t("singleWindow.searchProjectPlaceholder")}
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setHighlightedIndex(0);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
