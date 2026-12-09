import type { AllProjectsTerminalsSidebarGroup } from "../../features/terminals/all-projects-terminals-sidebar";
import type { ProjectTerminalsActivityState } from "../../features/terminals/project-terminals-activity-state";
import { getProjectIconColor } from "../../shared/project/project-icon-color";
import type { ProjectSummary } from "../app";
import { sortActiveTerminalProjectsByMru } from "./use-single-window-project-mru";

export function buildAllProjectsTerminalsGroups({
  projects,
  mruProjectIds,
  openedTerminalProjectIds,
  projectTerminalsStateByProjectId,
}: {
  projects: readonly ProjectSummary[];
  mruProjectIds: readonly number[];
  openedTerminalProjectIds: readonly number[];
  projectTerminalsStateByProjectId: Readonly<
    Record<number, ProjectTerminalsActivityState>
  >;
}): AllProjectsTerminalsSidebarGroup[] {
  const openedSet = new Set(openedTerminalProjectIds);
  const eligibleProjects = projects.filter((project) => {
    if (!openedSet.has(project.id) || project.hiddenInAll) {
      return false;
    }
    const terminalsState = projectTerminalsStateByProjectId[project.id];
    return (
      terminalsState?.terminalCards.some((card) => card.sessionId !== 0) ??
      false
    );
  });

  return sortActiveTerminalProjectsByMru(eligibleProjects, mruProjectIds).map(
    (project) => {
      const terminalsState = projectTerminalsStateByProjectId[project.id]!;
      return {
        projectId: project.id,
        projectName: project.name,
        projectPath: project.path,
        dotColor: getProjectIconColor(project),
        terminalCards: terminalsState.terminalCards.filter(
          (card) => card.sessionId !== 0,
        ),
      };
    },
  );
}

export function resolveActiveAllTerminalProjectId({
  isAllModeActive,
  pendingCreateProjectId,
  selectedAllProjectId,
  allGroups,
  openedTerminalProjectIds,
  mruProjectIds,
  projectById,
  projectTerminalsStateByProjectId,
}: {
  isAllModeActive: boolean;
  pendingCreateProjectId: number | null;
  selectedAllProjectId: number | null;
  allGroups: readonly AllProjectsTerminalsSidebarGroup[];
  openedTerminalProjectIds: readonly number[];
  mruProjectIds: readonly number[];
  projectById: ReadonlyMap<number, ProjectSummary>;
  projectTerminalsStateByProjectId: Readonly<
    Record<number, ProjectTerminalsActivityState>
  >;
}): number | null {
  if (!isAllModeActive) {
    return null;
  }
  if (
    pendingCreateProjectId !== null &&
    projectById.has(pendingCreateProjectId)
  ) {
    return pendingCreateProjectId;
  }
  if (
    selectedAllProjectId !== null &&
    allGroups.some((group) => group.projectId === selectedAllProjectId)
  ) {
    return selectedAllProjectId;
  }
  if (allGroups.length > 0) {
    return allGroups[0]!.projectId;
  }
  const hydratingOpenedProject = sortActiveTerminalProjectsByMru(
    openedTerminalProjectIds
      .map((id) => projectById.get(id))
      .filter(
        (project): project is ProjectSummary =>
          project !== undefined &&
          !project.hiddenInAll &&
          !(projectTerminalsStateByProjectId[project.id]?.hasHydrated ?? false),
      ),
    mruProjectIds,
  )[0];
  return hydratingOpenedProject?.id ?? null;
}

export function resolveActiveAllConfigId({
  activeAllProjectId,
  allGroups,
  projectTerminalsStateByProjectId,
}: {
  activeAllProjectId: number | null;
  allGroups: readonly AllProjectsTerminalsSidebarGroup[];
  projectTerminalsStateByProjectId: Readonly<
    Record<number, ProjectTerminalsActivityState>
  >;
}): number | null {
  if (activeAllProjectId === null) {
    return null;
  }
  const activeAllGroup =
    allGroups.find((group) => group.projectId === activeAllProjectId) ?? null;
  if (!activeAllGroup) {
    return null;
  }
  const selectedConfigId =
    projectTerminalsStateByProjectId[activeAllGroup.projectId]
      ?.selectedConfigId;
  return (
    activeAllGroup.terminalCards.find(
      (card) => card.configId === selectedConfigId,
    )?.configId ??
    activeAllGroup.terminalCards[0]?.configId ??
    null
  );
}

export function buildRenderedTerminalProjects({
  visitedProjectIds,
  isTerminalsView,
  isAllScope,
  singleScopeProject,
  openedTerminalProjectIds,
  pendingCreateProjectId,
  projectById,
}: {
  visitedProjectIds: readonly number[];
  isTerminalsView: boolean;
  isAllScope: boolean;
  singleScopeProject: ProjectSummary | null;
  openedTerminalProjectIds: readonly number[];
  pendingCreateProjectId: number | null;
  projectById: ReadonlyMap<number, ProjectSummary>;
}): ProjectSummary[] {
  const result: ProjectSummary[] = [];
  const seen = new Set<number>();

  const pushProjectById = (projectId: number | null) => {
    if (projectId === null || seen.has(projectId)) {
      return;
    }
    const project = projectById.get(projectId);
    if (project) {
      seen.add(projectId);
      result.push(project);
    }
  };

  for (const id of visitedProjectIds) {
    pushProjectById(id);
  }

  if (isTerminalsView) {
    if (singleScopeProject !== null) {
      pushProjectById(singleScopeProject.id);
    } else if (isAllScope) {
      for (const id of openedTerminalProjectIds) {
        pushProjectById(id);
      }
      pushProjectById(pendingCreateProjectId);
    }
  }

  return result;
}
