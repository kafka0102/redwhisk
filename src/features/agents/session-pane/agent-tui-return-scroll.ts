import type { AgentType } from "../../../shared/agents/agent-type";
import type {
  AgentSessionAttention,
  AgentSessionStatus,
  IssueStatus,
} from "../agent-session-commands";

/**
 * 具备完整 Turn Hook 能力的 TUI 智能体集合：
 * 其返回滚到底行为直接以 `isTurnRunning` 为事实源。
 */
export const TUI_TURN_HOOK_AGENT_TYPES: ReadonlySet<AgentType> =
  new Set<AgentType>(["codex", "grok", "antigravity"]);

export interface ResolveTuiScrollToBottomOnReturnInput {
  agentType?: AgentType;
  sessionStatus?: AgentSessionStatus;
  issueStatus?: IssueStatus | null;
  isTurnRunning: boolean;
  attention?: AgentSessionAttention;
  isReadOnly?: boolean;
}

/**
 * 判断指定智能体是否支持基于 Turn Hook 的运行态判定。
 */
export function supportsTuiTurnRunningHook(agentType: AgentType): boolean {
  return TUI_TURN_HOOK_AGENT_TYPES.has(agentType);
}

/**
 * 解析 Agent TUI 视图切回或窗口重聚焦时传给 `TerminalSurface` 的 `scrollToBottomOnReturn`：
 * - 只读、待确认提问/审批（`attention === "requested"`）或非 `running` 进程态一律返回 `false`。
 * - 有 Turn Hook 能力的智能体（`codex` / `grok` / `antigravity`）或省略 `agentType`：直接返回 `isTurnRunning`。
 * - 无 Turn Hook 能力的智能体（如 `claude` / `claude_code` / `opencode`，后端 `is_turn_running` 恒为 `false`）：
 *   显式待确认（`issueStatus === "review"`）或省略 `sessionStatus` 时返回 `false`；
 *   其余存活 `running` 态返回 `undefined`（回退为比较离开前后输出序号是否前进）。
 */
export function resolveTuiScrollToBottomOnReturn({
  agentType,
  sessionStatus,
  issueStatus,
  isTurnRunning,
  attention = "none",
  isReadOnly = false,
}: ResolveTuiScrollToBottomOnReturnInput): boolean | undefined {
  if (isReadOnly || attention === "requested") {
    return false;
  }
  if (sessionStatus !== undefined && sessionStatus !== "running") {
    return false;
  }
  if (agentType === undefined || supportsTuiTurnRunningHook(agentType)) {
    return isTurnRunning;
  }
  if (issueStatus === "review" || sessionStatus === undefined) {
    return false;
  }
  return undefined;
}
