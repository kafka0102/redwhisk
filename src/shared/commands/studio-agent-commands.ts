import type { AgentType } from "../agents/agent-type";
import { invokeCommand } from "./command-client";

export interface AgentProfileProbeStatus {
  profileId: number;
  available: boolean;
  version: string | null;
  errorMessage: string | null;
}

export interface DiscoveredLocalAgentCli {
  agentType: AgentType;
  displayName: string;
  command: string;
  version: string | null;
}

export interface DiscoverLocalAgentClisResponse {
  profileStatuses: AgentProfileProbeStatus[];
  unconfiguredClis: DiscoveredLocalAgentCli[];
}

export interface GetAgentProfileDeleteImpactInput {
  id: number;
}

export interface AgentProfileTeamMemberRef {
  teamId: number;
  teamName: string;
  memberId: number;
  memberName: string;
}

export interface AgentProfileDeleteImpact {
  profileId: number;
  isLastProfile: boolean;
  activeSessionCount: number;
  teamMemberRefs: AgentProfileTeamMemberRef[];
}

export function discoverLocalAgentClis(): Promise<DiscoverLocalAgentClisResponse> {
  return invokeCommand<DiscoverLocalAgentClisResponse>(
    "discover_local_agent_clis",
  );
}

export function getAgentProfileDeleteImpact(
  input: GetAgentProfileDeleteImpactInput,
): Promise<AgentProfileDeleteImpact> {
  return invokeCommand<AgentProfileDeleteImpact>(
    "get_agent_profile_delete_impact",
    { input },
  );
}
