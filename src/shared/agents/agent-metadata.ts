import type { AgentType } from "./agent-type";

export type IpcAgentType = Exclude<AgentType, "claude_code">;

const DEFAULT_AGENT_COMMANDS: Record<AgentType, string> = {
  codex: "codex",
  claude: "claude",
  claude_code: "claude",
  opencode: "opencode",
  grok: "grok",
  deepseek: "dsh",
  antigravity: "agy",
};

const AGENT_DISPLAY_NAMES: Record<string, string> = {
  codex: "Codex",
  claude: "Claude Code",
  claude_code: "Claude Code",
  opencode: "OpenCode",
  grok: "Grok",
  deepseek: "DeepSeek",
  antigravity: "Antigravity",
};

/** 返回各智能体类型对应的默认可执行命令名（切类型时同步命令框）。 */
export function getDefaultAgentCommand(agentType: AgentType): string {
  return DEFAULT_AGENT_COMMANDS[agentType];
}

/** 将后端或前端智能体类型标识格式化为用户可见的产品名称。 */
export function formatAgentDisplayName(agentType: string): string {
  return AGENT_DISPLAY_NAMES[agentType] ?? agentType;
}

/** 将前端历史别名 `claude_code` 归一化为跨 Tauri 边界的 `AgentType`。 */
export function normalizeIpcAgentType(agentType: AgentType): IpcAgentType {
  return agentType === "claude_code" ? "claude" : agentType;
}
