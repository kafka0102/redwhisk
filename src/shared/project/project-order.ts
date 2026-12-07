export interface ProjectOrderCandidate {
  id: number;
  name: string;
  createdAt?: number;
  pinnedAt?: number | null;
  lastIssueActivityAt?: number | null;
  hiddenInAll?: boolean;
}

function effectiveActivityAt(project: ProjectOrderCandidate): number {
  return project.lastIssueActivityAt ?? project.createdAt ?? 0;
}

function compareProjectsByPriority(
  left: ProjectOrderCandidate,
  right: ProjectOrderCandidate,
): number {
  if (left.pinnedAt != null || right.pinnedAt != null) {
    if (left.pinnedAt == null) {
      return 1;
    }
    if (right.pinnedAt == null) {
      return -1;
    }
    const pinnedDiff = right.pinnedAt - left.pinnedAt;
    if (pinnedDiff !== 0) {
      return pinnedDiff;
    }
  }

  const activityDiff = effectiveActivityAt(right) - effectiveActivityAt(left);
  if (activityDiff !== 0) {
    return activityDiff;
  }

  const createdDiff = (right.createdAt ?? 0) - (left.createdAt ?? 0);
  if (createdDiff !== 0) {
    return createdDiff;
  }

  const nameDiff = left.name.localeCompare(right.name);
  if (nameDiff !== 0) {
    return nameDiff;
  }

  return left.id - right.id;
}

export function sortProjectsByPriority<T extends ProjectOrderCandidate>(
  projects: readonly T[],
): T[] {
  return [...projects].sort(compareProjectsByPriority);
}

export function sortProjectsForManagement<T extends ProjectOrderCandidate>(
  projects: readonly T[],
  hiddenAtEntryIds: ReadonlySet<number>,
): T[] {
  const visible: T[] = [];
  const hidden: T[] = [];
  for (const project of projects) {
    if (hiddenAtEntryIds.has(project.id)) {
      hidden.push(project);
    } else {
      visible.push(project);
    }
  }
  return [
    ...sortProjectsByPriority(visible),
    ...sortProjectsByPriority(hidden),
  ];
}

export function mergeProjectPreservingOrder<T extends ProjectOrderCandidate>(
  projects: readonly T[],
  nextProject: T,
): T[] {
  const remaining = projects.filter((project) => project.id !== nextProject.id);
  return sortProjectsByPriority([nextProject, ...remaining]);
}
