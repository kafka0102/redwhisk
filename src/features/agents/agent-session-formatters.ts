import {
  formatSessionStartupModel,
  getSessionStartupModelTooltip,
} from "../../shared/agent-models/agent-model-label";
import { isTerminalIssueStatus } from "../../shared/issues/issue-stages";
import type { AgentSessionListItem } from "./agent-session-commands";
import type { I18nMessages } from "../../shared/i18n/messages";

/**
 * Agent 是否「实际正在执行一轮 turn」。
 *
 * 判定依据是后端 `is_turn_running`（broadcaster 在 TurnStarted 时写 1，
 * turn 结束经 grace 收尾写 0），比 `issueStatus` 更能反映 agent 此刻的真实运行。
 * 仅当 `status === "running"` 且 `isTurnRunning === true` 时为真；
 * `isTurnRunning` 缺省（旧数据）视为非活跃，避免误报。
 *
 * 用于让 session card 在「issue 处于 review/completed 但 agent 仍在跑」的场景
 * （典型：完成流程 worktree 合并冲突，注入 prompt 后 agent 在解决冲突）
 * 优先按实际运行展示 running，而非静态 issue 状态。
 */
export function isAgentTurnActivelyRunning(
  session: AgentSessionListItem,
): boolean {
  return session.status === "running" && session.isTurnRunning === true;
}

export function formatSessionTitle(session: AgentSessionListItem): string {
  if (session.issueTitle) {
    return session.issueTitle;
  }
  return session.issueTitle ?? session.title ?? `Session #${session.sessionId}`;
}

export function formatSessionOutputLine(
  output: string | null | undefined,
): string {
  if (!output) {
    return "";
  }

  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    if (!isNonOutputLine(line)) {
      return line;
    }
  }

  return "";
}

function isNonOutputLine(line: string): boolean {
  const normalized = line.trim().toLowerCase();
  return (
    normalized === "working" ||
    normalized === "thinking" ||
    normalized === "working..." ||
    normalized === "thinking..." ||
    /^[>›]\s*/.test(line) ||
    /^input\s*[:：]/i.test(line) ||
    /^prompt\s*[:：]/i.test(line)
  );
}

export function resolveSessionBranchName(
  session: AgentSessionListItem,
): string | null {
  if (session.workspaceMode === "worktree") {
    return session.workspaceBranch ?? session.originBranch ?? null;
  }

  return session.originBranch ?? session.workspaceBranch ?? null;
}

export function formatSessionStatusLabel(
  messages: I18nMessages,
  session: AgentSessionListItem,
): string {
  if (session.status === "crashed") {
    return messages.agentsFeature.sessionCrashed;
  }

  if (session.status === "stopped") {
    return messages.agentsFeature.sessionStopped;
  }

  // agent 实际在跑 turn → running 文案优先，覆盖 issueStatus 的 review/completed。
  if (isAgentTurnActivelyRunning(session)) {
    return messages.agentsFeature.running;
  }

  if (session.issueStatus === "completed") {
    return messages.agentsFeature.done;
  }

  if (session.issueStatus === "cancelled") {
    return messages.agentsFeature.sessionClosed;
  }

  if (session.issueStatus === "review") {
    return messages.agentsFeature.review;
  }

  if (session.issueStatus === "running" && session.isTurnRunning === false) {
    return messages.agentsFeature.inProgress;
  }

  if (session.attention === "requested") {
    return messages.agentsFeature.attentionOutputComplete;
  }

  if (session.status === "running") {
    // 独立会话（issueStatus 为 null）在 turn 空闲时同样回落为「进行中」，避免误标为「运行中」。
    if (session.isTurnRunning === false) {
      return messages.agentsFeature.inProgress;
    }
    return messages.agentsFeature.running;
  }

  return messages.agentsFeature.sessionClosed;
}

