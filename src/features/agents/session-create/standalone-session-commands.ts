import { isAgentProfileTypeVisible } from "../../../shared/agents/agent-profile-visibility";
import type { AgentType } from "../../../shared/agents/agent-type";
import { invokeCommand } from "../../../shared/commands/command-client";

export type LaunchAgentScope = "project" | "global";
export type LaunchAgentDisplayMode = "json" | "tui";

export interface LaunchAgentProfile {
  id: number;
  name: string;
  agentType: AgentType;
  scope: LaunchAgentScope;
  projectId: number | null;
  displayMode: LaunchAgentDisplayMode;
  enabled: boolean;
  displayOrder: number;
}

interface LaunchAgentProfileListResponse {
  profiles: LaunchAgentProfile[];
}

export interface LaunchGitBranchListResult {
  currentBranch: string;
  localBranches: string[];
  hasWorktreeInclude?: boolean;
}

export async function listVisibleEnabledAgentProfiles(
  projectId: number,
): Promise<LaunchAgentProfile[]> {
  const [projectRes, globalRes] = await Promise.all([
    invokeCommand<LaunchAgentProfileListResponse>("list_agent_profiles", {
      input: { scope: "project", projectId },
    }),
    invokeCommand<LaunchAgentProfileListResponse>("list_agent_profiles", {
      input: { scope: "global", projectId: null },
    }),
  ]);

  return [...projectRes.profiles, ...globalRes.profiles]
    .filter(
      (profile) =>
        isAgentProfileTypeVisible(profile.agentType) &&
        profile.enabled === true,
    )
    .sort((left, right) => left.displayOrder - right.displayOrder);
}

export function getLaunchProjectGitBranches(
  projectId: number,
): Promise<LaunchGitBranchListResult> {
  return invokeCommand<LaunchGitBranchListResult>("get_project_git_branches", {
    input: { projectId },
  });
}
