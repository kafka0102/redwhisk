import { useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";

import {
  Empty,
  EmptyTitle,
  Input,
  Table,
  TableBody,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui";
import type { ProjectSummary } from "../../app/app";
import { getCommandErrorMessage } from "../../shared/commands/command-error";
import {
  deleteProject,
  removeProjectFromList,
  setProjectGlobalVisibility,
  setProjectPinned,
} from "../../shared/commands/project-management-commands";
import { useI18n } from "../../shared/i18n/i18n";
import { sortProjectsForManagement } from "../../shared/project/project-order";
import { ProjectRemoveConfirmDialog } from "../../shared/project/project-remove-confirm-dialog";
import { SettingsProjectsTableRow } from "./settings-projects-table-row";

type ProjectVisibilityFilter = "all" | "visible" | "hidden";
type UpdatedProjectRecord = Awaited<
  ReturnType<typeof setProjectGlobalVisibility>
>;

export interface SettingsProjectsPanelProps {
  projects: ProjectSummary[];
  onProjectUpdated?: (project: ProjectSummary) => void;
  onProjectRemoved?: (projectId: number) => void;
  onOpenProjectGeneral: (projectId: number) => void;
}

function toUpdatedProjectSummary(
  previous: ProjectSummary,
  record: UpdatedProjectRecord,
): ProjectSummary {
  return {
    id: record.id,
    name: record.name,
    path: record.repoPath ?? previous.path,
    worktreeLocation: record.worktreeLocation ?? previous.worktreeLocation,
    worktreeSetupCommand:
      record.worktreeSetupCommand ?? previous.worktreeSetupCommand,
    recentOpenedAt:
      typeof record.lastOpenedAt === "number"
        ? `Opened ${new Date(record.lastOpenedAt).toLocaleString()}`
        : previous.recentOpenedAt,
    status: previous.status,
    hiddenInAll: Boolean(record.hiddenInAll),
    pinnedAt: record.pinnedAt ?? null,
    lastIssueActivityAt: record.lastIssueActivityAt ?? null,
    defaultWorkflowId: record.defaultWorkflowId ?? null,
    createdAt: record.createdAt ?? previous.createdAt,
    codeWorkspaces: record.codeWorkspaces ?? previous.codeWorkspaces,
  };
}

function matchesVisibilityFilter(
  project: ProjectSummary,
  filter: ProjectVisibilityFilter,
): boolean {
  if (filter === "visible") {
    return !project.hiddenInAll;
  }
  if (filter === "hidden") {
    return Boolean(project.hiddenInAll);
  }
  return true;
}

function matchesSearchQuery(
  project: ProjectSummary,
  normalizedQuery: string,
): boolean {
  if (normalizedQuery.length === 0) {
    return true;
  }
  return (
    project.name.toLowerCase().includes(normalizedQuery) ||
    project.path.toLowerCase().includes(normalizedQuery)
  );
}

export function SettingsProjectsPanel({
  projects,
  onProjectUpdated,
  onProjectRemoved,
  onOpenProjectGeneral,
}: SettingsProjectsPanelProps) {
  const { t } = useI18n();
  // 进入页面时一次性采集全局隐藏集合，当前页切换隐藏时行位置保持原地不动，
  // 待切离菜单或视图并重新挂载后再自然沉底。
  const [hiddenAtEntryIds] = useState<ReadonlySet<number>>(
    () =>
      new Set(
        projects
          .filter((project) => project.hiddenInAll)
          .map((project) => project.id),
      ),
  );
  const [syncedProjectsProp, setSyncedProjectsProp] = useState(projects);
  const [projectOverrides, setProjectOverrides] = useState<
    ReadonlyMap<number, ProjectSummary>
  >(() => new Map());
  const [removedProjectIds, setRemovedProjectIds] = useState<
    ReadonlySet<number>
  >(() => new Set());

  if (projects !== syncedProjectsProp) {
    setSyncedProjectsProp(projects);
    setProjectOverrides(new Map());
    setRemovedProjectIds(new Set());
  }

  const [filter, setFilter] = useState<ProjectVisibilityFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const pendingIdsRef = useRef<Set<number>>(new Set());
  const [pendingProjectIds, setPendingProjectIds] = useState<
    ReadonlySet<number>
  >(() => new Set());
  const [removingProject, setRemovingProject] = useState<ProjectSummary | null>(
    null,
  );

  const effectiveProjects = useMemo(
    () =>
      projects
        .filter((project) => !removedProjectIds.has(project.id))
        .map((project) => projectOverrides.get(project.id) ?? project),
    [projects, projectOverrides, removedProjectIds],
  );

  const orderedProjects = useMemo(
    () => sortProjectsForManagement(effectiveProjects, hiddenAtEntryIds),
    [effectiveProjects, hiddenAtEntryIds],
  );

  const totalCount = orderedProjects.length;
  const hiddenCount = orderedProjects.filter((project) =>
    Boolean(project.hiddenInAll),
  ).length;
  const visibleCount = totalCount - hiddenCount;

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredProjects = useMemo(
    () =>
      orderedProjects.filter(
        (project) =>
          matchesVisibilityFilter(project, filter) &&
          matchesSearchQuery(project, normalizedQuery),
      ),
    [filter, normalizedQuery, orderedProjects],
  );

  const firstHiddenIndex = filteredProjects.findIndex((project) =>
    hiddenAtEntryIds.has(project.id),
  );
  const dividerRowId =
    firstHiddenIndex > 0 ? filteredProjects[firstHiddenIndex].id : null;

  async function runRowMutation(
    projectId: number,
    action: () => Promise<void>,
  ): Promise<void> {
    if (pendingIdsRef.current.has(projectId)) {
      return;
    }
    pendingIdsRef.current.add(projectId);
    setPendingProjectIds(new Set(pendingIdsRef.current));
    setActionError(null);
    try {
      await action();
    } catch (error: unknown) {
      setActionError(getCommandErrorMessage(error, t));
    } finally {
      pendingIdsRef.current.delete(projectId);
      setPendingProjectIds(new Set(pendingIdsRef.current));
    }
  }

  function applyUpdatedProject(
    previous: ProjectSummary,
    record: UpdatedProjectRecord,
  ): void {
    const nextSummary = toUpdatedProjectSummary(previous, record);
    setProjectOverrides((current) => {
      const next = new Map(current);
      next.set(nextSummary.id, nextSummary);
      return next;
    });
    onProjectUpdated?.(nextSummary);
  }

  async function handleToggleVisibility(
    project: ProjectSummary,
    nextHiddenInAll: boolean,
  ): Promise<void> {
    await runRowMutation(project.id, async () => {
      const updated = await setProjectGlobalVisibility({
        projectId: project.id,
        hiddenInAll: nextHiddenInAll,
      });
      applyUpdatedProject(project, updated);
    });
  }

  async function handleTogglePinned(project: ProjectSummary): Promise<void> {
    const nextPinned = project.pinnedAt == null;
    await runRowMutation(project.id, async () => {
      const updated = await setProjectPinned({
        projectId: project.id,
        pinned: nextPinned,
      });
      applyUpdatedProject(project, updated);
    });
  }

  const filterOptions: ReadonlyArray<{
    value: ProjectVisibilityFilter;
    label: string;
  }> = [
    {
      value: "all",
      label: t("settings.projects.filterAll", { count: totalCount }),
    },
    {
      value: "visible",
      label: t("settings.projects.filterVisible", { count: visibleCount }),
    },
    {
      value: "hidden",
      label: t("settings.projects.filterHidden", { count: hiddenCount }),
    },
  ];

  return (
    <>
      <div className="settings-projects-toolbar">
        <div
          className="settings-scope-filter"
          role="group"
          aria-label={t("settings.projects.filterLabel")}
        >
          {filterOptions.map((option) => (
            <button
              key={option.value}
              type="button"
              className="settings-scope-filter__button"
              aria-pressed={filter === option.value}
              onClick={() => setFilter(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>

        <div className="settings-projects-toolbar__search">
          <Search
            aria-hidden="true"
            size={14}
            className="settings-projects-toolbar__search-icon"
          />
          <Input
            type="search"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            aria-label={t("settings.projects.searchLabel")}
            placeholder={t("settings.projects.searchPlaceholder")}
            className="h-8 pl-7 text-xs"
          />
        </div>
      </div>

      {actionError ? (
        <p className="text-xs text-destructive" role="alert">
          {actionError}
        </p>
      ) : null}

      {orderedProjects.length === 0 ? (
        <Empty className="min-h-40 border border-border">
          <EmptyTitle>{t("settings.projects.emptyTitle")}</EmptyTitle>
          <p className="m-0 max-w-md text-xs text-muted-foreground">
            {t("settings.projects.emptyDescription")}
          </p>
        </Empty>
      ) : filteredProjects.length === 0 ? (
        <Empty className="min-h-40 border border-border">
          <EmptyTitle>{t("settings.projects.noMatchTitle")}</EmptyTitle>
          <p className="m-0 max-w-md text-xs text-muted-foreground">
            {t("settings.projects.noMatchDescription")}
          </p>
        </Empty>
      ) : (
        <div className="min-w-0 overflow-x-auto rounded-[var(--radius-card)] border border-border bg-card">
          <Table
            aria-label={t("settings.projects.tableLabel")}
            className="min-w-[740px] [&_td]:text-sm [&_th]:text-sm"
          >
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>{t("settings.projects.columnProject")}</TableHead>
                <TableHead className="w-32">
                  {t("settings.projects.columnLastIssueActivity")}
                </TableHead>
                <TableHead className="w-36">
                  {t("settings.projects.columnGlobalVisibility")}
                </TableHead>
                <TableHead className="w-28">
                  {t("settings.projects.columnPin")}
                </TableHead>
                <TableHead className="w-40">
                  {t("settings.projects.columnActions")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredProjects.map((project) => (
                <SettingsProjectsTableRow
                  key={project.id}
                  project={project}
                  isDividerRow={project.id === dividerRowId}
                  isRowPending={pendingProjectIds.has(project.id)}
                  onToggleVisibility={(target, nextHiddenInAll) => {
                    void handleToggleVisibility(target, nextHiddenInAll);
                  }}
                  onTogglePinned={(target) => {
                    void handleTogglePinned(target);
                  }}
                  onOpenProjectGeneral={onOpenProjectGeneral}
                  onRequestRemove={setRemovingProject}
                />
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <ProjectRemoveConfirmDialog
        open={removingProject !== null}
        projectName={removingProject?.name ?? ""}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setRemovingProject(null);
          }
        }}
        onConfirm={async (purgeHistory) => {
          if (!removingProject) {
            return;
          }
          const targetId = removingProject.id;
          if (purgeHistory) {
            await deleteProject({ projectId: targetId });
          } else {
            await removeProjectFromList({ projectId: targetId });
          }
          setRemovedProjectIds((current) => {
            const next = new Set(current);
            next.add(targetId);
            return next;
          });
          onProjectRemoved?.(targetId);
        }}
      />
    </>
  );
}