export function getSessionStatusTone(session: AgentSessionListItem): string {
  if (session.status !== "running") {
    return "done";
  }

  if (session.attention === "requested") {
    return "attention";
  }

  // agent 实际在跑 turn → running 色调优先，覆盖 issueStatus 的 review/completed
  // （完成流程 worktree 合并冲突注入 prompt 后，issue 停在 review 但 agent 在跑）。
  if (isAgentTurnActivelyRunning(session)) {
    return "running";
  }

  if (
    isTerminalIssueStatus(session.issueStatus) ||
    session.issueStatus === "planning"
  ) {
    return "done";
  }

  if (session.issueStatus === "review") {
    return "review";
  }

  if (session.issueStatus === "blocked") {
    return "in-progress";
  }

  // 独立会话（issueStatus 为 null）与关联 running issue 一致：turn 空闲时展示进行中蓝点，不误标为运行中绿点。
  if (session.isTurnRunning === false) {
    return "in-progress";
  }

  return "running";
}

export function shouldShowRunningSpinner(
  session: AgentSessionListItem,
): boolean {
  const isTurnRunning =
    session.status === "running" &&
    (session.isTurnRunning ?? session.status === "running");

  if (!isTurnRunning || session.attention === "requested") {
    return false;
  }

  // agent 实际在跑 turn → 转圈优先，覆盖 issueStatus 的 review/completed。
  if (isAgentTurnActivelyRunning(session)) {
    return true;
  }

  return (
    session.issueStatus !== "review" &&
    !isTerminalIssueStatus(session.issueStatus) &&
    session.issueStatus !== "blocked" &&
    session.issueStatus !== "planning"
  );
}

export function shouldShowExplicitSessionStatus(
  session: AgentSessionListItem,
): boolean {
  return session.status === "crashed" || session.status === "stopped";
}

// 将毫秒处理时长格式化为秒级本地化字符串。不足 1 秒返回 "-"。
export function formatDuration(ms: number, locale: string): string {
  const totalSeconds = Math.floor(ms / 1000);
  if (totalSeconds <= 0) {
    return "-";
  }
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const isZh = locale === "zh";
  if (hours > 0) {
    return isZh
      ? `${hours}小时${minutes}分${seconds}秒`
      : `${hours}h ${minutes}m ${seconds}s`;
  }
  if (minutes > 0) {
    return isZh ? `${minutes}分${seconds}秒` : `${minutes}m ${seconds}s`;
  }
  return isZh ? `${seconds}秒` : `${seconds}s`;
}

/** 结束时间：仅 session 真正结束后返回 closedAt；运行中忽略 lastOutputAt。 */
export function getSessionEndedAt(
  session: AgentSessionListItem | null,
): number | null {
  if (!session || session.status === "running") {
    return null;
  }
  return session.closedAt;
}

function getSessionElapsedMs(
  session: AgentSessionListItem,
  now: number,
): number | null {
  const endedAt = session.status === "running" ? now : session.closedAt;
  if (endedAt == null) {
    return null;
  }
  const elapsedMs = endedAt - session.startedAt;
  if (elapsedMs <= 0) {
    return null;
  }
  return elapsedMs;
}

/**
 * 累计处理时长：json 由活跃时长心跳独占写入；TUI Codex 由 session log 同步写入
 * （已完成 turn 的 duration_ms，加上进行中 turn 自 task_started 起的墙钟）。
 * 累计值缺失或为 0 的存量会话走墙钟回退。
 */
function getAccumulatedProcessingMs(
  session: AgentSessionListItem,
): number | null {
  if (session.processingMs <= 0) {
    return null;
  }
  return session.processingMs;
}

// 详情区执行时长：累计处理时长 > 0 即取用，否则回退墙钟差（开始 → 结束/当前）。
export function formatProcessingDuration(
  session: AgentSessionListItem | null,
  locale: string,
  now: number = Date.now(),
): string {
  if (!session) {
    return "-";
  }
  const accumulatedMs = getAccumulatedProcessingMs(session);
  if (accumulatedMs != null) {
    return formatDuration(accumulatedMs, locale);
  }
  const elapsedMs = getSessionElapsedMs(session, now);
  if (elapsedMs == null) {
    return "-";
  }
  return formatDuration(elapsedMs, locale);
}

