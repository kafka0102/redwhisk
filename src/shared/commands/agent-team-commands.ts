import { invokeCommand } from "./command-client";

export type ToolPermission = "read_only" | "read_write";

export interface TeamMemberRecord {
  id: number;
  teamId: number;
  name: string;
  abbr: string;
  avatarColor: string;
  summary: string;
  agentProfileId: number | null;
  defaultModel: string | null;
  toolPermission: ToolPermission;
  instructions: string;
  sortOrder: number;
  requiredSkillIds: number[];
  availableSkillIds: number[];
  createdAt: number;
  updatedAt: number;
}

export interface AgentTeamRecord {
  id: number;
  name: string;
  description: string;
  isDefault: boolean;
  enableLeader: boolean;
  leaderMemberId: number | null;
  maxDispatchRounds: number;
  members: TeamMemberRecord[];
  runCount?: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface WorkflowNodeMemberRef {
  workflowId: number;
  workflowName: string;
  nodeId: string;
  nodeName: string;
}

export interface AgentTeamListResponse {
  teams: AgentTeamRecord[];
}

export interface GetAgentTeamInput {
  id: number;
}

export interface SaveTeamMemberInput {
  id?: number | null;
  clientKey?: string | null;
  name: string;
  abbr?: string;
  avatarColor?: string;
  summary?: string;
  agentProfileId?: number | null;
  defaultModel?: string | null;
  toolPermission?: ToolPermission;
  instructions?: string;
  requiredSkillIds?: number[];
  availableSkillIds?: number[];
}

export interface SaveAgentTeamInput {
  id?: number | null;
  name: string;
  description?: string;
  enableLeader?: boolean;
  leaderMemberId?: number | null;
  leaderClientKey?: string | null;
  maxDispatchRounds?: number;
  members?: SaveTeamMemberInput[];
}

export interface DuplicateAgentTeamInput {
  id: number;
}

export interface SetDefaultAgentTeamInput {
  id: number;
}

export interface GetAgentTeamDeleteImpactInput {
  id: number;
}

export interface AgentTeamDeleteImpact {
  teamId: number;
  isLastTeam: boolean;
  isDefault: boolean;
  boundWorkflowNames: string[];
}

export interface DeleteAgentTeamInput {
  id: number;
}

export interface GetTeamMemberDeleteImpactInput {
  teamId?: number | null;
  memberId: number;
}

export interface TeamMemberDeleteImpact {
  teamId: number;
  memberId: number;
  isLeader: boolean;
  workflowNodeRefs: WorkflowNodeMemberRef[];
}

export function listAgentTeams(): Promise<AgentTeamListResponse> {
  return invokeCommand<AgentTeamListResponse>("list_agent_teams");
}

export function getAgentTeam(
  input: GetAgentTeamInput,
): Promise<AgentTeamRecord> {
  return invokeCommand<AgentTeamRecord>("get_agent_team", { input });
}

export function saveAgentTeam(
  input: SaveAgentTeamInput,
): Promise<AgentTeamRecord> {
  return invokeCommand<AgentTeamRecord>("save_agent_team", { input });
}

export function duplicateAgentTeam(
  input: DuplicateAgentTeamInput,
): Promise<AgentTeamRecord> {
  return invokeCommand<AgentTeamRecord>("duplicate_agent_team", { input });
}

export function setDefaultAgentTeam(
  input: SetDefaultAgentTeamInput,
): Promise<AgentTeamRecord> {
  return invokeCommand<AgentTeamRecord>("set_default_agent_team", { input });
}

export function getAgentTeamDeleteImpact(
  input: GetAgentTeamDeleteImpactInput,
): Promise<AgentTeamDeleteImpact> {
  return invokeCommand<AgentTeamDeleteImpact>("get_agent_team_delete_impact", {
    input,
  });
}

export function deleteAgentTeam(input: DeleteAgentTeamInput): Promise<void> {
  return invokeCommand<void>("delete_agent_team", { input });
}

export function getTeamMemberDeleteImpact(
  input: GetTeamMemberDeleteImpactInput,
): Promise<TeamMemberDeleteImpact> {
  return invokeCommand<TeamMemberDeleteImpact>(
    "get_team_member_delete_impact",
    { input },
  );
}
