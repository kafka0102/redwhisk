import type { AgentType } from "../../../shared/agents/agent-type";
import type { AgentSessionListItem } from "../agent-session-commands";
import {
  formatSessionTitle,
  resolveSessionBranchName,
} from "../agent-session-formatters";
import {
  EMPTY_EXECUTION_ATTENTION_CONTEXT,
  getExecutionSessionCategory,
  isSessionWaitingConfirmation,
  type ExecutionAttentionContext,
} from "./execution-attention";

export type ExecutionKind = "team" | "agent" | "chat";
export type ExecutionCardStatusTone = "confirm" | "running" | "done";

export interface ExecutionDisplayMeta {
  kind: ExecutionKind;
  stageLabel?: string | null;
  teamName?: string | null;
  activeMemberAgentType?: AgentType | null;
  activeNodeStatus?: string | null;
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

const MAX_WORKTREE_LABEL_LENGTH = 24;

function truncateWorktreeBranch(branch: string): string {
  if (branch.length <= MAX_WORKTREE_LABEL_LENGTH) {
    return branch;
  }
  return `${branch.slice(0, MAX_WORKTREE_LABEL_LENGTH - 1)}…`;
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

function resolveStatusTone(
  session: AgentSessionListItem,
  attentionContext: ExecutionAttentionContext,
  executionMeta?: ExecutionDisplayMeta | null,
): ExecutionCardStatusTone {
  const category = getExecutionSessionCategory(session, attentionContext);
  if (category === "completed") {
    return "done";
  }
  if (executionMeta?.activeNodeStatus === "waiting_approval") {
    return "confirm";
  }
  if (category === "confirm") {
    return "confirm";
  }
  if (category === "running") {
    return "running";
  }
  if (session.status !== "running") {
    return "done";
  }
  return isSessionWaitingConfirmation(session, attentionContext)
    ? "confirm"
    : "running";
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
  const worktreeLabel = fullWorktreeBranch
    ? truncateWorktreeBranch(fullWorktreeBranch)
    : null;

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
