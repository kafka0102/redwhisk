import { invokeCommand } from "../../shared/commands/command-client";
import type {
  AgentSlashCommand,
  AgentSlashCommandSource,
} from "./agent-stream-types";

export type { AgentSlashCommand, AgentSlashCommandSource };

export type AgentSlashCommandAvailability =
  | "ready"
  | "pending_connection"
  | "unsupported";

export interface ListAgentSlashCommandsInput {
  projectId: number;
  sessionId?: number | null;
  agentProfileId?: number | null;
  workspacePath?: string | null;
}

export interface ListAgentSlashCommandsResponse {
  commands: AgentSlashCommand[];
  availability: AgentSlashCommandAvailability;
}

export function listAgentSlashCommands(
  input: ListAgentSlashCommandsInput,
): Promise<ListAgentSlashCommandsResponse> {
  return invokeCommand<ListAgentSlashCommandsResponse>(
    "list_agent_slash_commands",
    { input },
  );
}
