import { Plus } from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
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
import { orderProjectsForAllScope } from "../../shared/project/project-order";
import type { ProjectSummary } from "../app";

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

export interface SingleWindowProjectPickerPopoverProps {
  projects: ProjectSummary[];
  listAriaLabel: string;
  align?: "start" | "center" | "end";
  renderTrigger: (state: { open: boolean }) => ReactElement;
  onSelectProject: (projectId: number) => void;
  onRequestAddProject: () => void;
}

/** 列表在上、底部关键词搜索且支持方向键与回车选中的项目选择器 Popover。 */
export function SingleWindowProjectPickerPopover({
  projects,
  listAriaLabel,
  align = "end",
  renderTrigger,
  onSelectProject,
  onRequestAddProject,
}: SingleWindowProjectPickerPopoverProps): ReactElement {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const listRef = useRef<HTMLDivElement | null>(null);
  const shouldScrollHighlightedRef = useRef(false);

  const orderedProjects = useMemo(
    () => orderProjectsForAllScope(projects),
    [projects],
  );

  const filteredProjects = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) {
      return orderedProjects;
    }
    return orderedProjects.filter((project) =>
      project.name.toLowerCase().includes(query),
    );
  }, [orderedProjects, search]);

  const effectiveHighlightIndex =
    filteredProjects.length === 0
      ? -1
      : Math.min(highlightedIndex, filteredProjects.length - 1);

  useEffect(() => {
    if (!shouldScrollHighlightedRef.current) {
      return;
    }
    shouldScrollHighlightedRef.current = false;
    listRef.current
      ?.querySelector<HTMLElement>('[data-highlighted="true"]')
      ?.scrollIntoView?.({ block: "nearest" });
  }, [effectiveHighlightIndex]);

  function handleOpenChange(nextOpen: boolean) {
    shouldScrollHighlightedRef.current = false;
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
    onSelectProject(projectId);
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
      shouldScrollHighlightedRef.current = true;
      setHighlightedIndex((current) => (current + 1) % filteredProjects.length);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      shouldScrollHighlightedRef.current = true;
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
      <PopoverTrigger render={renderTrigger({ open })} />
      <PopoverContent
        side="bottom"
        align={align}
        sideOffset={4}
        className="sw-popover"
        onKeyDown={handleKeyDown}
      >
        <div
          ref={listRef}
          role="listbox"
          aria-label={listAriaLabel}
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
                onMouseEnter={() => {
                  shouldScrollHighlightedRef.current = false;
                  setHighlightedIndex(index);
                }}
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
            shouldScrollHighlightedRef.current = false;
            setSearch(event.target.value);
            setHighlightedIndex(0);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
