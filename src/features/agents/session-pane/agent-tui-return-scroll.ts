import type { AgentType } from "../../../shared/agents/agent-type";
import type { AgentSessionStatus } from "../agent-session-commands";

/**
 * 具备完整 Turn Hook 能力的 TUI 智能体集合：
 * 其返回滚到底行为直接以 `isTurnRunning` 为事实源。
 */
export const TUI_TURN_HOOK_AGENT_TYPES: ReadonlySet<AgentType> =
  new Set<AgentType>(["codex", "grok", "antigravity"]);

export interface ResolveTuiScrollToBottomOnReturnInput {
  agentType: AgentType;
  sessionStatus?: AgentSessionStatus;
  isTurnRunning: boolean;
}

/**
 * 判断指定智能体是否支持基于 Turn Hook 的运行态判定。
 */
export function supportsTuiTurnRunningHook(agentType: AgentType): boolean {
  return TUI_TURN_HOOK_AGENT_TYPES.has(agentType);
}

/**
 * 解析 Agent TUI 视图切回时传给 `TerminalSurface` 的 `scrollToBottomOnReturn`：
 * - 有 Turn Hook 能力的智能体（`codex` / `grok` / `antigravity`）：直接返回 `isTurnRunning`。
 * - 无 Turn Hook 能力的智能体（如 `claude` / `claude_code` / `opencode`）：
 *   会话处于存活运行态（`running`）时返回 `undefined`（回退为比较离开前后输出序号是否前进）；
 *   非存活态（`stopped` / `closed` / `crashed` / `undefined`）一律返回 `false` 以保持离开前位置。
 */
export function resolveTuiScrollToBottomOnReturn({
  agentType,
  sessionStatus,
  isTurnRunning,
}: ResolveTuiScrollToBottomOnReturnInput): boolean | undefined {
  if (supportsTuiTurnRunningHook(agentType)) {
    return isTurnRunning;
  }

  if (sessionStatus === "running") {
    return undefined;
  }

  return false;
}
