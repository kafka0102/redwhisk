import type { AllProjectsTerminalsSidebarGroup } from "../../features/terminals/all-projects-terminals-sidebar";
import type { ProjectTerminalsActivityState } from "../../features/terminals/project-terminals-activity-state";
import { getProjectIconColor } from "../../shared/project/project-icon-color";
import type { ProjectSummary } from "../app";
import { sortActiveTerminalProjectsByMru } from "./use-single-window-project-mru";

/** 单窗口终端宿主最多同时挂载的项目实例数（仅回收 React/xterm，不终止后端 PTY）。 */
const MAX_MOUNTED_TERMINAL_PROJECTS = 4;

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
  activeVisibleProjectId = null,
  actionTargetProjectId = null,
  projectTerminalsStateByProjectId,
  projectById,
  maxMountedProjects = MAX_MOUNTED_TERMINAL_PROJECTS,
}: {
  visitedProjectIds: readonly number[];
  isTerminalsView: boolean;
  isAllScope: boolean;
  singleScopeProject: ProjectSummary | null;
  openedTerminalProjectIds: readonly number[];
  pendingCreateProjectId: number | null;
  activeVisibleProjectId?: number | null;
  actionTargetProjectId?: number | null;
  projectTerminalsStateByProjectId?: Readonly<
    Record<number, ProjectTerminalsActivityState>
  >;
  projectById: ReadonlyMap<number, ProjectSummary>;
  maxMountedProjects?: number;
}): ProjectSummary[] {
  const orderedIds: number[] = [];
  const touchId = (projectId: number | null) => {
    if (projectId === null || !projectById.has(projectId)) {
      return;
    }
    const existingIndex = orderedIds.indexOf(projectId);
    if (existingIndex !== -1) {
      orderedIds.splice(existingIndex, 1);
    }
    orderedIds.push(projectId);
  };

  for (const id of visitedProjectIds) {
    touchId(id);
  }

  if (isTerminalsView) {
    if (singleScopeProject !== null) {
      touchId(singleScopeProject.id);
    } else if (isAllScope) {
      for (const id of openedTerminalProjectIds) {
        const project = projectById.get(id);
        if (!project || project.hiddenInAll) {
          continue;
        }
        const terminalsState = projectTerminalsStateByProjectId?.[id];
        const hydratedAndEmpty =
          terminalsState?.hasHydrated === true &&
          !terminalsState.terminalCards.some((card) => card.sessionId !== 0);
        if (hydratedAndEmpty && id !== pendingCreateProjectId) {
          continue;
        }
        touchId(id);
      }
      touchId(pendingCreateProjectId);
    }
  }

  touchId(actionTargetProjectId);
  touchId(activeVisibleProjectId);

  const protectedIds = new Set<number>();
  if (activeVisibleProjectId !== null) {
    protectedIds.add(activeVisibleProjectId);
  }
  if (pendingCreateProjectId !== null) {
    protectedIds.add(pendingCreateProjectId);
  }
  if (actionTargetProjectId !== null) {
    protectedIds.add(actionTargetProjectId);
  }

  while (orderedIds.length > maxMountedProjects) {
    const evictIndex = orderedIds.findIndex((id) => !protectedIds.has(id));
    if (evictIndex === -1) {
      break;
    }
    orderedIds.splice(evictIndex, 1);
  }

  return orderedIds.map((id) => projectById.get(id)!);
}
