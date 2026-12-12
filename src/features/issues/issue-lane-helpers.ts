import {
  type IssueRecord,
  type IssueStatus,
  type IssueStatusTotals,
} from "./issue-commands";
import type { IssueBoardRecord } from "./issue-mirror-commands";
import { toBoardRecord } from "./issue-mirror-fields";
import { ISSUE_PAGE_SIZE } from "./issue-activity-types";

const ISSUE_STATUSES: readonly IssueStatus[] = [
  "planning",
  "backlog",
  "running",
  "review",
  "blocked",
  "completed",
  "cancelled",
];

interface LaneLoadState {
  /** 已为该甬道加载的条数，作为下一页的 offset。 */
  loadedCount: number;
  hasMore: boolean;
  isLoadingMore: boolean;
}

type LaneLoadStateMap = Record<IssueStatus, LaneLoadState>;

type LaneTotalsMap = Record<IssueStatus, number>;

const ISSUE_STATUS_RANK: Record<IssueStatus, number> = {
  planning: 0,
  backlog: 1,
  running: 2,
  review: 3,
  blocked: 4,
  completed: 5,
  cancelled: 6,
};

function getIssueStatusFallbackLabel(
  status: IssueStatus,
  messages: {
    issues: {
      backlog: string;
      inProgress: string;
      review: string;
      done: string;
    };
  },
): string {
  const coreLabels: Partial<Record<IssueStatus, string>> = {
    backlog: messages.issues.backlog,
    running: messages.issues.inProgress,
    review: messages.issues.review,
    completed: messages.issues.done,
  };
  return coreLabels[status] ?? status;
}

const INITIAL_LANE_TOTALS: LaneTotalsMap = ISSUE_STATUSES.reduce(
  (acc, status) => {
    acc[status] = 0;
    return acc;
  },
  {} as LaneTotalsMap,
);

const INITIAL_LANE_LOAD_STATE: LaneLoadStateMap = ISSUE_STATUSES.reduce(
  (acc, status) => {
    acc[status] = { loadedCount: 0, hasMore: false, isLoadingMore: false };
    return acc;
  },
  {} as LaneLoadStateMap,
);

/** 把后端返回的各状态总数落到甬道计数；后端未返回时按已加载条数兜底。 */
function deriveLaneTotals(
  statusTotals: IssueStatusTotals | undefined,
  issues: IssueRecord[],
): LaneTotalsMap {
  if (statusTotals) {
    return {
      planning: statusTotals.planning,
      backlog: statusTotals.backlog,
      running: statusTotals.running,
      review: statusTotals.review,
      blocked: statusTotals.blocked,
      completed: statusTotals.completed,
      cancelled: statusTotals.cancelled,
    };
  }
  return ISSUE_STATUSES.reduce((acc, status) => {
    acc[status] = issues.filter((issue) => issue.status === status).length;
    return acc;
  }, {} as LaneTotalsMap);
}

/**
 * 单个 Issue 状态发生迁移（含新增/删除）时，按 (prev, next) 平移甬道总数。
 * prev 与 next 状态相同（如仅编辑内容）时为空操作。
 */
function shiftLaneTotals(
  totals: LaneTotalsMap,
  prev: IssueRecord | null | undefined,
  next: IssueRecord | null | undefined,
): LaneTotalsMap {
  if (prev?.status === next?.status) {
    return totals;
  }
  const result = { ...totals };
  if (prev) {
    result[prev.status] = Math.max(0, result[prev.status] - 1);
  }
  if (next) {
    result[next.status] = result[next.status] + 1;
  }
  return result;
}

/** 根据首屏/重载返回的扁平列表，计算每个甬道的分页状态；`pageLimit` 为本次请求的每状态上限。 */
function computeLaneLoadState(
  issues: IssueRecord[],
  pageLimit: number = ISSUE_PAGE_SIZE,
): LaneLoadStateMap {
  return ISSUE_STATUSES.reduce((acc, status) => {
    const count = issues.filter((issue) => issue.status === status).length;
    acc[status] = {
      loadedCount: count,
      hasMore: count >= pageLimit,
      isLoadingMore: false,
    };
    return acc;
  }, {} as LaneLoadStateMap);
}

/** 追加下一页数据，按 id 去重后按状态进入时间重排，与后端 ORDER BY 一致。 */
function mergeIssues(
  current: readonly IssueBoardRecord[],
  next: readonly IssueRecord[],
): IssueBoardRecord[] {
  const incoming = next.map((issue) => toBoardRecord(issue));
  const existingIds = new Set(current.map((issue) => issue.id));
  return sortIssuesByStatusChangedAtDesc([
    ...current,
    ...incoming.filter((issue) => !existingIds.has(issue.id)),
  ]);
}

/**
 * 按状态进入时间降序排序，与后端 `ORDER BY status_changed_at DESC,
 * created_at DESC, id DESC`（跨项目再按项目 id 升序）对齐；保证跨页合并顺序稳定。
 */
function sortIssuesByStatusChangedAtDesc<T extends IssueRecord>(
  issues: readonly T[],
): T[] {
  return [...issues].sort((left, right) => {
    if (left.statusChangedAt !== right.statusChangedAt) {
      return right.statusChangedAt - left.statusChangedAt;
    }
    if (left.createdAt !== right.createdAt) {
      return right.createdAt - left.createdAt;
    }
    // 跨项目聚合时与后端 `compare_board_records` 对齐：时间戳全同先按项目 id 升序。
    if (left.projectId !== right.projectId) {
      return left.projectId - right.projectId;
    }
    return right.id - left.id;
  });
}

export {
  type LaneLoadState,
  type LaneLoadStateMap,
  type LaneTotalsMap,
  ISSUE_STATUS_RANK,
  INITIAL_LANE_TOTALS,
  INITIAL_LANE_LOAD_STATE,
  getIssueStatusFallbackLabel,
  deriveLaneTotals,
  shiftLaneTotals,
  computeLaneLoadState,
  mergeIssues,
  sortIssuesByStatusChangedAtDesc,
};
