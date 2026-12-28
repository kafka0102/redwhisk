import {
  getProjectGitBranches,
  type ProjectGitBranchListResult,
} from "../issue-commands";
import {
  listAgentProfiles,
  type AgentProfileRecord,
} from "../../../shared/commands/agent-profile-commands";
import {
  listAgentTeams,
  type AgentTeamRecord,
} from "../../../shared/commands/agent-team-commands";
import {
  listWorkflowDefinitions,
  type WorkflowDefinitionRecord,
} from "../../../shared/commands/workflow-commands";
import {
  listSavedAgentSkills,
  type SavedAgentSkillRecord,
} from "../../../shared/agent-skills/managed-skill-commands";
import {
  getSkillUsageRanking,
  type SkillUsageRankingResponse,
} from "../../../shared/agent-skills/skill-usage-commands";
import { mergeAgentProfilesByDisplayOrder } from "../../../shared/agents/agent-profile-order";
import {
  getLastUsedAgentLaunch,
  type LastUsedAgentLaunchPreference,
} from "../../../shared/commands/agent-launch-preference-commands";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import {
  deduplicateSkillsById,
  resolveInitialTargetBranch,
  resolveInitialWorkspaceMode,
  resolveIssueRunInitialProfile,
  resolveMostRecentIssueWorkspaceMode,
  type IssueSessionHistoryCandidate,
} from "./issue-run-defaults";
import {
  hasLabelWorkflowLink,
  rankSkillsByLabels,
  rankWorkflowsByLabels,
  resolveInitialLaunchMode,
  resolveInitialSkillId,
  resolveInitialWorkflowId,
  resolveWorkflowDefaultTeamId,
  type LaunchMode,
} from "./smart-launch-model";
import type { IssueRunDialogIssue } from "./use-issue-run-dialog-state";

export interface LoadedIssueRunContext {
  profiles: AgentProfileRecord[];
  savedSkills: SavedAgentSkillRecord[];
  skillUsageRanking: SkillUsageRankingResponse | null;
  rememberedLaunch: LastUsedAgentLaunchPreference | null;
  initialLaunchMode: LaunchMode;
  initialProfileId: number | null;
  initialSkillId: number | null;
  workflows: WorkflowDefinitionRecord[];
  teams: AgentTeamRecord[];
  initialWorkflowId: number | null;
  initialTeamId: number | null;
  workflowError: string | null;
  workspaceMode: "current_branch" | "worktree";
  targetBranch: string;
  branchState: ProjectGitBranchListResult;
}