const SESSION_TOKEN_MILLION = 1_000_000;
const SESSION_TOKEN_THOUSAND = 1_000;

export function formatSessionTokenCount(
  value: number | null | undefined,
): string {
  if (value == null) {
    return "-";
  }
  if (value <= 0) {
    return "0K";
  }
  if (value >= SESSION_TOKEN_MILLION) {
    const millionths = Math.floor(value / 10_000) / 100;
    return `${millionths.toFixed(2)}M`;
  }
  if (value < SESSION_TOKEN_THOUSAND) {
    return "1K";
  }
  return `${Math.floor(value / SESSION_TOKEN_THOUSAND)}K`;
}

export function formatSessionTokenHitRate(
  input: number | null | undefined,
  cache: number | null | undefined,
): string {
  if (input == null || cache == null) {
    return "-";
  }
  const denominator = input + cache;
  if (denominator === 0) {
    return "0%";
  }
  return `${Math.round((cache / denominator) * 100)}%`;
}

export function buildSessionTokenInfoItems(
  session: AgentSessionListItem | null,
  t: (key: string) => string,
): Array<{ label: string; value: string }> {
  const dash = t("agentsFeature.dash");
  const labels = [
    t("agentsFeature.tokenTotal"),
    t("agentsFeature.tokenInput"),
    t("agentsFeature.tokenOutput"),
    t("agentsFeature.tokenCache"),
    t("agentsFeature.tokenCacheHitRate"),
  ];
  if (
    session?.tokenInput == null ||
    session.tokenOutput == null ||
    session.tokenCache == null
  ) {
    return labels.map((label) => ({ label, value: dash }));
  }
  const input = session.tokenInput;
  const output = session.tokenOutput;
  const cache = session.tokenCache;
  return [
    {
      label: labels[0],
      value: formatSessionTokenCount(input + output + cache),
    },
    { label: labels[1], value: formatSessionTokenCount(input) },
    { label: labels[2], value: formatSessionTokenCount(output) },
    { label: labels[3], value: formatSessionTokenCount(cache) },
    { label: labels[4], value: formatSessionTokenHitRate(input, cache) },
  ];
}

/**
 * 「运行参数」卡片条目：agent、模型、工作流技能、开发模式；
 * worktree 会话在开发模式之后补一行「分支目录」，展示 worktree 的完整本地路径。
 *
 * issue 详情右侧面板与 session side panel 共用这一份口径，避免两处实现漂移。
 */
export function buildRuntimeParameterItems(
  session: AgentSessionListItem | null,
  t: (key: string) => string,
): Array<{ label: string; value: string; title?: string }> {
  const none = t("agentsFeature.none");
  const items: Array<{ label: string; value: string; title?: string }> = [
    {
      label: t("agentsFeature.agent"),
      value: session?.agentProfileName?.trim() || none,
    },
    {
      label: t("agentsFeature.model"),
      value: formatSessionStartupModel(session, t("agentsFeature.dash")),
      title: getSessionStartupModelTooltip(session),
    },
    {
      label: t("agentsFeature.workflowSkill"),
      value: session?.workflowSkillName?.trim() || none,
    },
    {
      label: t("agentsFeature.developmentMode"),
      value: formatDevelopmentMode(session, t),
    },
  ];

  if (session?.workspaceMode === "worktree") {
    items.push({
      label: t("issues.worktreePath"),
      value: formatWorktreePath(session, none),
    });
  }

  return items;
}

function formatDevelopmentMode(
  session: AgentSessionListItem | null,
  t: (key: string) => string,
): string {
  if (!session?.workspaceMode) {
    return t("agentsFeature.none");
  }

  const branchName = session.workspaceBranch || session.originBranch || "-";
  if (session.workspaceMode === "current_branch") {
    return `${t("issues.currentBranch")} (${branchName})`;
  }

  return `${t("issues.worktree")} (${branchName})`;
}

function formatWorktreePath(
  session: AgentSessionListItem,
  none: string,
): string {
  return session.workspacePath?.trim() || session.workingDir?.trim() || none;
}
