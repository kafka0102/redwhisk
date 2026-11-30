import type { AgentDisplayMode } from "./settings-commands";
import type { AgentType } from "../agents/agent-session-commands";

// ADR-0020 / ADR-0047 / ADR-0048 / ADR-0063：displayMode 按 RedWhisk 是否已接入 JSON 解析器决定。
// codex/claude/opencode/grok/antigravity 均已接入结构化（json）解析 → 默认 json 且可在
// json/tui 间切换（表单展示切换控件）。deepseek 只有 json，不能切到 tui。
export interface DisplayModeDefaults {
  defaultMode: AgentDisplayMode;
  canSwitch: boolean;
}

export function getDisplayModeDefaults(
  agentType: AgentType,
): DisplayModeDefaults {
  switch (agentType) {
    case "codex":
    case "claude":
    case "claude_code":
    case "opencode":
    case "grok":
    case "antigravity":
      return { defaultMode: "json", canSwitch: true };
    case "deepseek":
      return { defaultMode: "json", canSwitch: false };
  }
}

// 表单内切换 agentType 时，决定下一个 displayMode：
// - 全部 provider 均可切换：若当前是 tui 则保留 tui，否则回到默认 json。
// - 若未来出现不可切换的 provider，则强制回退其 defaultMode。
// 不直接复用 getDisplayModeDefaults.defaultMode 是因为「切换可保留已有 tui 选择」
// 比「每次切回可切换类型都丢掉 tui」更符合用户预期。
export function resolveDisplayModeOnAgentTypeChange(
  nextAgentType: AgentType,
  currentDisplayMode: AgentDisplayMode,
): AgentDisplayMode {
  const resolved = getDisplayModeDefaults(nextAgentType);
  if (!resolved.canSwitch) {
    return resolved.defaultMode;
  }
  return currentDisplayMode === "tui" ? "tui" : resolved.defaultMode;
}
