import type { AgentType } from "../agents/agent-type";
import { invokeCommand } from "../commands/command-client";
import { subscribeTauriEvent } from "../tauri-event/use-tauri-event";

export type { AgentType } from "../agents/agent-type";

export type AgentSkillScope = "project" | "global";
export type AgentSkillRefreshStatus = "idle" | "loading" | "ready" | "failed";

export interface AgentSkillRecord {
  name: string;
  path: string;
  agentType: AgentType;
  scope: AgentSkillScope;
  projectId: number | null;
  sourceRoot: string;
  description: string | null;
  userInvocable: boolean;
  disableModelInvocation: boolean;
  overridesGlobal: boolean;
}

export interface ListAgentSkillsInput {
  agentType?: AgentType;
  projectId?: number | null;
  workspacePath?: string | null;
}

export interface RefreshAgentSkillsInput {
  projectId?: number | null;
  workspacePath?: string | null;
}

export interface RefreshAgentSkillsResult {
  changedCount: number;
}

export interface ReconcileSavedAgentSkillsInput {
  scope: AgentSkillScope;
  projectId?: number | null;
}

export interface AgentSkillListResponse {
  skills: AgentSkillRecord[];
  globalStatus: AgentSkillRefreshStatus;
  projectStatus: AgentSkillRefreshStatus;
  lastError: string | null;
}

export interface AgentSkillsUpdatedEvent {
  scope: AgentSkillScope;
  projectId: number | null;
  workspacePath: string | null;
}

export const AGENT_SKILLS_UPDATED_EVENT = "agent-skills-updated";

export function listAgentSkills(
  input: ListAgentSkillsInput,
): Promise<AgentSkillListResponse> {
  return invokeCommand<AgentSkillListResponse>("list_agent_skills", {
    input,
  });
}

export function refreshAgentSkills(
  input: RefreshAgentSkillsInput,
): Promise<RefreshAgentSkillsResult> {
  return invokeCommand<RefreshAgentSkillsResult>("refresh_agent_skills", {
    input,
  });
}

export function reconcileSavedAgentSkills(
  input: ReconcileSavedAgentSkillsInput,
): Promise<RefreshAgentSkillsResult> {
  return invokeCommand<RefreshAgentSkillsResult>(
    "reconcile_saved_agent_skills",
    {
      input,
    },
  );
}

export function subscribeAgentSkillsUpdated(
  handler: (event: AgentSkillsUpdatedEvent) => void,
): () => void {
  return subscribeTauriEvent<AgentSkillsUpdatedEvent>(
    AGENT_SKILLS_UPDATED_EVENT,
    handler,
  );
}
