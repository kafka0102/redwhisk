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

/**
 * 按顶栏「所有项目」下拉口径将项目列表分为非隐藏置顶、非隐藏普通与全局隐藏三组；
 * 全局隐藏项统一沉底（其中同时置顶的项仍排在未置顶隐藏项之前），同组内保持原有顺序。
 */
export function partitionProjectsForAllScope<
  T extends Pick<ProjectOrderCandidate, "pinnedAt" | "hiddenInAll">,
>(projects: readonly T[]): { pinned: T[]; normal: T[]; hidden: T[] } {
  const pinned: T[] = [];
  const normal: T[] = [];
  const hiddenPinned: T[] = [];
  const hiddenNormal: T[] = [];

  for (const project of projects) {
    // 先分流全局隐藏，确保置顶且隐藏的项目沉底并在隐藏区内保持置顶优先
    if (project.hiddenInAll) {
      if (project.pinnedAt != null) {
        hiddenPinned.push(project);
      } else {
        hiddenNormal.push(project);
      }
    } else if (project.pinnedAt != null) {
      pinned.push(project);
    } else {
      normal.push(project);
    }
  }

  return {
    pinned,
    normal,
    hidden: [...hiddenPinned, ...hiddenNormal],
  };
}

/** 返回与顶栏「所有项目」下拉一致的项目展示顺序：非隐藏置顶 → 非隐藏普通 → 全局隐藏（置顶优先）。 */
export function orderProjectsForAllScope<
  T extends Pick<ProjectOrderCandidate, "pinnedAt" | "hiddenInAll">,
>(projects: readonly T[]): T[] {
  const { pinned, normal, hidden } = partitionProjectsForAllScope(projects);
  return [...pinned, ...normal, ...hidden];
}
