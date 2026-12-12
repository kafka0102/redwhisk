import type { TFunction } from "i18next";

import { formatAgentDisplayName } from "../../../shared/agents/agent-metadata";
import { isAgentProfileTypeVisible } from "../../../shared/agents/agent-profile-visibility";
import type { AgentType } from "../../../shared/agents/agent-type";
import type { AgentCommandCheckResult } from "../../../shared/commands/agent-profile-commands";
import type { TuiHookAgentKind } from "../../../shared/commands/tui-hook-commands";

export const AGENT_NAME_MAX_LENGTH = 20;

const ALL_AGENT_TYPE_OPTIONS = [
  { value: "codex", label: "Codex" },
  { value: "claude", label: "Claude Code" },
  { value: "opencode", label: "OpenCode" },
  { value: "grok", label: "Grok" },
  { value: "deepseek", label: "DeepSeek" },
  { value: "antigravity", label: "Antigravity" },
] as const satisfies ReadonlyArray<{ value: AgentType; label: string }>;

export const STUDIO_AGENT_TYPE_OPTIONS = ALL_AGENT_TYPE_OPTIONS.filter(
  (option) => isAgentProfileTypeVisible(option.value),
);

export function isTuiHookSupportedAgent(
  agentType: AgentType,
): agentType is TuiHookAgentKind {
  return (
    agentType === "codex" || agentType === "grok" || agentType === "antigravity"
  );
}

export function formatAgentVersionLabel(
  version: string | null | undefined,
): string {
  const trimmed = version?.trim() ?? "";
  if (trimmed.length === 0) {
    return "";
  }
  return trimmed.startsWith("v") || /\s/.test(trimmed)
    ? trimmed
    : `v${trimmed}`;
}

export function toCommandName(commandPath: string): string {
  const trimmed = commandPath.trim();
  if (trimmed.length === 0) {
    return "";
  }
  const normalized = trimmed.replace(/\\/g, "/");
  const parts = normalized.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? trimmed;
}

export function formatCommandTestSuccessMessage({
  result,
  fallbackAgentType,
  testedCommand,
  t,
}: {
  result: AgentCommandCheckResult;
  fallbackAgentType: AgentType;
  testedCommand: string;
  t: TFunction;
}): string {
  const verifiedName = formatAgentDisplayName(
    result.detectedAgentType ?? fallbackAgentType,
  );
  const versionOutput = result.versionOutput?.trim();
  return versionOutput
    ? t("settings.commandVerifiedWithVersion", {
        agentName: verifiedName,
        versionOutput,
      })
    : t("settings.commandVerified", {
        agentName: verifiedName,
        commandName: toCommandName(testedCommand),
      });
}
