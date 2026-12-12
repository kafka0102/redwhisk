import type { AgentType } from "../agents/agent-type";
import { invokeCommand } from "./command-client";
import {
  listAgentProfiles,
  type AgentDisplayMode,
  type AgentProfileListResponse,
  type AgentProfileRecord,
  type AgentScope,
  type ListAgentProfilesInput,
} from "./standalone-agent-session-commands";

export type {
  AgentDisplayMode,
  AgentProfileListResponse,
  AgentProfileRecord,
  AgentScope,
  ListAgentProfilesInput,
};
export { listAgentProfiles };

export interface SaveAgentProfileInput {
  id?: number;
  name: string;
  agentType: AgentType;
  command: string;
  scope: AgentScope;
  projectId?: number | null;
  mode: string;
  dangerous: boolean;
  defaultSkill: string;
  promptTemplate: string;
  displayMode: AgentDisplayMode;
  enabled: boolean;
}

// ADR-0020：参数预览入参。与 Rust `PreviewAgentCommandArgsInput` 一一对应（camelCase）。
export interface PreviewAgentCommandArgsInput {
  agentType: AgentType;
  command: string;
  mode: string;
  dangerous: boolean;
}

export interface DeleteAgentProfileInput {
  id: number;
}

export interface SaveAgentDisplayOrderInput {
  profileIds: number[];
}

export interface AgentCommandCheckResult {
  command: string;
  detectedAgentType?: AgentType;
  versionOutput?: string;
}

export interface TestAgentCommandInput {
  agentType: AgentType;
  command: string;
}

export function detectCodexCommand(): Promise<AgentCommandCheckResult> {
  return invokeCommand<AgentCommandCheckResult>("detect_codex_command");
}

export function testAgentCommand(
  input: TestAgentCommandInput,
): Promise<AgentCommandCheckResult> {
  return invokeCommand<AgentCommandCheckResult>("test_agent_command", {
    input,
  });
}

export function saveAgentProfile(
  input: SaveAgentProfileInput,
): Promise<AgentProfileRecord> {
  return invokeCommand<AgentProfileRecord>("save_agent_profile", {
    input,
  });
}

// ADR-0020：预览某 profile 启动时附带的命令行参数（不含命令本身）。
// codex/claude 在 dangerous 下返回非空参数；opencode/grok 当前为空（占位 descriptor）。
export function previewAgentCommandArgs(
  input: PreviewAgentCommandArgsInput,
): Promise<string[]> {
  return invokeCommand<string[]>("preview_agent_command_args", {
    input,
  });
}

export function saveAgentDisplayOrder(
  input: SaveAgentDisplayOrderInput,
): Promise<void> {
  return invokeCommand("save_agent_display_order", {
    input,
  });
}

export function deleteAgentProfile(
  input: DeleteAgentProfileInput,
): Promise<void> {
  return invokeCommand("delete_agent_profile", {
    input,
  });
}