export async function loadIssueRunContext({
  projectId,
  issue,
  isReopen,
  projectDefaultWorkflowId,
  filterProfiles,
  pickDefaultProfile,
  listSessions,
  t,
}: {
  projectId: number;
  issue: IssueRunDialogIssue;
  isReopen: boolean;
  projectDefaultWorkflowId: number | null;
  filterProfiles: (
    profiles: readonly AgentProfileRecord[],
  ) => AgentProfileRecord[];
  pickDefaultProfile: (
    profiles: readonly AgentProfileRecord[],
  ) => AgentProfileRecord | null;
  listSessions: (
    projectId: number,
  ) => Promise<{ sessions: IssueSessionHistoryCandidate[] }>;
  t: (key: string, params?: Record<string, string>) => string;
}): Promise<LoadedIssueRunContext> {
  let capturedWorkflowError: string | null = null;
  const [
    projectProfilesResponse,
    globalProfilesResponse,
    sessionsResponse,
    branchesResponse,
    projectSavedSkillsResponse,
    globalSavedSkillsResponse,
    skillUsageRanking,
    lastUsedLaunch,
    workflowsResponse,
    teamsResponse,
  ] = await Promise.all([
    listAgentProfiles({ scope: "project", projectId }),
    listAgentProfiles({ scope: "global", projectId: null }),
    listSessions(projectId),
    getProjectGitBranches({ projectId }),
    listSavedAgentSkills({ scope: "project", projectId }),
    listSavedAgentSkills({ scope: "global", projectId: null }),
    getSkillUsageRanking({ scene: "issue_launch" }).catch(() => null),
    getLastUsedAgentLaunch().catch(() => null),
    listWorkflowDefinitions().catch((error: unknown) => {
      capturedWorkflowError = getCommandErrorMessage(
        error,
        t as Parameters<typeof getCommandErrorMessage>[1],
      );
      return { workflows: [] as WorkflowDefinitionRecord[] };
    }),
    listAgentTeams().catch((error: unknown) => {
      if (!capturedWorkflowError) {
        capturedWorkflowError = getCommandErrorMessage(
          error,
          t as Parameters<typeof getCommandErrorMessage>[1],
        );
      }
      return { teams: [] as AgentTeamRecord[] };
    }),
  ]);

  const orderedProfiles = mergeAgentProfilesByDisplayOrder(
    projectProfilesResponse.profiles,
    globalProfilesResponse.profiles,
  );
  const mergedProfiles = filterProfiles(orderedProfiles);
  const mergedSavedSkills = deduplicateSkillsById([
    ...projectSavedSkillsResponse.skills,
    ...globalSavedSkillsResponse.skills,
  ]);
  const lockedProfile = isReopen
    ? mergedProfiles.find(
        (profile) => profile.id === issue.linkedSessionAgentProfileId,
      )
    : null;
  const initialProfile =
    lockedProfile ??
    resolveIssueRunInitialProfile({
      profiles: mergedProfiles,
      sessions: sessionsResponse.sessions,
      rememberedProfileId: lastUsedLaunch?.agentProfileId,
      fallbackDefaultProfileId: pickDefaultProfile(mergedProfiles)?.id ?? null,
    });

  const loadedWorkflows = workflowsResponse.workflows;
  const loadedTeams = teamsResponse.teams;
  const rankedWorkflows = rankWorkflowsByLabels(loadedWorkflows, issue.labels);
  const initialWorkflowId = resolveInitialWorkflowId({
    recommendedIds: rankedWorkflows.recommendedIds,
    projectDefaultWorkflowId,
    workflows: rankedWorkflows.ordered,
  });
  const initialWorkflow =
    rankedWorkflows.ordered.find((w) => w.id === initialWorkflowId) ?? null;
  const rankedSkills = rankSkillsByLabels(mergedSavedSkills, issue.labels);
  const initialLaunchMode = resolveInitialLaunchMode({
    isReopen,
    recommendedWorkflowIds: rankedWorkflows.recommendedIds,
    hasWorkflowLoadError: capturedWorkflowError !== null,
    hasAnyLabelWorkflowLink: hasLabelWorkflowLink(issue.labels),
  });

  return {
    profiles: mergedProfiles,
    savedSkills: mergedSavedSkills,
    skillUsageRanking,
    rememberedLaunch: lastUsedLaunch,
    initialLaunchMode,
    initialProfileId: initialProfile?.id ?? null,
    initialSkillId: resolveInitialSkillId(rankedSkills.recommendedIds),
    workflows: loadedWorkflows,
    teams: loadedTeams,
    initialWorkflowId,
    initialTeamId: resolveWorkflowDefaultTeamId({
      workflow: initialWorkflow,
      teams: loadedTeams,
    }),
    workflowError: capturedWorkflowError
      ? t("issues.launchWorkflowLoadFailed", { message: capturedWorkflowError })
      : null,
    workspaceMode: resolveInitialWorkspaceMode({
      currentBranch: branchesResponse.currentBranch,
      recentWorkspaceMode: resolveMostRecentIssueWorkspaceMode(
        sessionsResponse.sessions,
      ),
    }),
    targetBranch: resolveInitialTargetBranch({
      currentBranch: branchesResponse.currentBranch,
      localBranches: branchesResponse.localBranches,
    }),
    branchState: branchesResponse,
  };
}
