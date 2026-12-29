import type { AgentType } from "../../../shared/agents/agent-type";
import type { I18nMessages } from "../../../shared/i18n/messages";
import type { AgentSessionListItem } from "../agent-session-commands";
import {
  formatSessionStatusLabel,
  formatSessionTitle,
  resolveSessionBranchName,
} from "../agent-session-formatters";
import {
  EMPTY_EXECUTION_ATTENTION_CONTEXT,
  getExecutionSessionCategory,
  isExecutionSessionActivelyRunning,
  isSessionWaitingConfirmation,
  type ExecutionAttentionContext,
} from "./execution-attention";

export type ExecutionKind = "team" | "agent" | "chat";
export type ExecutionCardStatusTone =
  | "confirm"
  | "running"
  | "in-progress"
  | "done";

export interface ExecutionDisplayMeta {
  kind: ExecutionKind;
  stageLabel?: string | null;
  teamName?: string | null;
  activeMemberAgentType?: AgentType | null;
  activeNodeStatus?: string | null;
  teamActivelyRunning?: boolean | null;
}

export interface ExecutionCardViewModel {
  kind: ExecutionKind;
  projectName: string;
  title: string;
  statusTone: ExecutionCardStatusTone;
  agentType: AgentType;
  stageLabel: string | null;
  worktreeLabel: string | null;
  fullWorktreeBranch: string | undefined;
  metaText: string;
  issueBadge: string | null;
}

export interface ResolveExecutionCardViewModelInput {
  session: AgentSessionListItem;
  projectName?: string;
  executionMeta?: ExecutionDisplayMeta | null;
  attentionContext?: ExecutionAttentionContext;
}

/**
 * 解析执行卡片形态：优先取外部注入的 `executionMeta.kind`，
 * 否则按关联 Issue / 单 Agent 执行 / 工作流节点推导 `"agent"`，独立自由会话推导 `"chat"`。
 */
export function resolveExecutionKind(
  session: AgentSessionListItem,
  executionMeta?: ExecutionDisplayMeta | null,
): ExecutionKind {
  if (executionMeta?.kind) {
    return executionMeta.kind;
  }
  if (
    session.issueId != null ||
    session.sessionKind === "single_execution" ||
    session.sessionKind === "workflow_node"
  ) {
    return "agent";
  }
  return "chat";
}

function resolveActiveTone(
  session: AgentSessionListItem,
  executionMeta?: ExecutionDisplayMeta | null,
): "running" | "in-progress" {
  return isExecutionSessionActivelyRunning(session, executionMeta)
    ? "running"
    : "in-progress";
}

function resolveStatusTone(
  session: AgentSessionListItem,
  attentionContext: ExecutionAttentionContext,
  executionMeta?: ExecutionDisplayMeta | null,
): ExecutionCardStatusTone {
  const category = getExecutionSessionCategory(session, attentionContext);
  if (category === "completed") {
    return "done";
  }
  if (
    executionMeta?.activeNodeStatus === "waiting_approval" ||
    executionMeta?.activeNodeStatus === "failed"
  ) {
    return "confirm";
  }
  if (category === "confirm") {
    return "confirm";
  }
  if (category === "running") {
    return resolveActiveTone(session, executionMeta);
  }
  if (session.status !== "running") {
    return "done";
  }
  return isSessionWaitingConfirmation(session, attentionContext)
    ? "confirm"
    : resolveActiveTone(session, executionMeta);
}

/**
 * 判断执行卡片当前是否处于橘红色待确认态，与侧栏 `resolveStatusTone` 共享唯一真源。
 */
export function isExecutionCardConfirmStatus(
  session: AgentSessionListItem,
  attentionContext: ExecutionAttentionContext = EMPTY_EXECUTION_ATTENTION_CONTEXT,
  executionMeta?: ExecutionDisplayMeta | null,
): boolean {
  return (
    resolveStatusTone(session, attentionContext, executionMeta) === "confirm"
  );
}

/**
 * 解析执行卡片无障碍状态文本：
 * - 非 team 卡片直接复用会话状态标签；
 * - team 卡片按 viewModel.statusTone 映射小队实时状态，避免误读已关闭的锚点会话。
 */
export function formatExecutionCardStatusLabel(
  messages: I18nMessages,
  t: (key: string) => string,
  session: AgentSessionListItem,
  viewModel: Pick<ExecutionCardViewModel, "kind" | "statusTone">,
): string {
  if (viewModel.kind !== "team") {
    return formatSessionStatusLabel(messages, session);
  }
  switch (viewModel.statusTone) {
    case "confirm":
      return t("agentsFeature.workflowRun.runStatusWaitingApproval");
    case "running":
      return messages.agentsFeature.running;
    case "in-progress":
      return session.issueStatus === "review"
        ? messages.agentsFeature.review
        : messages.agentsFeature.inProgress;
    case "done":
      return session.issueStatus === "cancelled"
        ? messages.agentsFeature.sessionClosed
        : messages.agentsFeature.done;
  }
}

/**
 * 将会话与可选小队执行元信息映射为左侧 3 行执行卡片的纯视图模型。
 */
export function resolveExecutionCardViewModel({
  session,
  projectName,
  executionMeta,
  attentionContext = EMPTY_EXECUTION_ATTENTION_CONTEXT,
}: ResolveExecutionCardViewModelInput): ExecutionCardViewModel {
  const kind = resolveExecutionKind(session, executionMeta);
  const resolvedProjectName = projectName ?? session.projectName;
  const title = formatSessionTitle(session);
  const statusTone = resolveStatusTone(
    session,
    attentionContext,
    executionMeta,
  );
  const agentType =
    kind === "team" && executionMeta?.activeMemberAgentType
      ? executionMeta.activeMemberAgentType
      : session.agentType;

  const stageLabel =
    kind === "team" ? executionMeta?.stageLabel?.trim() || null : null;

  const rawBranch = resolveSessionBranchName(session)?.trim() || null;
  const fullWorktreeBranch =
    rawBranch && rawBranch !== "main" ? rawBranch : undefined;
  const worktreeLabel = fullWorktreeBranch ?? null;

  const metaParts: string[] = [];
  if (stageLabel) {
    metaParts.push(stageLabel);
  }
  if (worktreeLabel) {
    metaParts.push(worktreeLabel);
  }

  return {
    kind,
    projectName: resolvedProjectName,
    title,
    statusTone,
    agentType,
    stageLabel,
    worktreeLabel,
    fullWorktreeBranch,
    metaText: metaParts.join(" · "),
    issueBadge: session.issueNumber != null ? `#${session.issueNumber}` : null,
  };
}
