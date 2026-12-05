import type {
  SubagentRosterEntry,
  SubagentStatus,
} from "./message-stream-types";

/** 供右侧 Subagent 面板、主区卡片与独立 Tab 使用的展示模型。 */
export interface SubagentDisplayItem {
  subagentId: string;
  title: string;
  status: SubagentStatus;
  isRunning: boolean;
  latestSummary: string | null;
  lastActivityOrder: number;
  endedOrder: number | null;
  startedAtMs: number | null;
  endedAtMs: number | null;
  ordinal: number;
}

const ENDED_PRESERVED_STATUSES: ReadonlySet<SubagentStatus> = new Set([
  "failed",
  "stopped",
  "completed",
]);

/** 状态排序优先级：running → 0，waiting/queued → 1，已结束态 → 2。 */
export function getSubagentStatusPriority(status: SubagentStatus): 0 | 1 | 2 {
  if (status === "running") {
    return 0;
  }
  if (status === "waiting" || status === "queued") {
    return 1;
  }
  return 2;
}

/** 根据花名册条目与父 Turn 运行状态解析最终展示状态。 */
export function resolveSubagentStatus(
  entry: SubagentRosterEntry,
  turnRunning: boolean,
): SubagentStatus {
  if (entry.ended) {
    if (entry.status && ENDED_PRESERVED_STATUSES.has(entry.status)) {
      return entry.status;
    }
    return "ended";
  }
  if (entry.status === "waiting" || entry.status === "queued") {
    return entry.status;
  }
  if (entry.live || turnRunning) {
    return "running";
  }
  return "ended";
}

/** 按状态优先级升序、同优先级内按结束/活跃序位倒序排列（纯函数）。 */
export function sortSubagents(
  items: readonly SubagentDisplayItem[],
): SubagentDisplayItem[] {
  return [...items].sort((a, b) => {
    const priorityA = getSubagentStatusPriority(a.status);
    const priorityB = getSubagentStatusPriority(b.status);
    if (priorityA !== priorityB) {
      return priorityA - priorityB;
    }
    const orderA =
      priorityA === 2
        ? (a.endedOrder ?? a.lastActivityOrder ?? 0)
        : (a.lastActivityOrder ?? 0);
    const orderB =
      priorityB === 2
        ? (b.endedOrder ?? b.lastActivityOrder ?? 0)
        : (b.lastActivityOrder ?? 0);
    return orderB - orderA;
  });
}

/** 将花名册折叠列表转换为去重标题且按优先级排序的展示列表。 */
export function buildSortedSubagentItems(
  roster: readonly SubagentRosterEntry[],
  turnRunning: boolean,
  fallbackName: (ordinal: number) => string,
): SubagentDisplayItem[] {
  const titleCounts = new Map<string, number>();
  const items: SubagentDisplayItem[] = roster.map((entry, index) => {
    const ordinal = index + 1;
    const baseTitle =
      firstNonEmptyLine(entry.title) || firstNonEmptyLine(entry.prompt);
    let title: string;
    if (baseTitle) {
      const count = (titleCounts.get(baseTitle) ?? 0) + 1;
      titleCounts.set(baseTitle, count);
      title = count === 1 ? baseTitle : `${baseTitle} ${count}`;
    } else {
      title = fallbackName(ordinal);
    }
    const status = resolveSubagentStatus(entry, turnRunning);
    return {
      subagentId: entry.id,
      title,
      status,
      isRunning: status === "running",
      latestSummary: entry.latestSummary ?? null,
      lastActivityOrder: entry.lastActivityOrder ?? 0,
      endedOrder: entry.endedOrder ?? null,
      startedAtMs: entry.startedAtMs ?? null,
      endedAtMs: entry.endedAtMs ?? null,
      ordinal,
    };
  });
  return sortSubagents(items);
}

/** 判断右侧边栏是否需要展示 Subagent Tab。 */
export function shouldShowSubagentSidePanelTab(
  subagents: readonly (SubagentDisplayItem | SubagentRosterEntry)[],
): boolean {
  return subagents.length > 0;
}

/** 格式化子智能体运行经过时间；无效或倒挂时间戳返回 null。 */
export function formatSubagentElapsed(
  startedAtMs: number | null | undefined,
  endedAtMs: number | null | undefined,
  nowMs: number,
): string | null {
  if (
    startedAtMs == null ||
    !Number.isFinite(startedAtMs) ||
    startedAtMs <= 0
  ) {
    return null;
  }
  let referenceMs: number;
  if (endedAtMs != null) {
    if (
      !Number.isFinite(endedAtMs) ||
      endedAtMs <= 0 ||
      endedAtMs < startedAtMs
    ) {
      return null;
    }
    referenceMs = endedAtMs;
  } else {
    if (!Number.isFinite(nowMs) || nowMs < startedAtMs) {
      return null;
    }
    referenceMs = nowMs;
  }
  const elapsedMs = referenceMs - startedAtMs;
  if (elapsedMs < 1000) {
    return "<1s";
  }
  const totalSeconds = Math.floor(elapsedMs / 1000);
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  const totalMinutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (totalMinutes < 60) {
    return `${totalMinutes}m ${String(seconds).padStart(2, "0")}s`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours}h ${String(minutes).padStart(2, "0")}m`;
}

/** 状态对应的 i18n 文案键。 */
export const SUBAGENT_STATUS_I18N_KEY: Record<SubagentStatus, string> = {
  running: "agentsFeature.subagentStatusRunning",
  waiting: "agentsFeature.subagentStatusWaiting",
  queued: "agentsFeature.subagentStatusQueued",
  completed: "agentsFeature.subagentStatusCompleted",
  failed: "agentsFeature.subagentStatusFailed",
  stopped: "agentsFeature.subagentStatusStopped",
  ended: "agentsFeature.subagentStatusEnded",
};

/** 状态对应的微点 CSS 类名。 */
export function getSubagentStatusDotClass(status: SubagentStatus): string {
  if (status === "running") {
    return "agents-subagent-dot agents-subagent-dot--running";
  }
  if (status === "waiting" || status === "queued") {
    return "agents-subagent-dot agents-subagent-dot--waiting";
  }
  if (status === "failed" || status === "stopped") {
    return "agents-subagent-dot agents-subagent-dot--failed";
  }
  return "agents-subagent-dot agents-subagent-dot--completed";
}

function firstNonEmptyLine(value: string | null | undefined): string {
  if (!value) {
    return "";
  }
  for (const line of value.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return "";
}
