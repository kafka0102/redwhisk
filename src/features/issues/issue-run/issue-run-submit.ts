import {
  getIssueWorktreeStatus,
  startAgentSession,
  type IssueRecord,
  type StartAgentSessionResult,
  type WorkspaceMode,
} from "../issue-commands";
import type { AgentProfileRecord } from "../../../shared/commands/agent-profile-commands";
import type { SavedAgentSkillRecord } from "../../../shared/agent-skills/managed-skill-commands";
import { buildRunPromptPreview } from "./run-prompt-builder";
import type {
  DirectLaunchPayload,
  LaunchMode,
  WorkflowLaunchPayload,
  WorkflowNodeOverride,
  WorkflowTransitionLaunchResolution,
} from "./smart-launch-model";

export interface SubmitIssueRunLaunchInput {
  projectId: number;
  issue: Pick<IssueRecord, "id" | "title" | "description" | "attachments">;
  isReopen: boolean;
  linkedSessionId: number | null;
  launchMode: LaunchMode;
  workspaceMode: WorkspaceMode;
  effectiveTargetBranch: string;
  worktreeSetupCommand: string;
  worktreeOccupiedMessage: string;
  remoteIssueUrl: string | null;
  selectedWorkflowId: number | null;
  selectedTeamId: number | null;
  overrides: Record<string, WorkflowNodeOverride>;
  workflowLaunchResolution: WorkflowTransitionLaunchResolution | null;
  profiles: readonly AgentProfileRecord[];
  savedSkills: readonly SavedAgentSkillRecord[];
  selectedProfile: AgentProfileRecord | null;
  selectedSkill: SavedAgentSkillRecord | null;
  selectedSkillId: number | null;
  directPromptSnapshot: string;
  selectedModelId: string | null;
  shouldSubmitModel: boolean;
  resumeSession: (input: {
    projectId: number;
    sessionId: number;
    reopenCompleted?: boolean;
    workspaceBranch?: string | null;
  }) => Promise<unknown>;
}

export async function submitIssueRunLaunch(
  input: SubmitIssueRunLaunchInput,
): Promise<StartAgentSessionResult> {
  if (!input.isReopen && input.workspaceMode === "worktree") {
    const worktreeStatus = await getIssueWorktreeStatus({
      projectId: input.projectId,
      issueId: input.issue.id,
    });
    if (worktreeStatus.exists) {
      throw new Error(input.worktreeOccupiedMessage);
    }
  }

  if (input.isReopen && input.linkedSessionId != null) {
    await input.resumeSession({
      projectId: input.projectId,
      sessionId: input.linkedSessionId,
      reopenCompleted: true,
      workspaceBranch:
        input.workspaceMode === "worktree" ? input.effectiveTargetBranch : null,
    });
    return {
      issueId: input.issue.id,
      sessionId: input.linkedSessionId,
    };
  }

  const effectiveSetupCommand = input.worktreeSetupCommand.trim();
  if (
    input.launchMode === "workflow" &&
    input.selectedWorkflowId != null &&
    input.selectedTeamId != null &&
    input.workflowLaunchResolution
  ) {
    const payload: WorkflowLaunchPayload = {
      mode: "workflow",
      workflowId: input.selectedWorkflowId,
      teamId: input.selectedTeamId,
      overrides: input.overrides,
    };
    void payload;
    const resolvedProfile = input.profiles.find(
      (profile) =>
        profile.id === input.workflowLaunchResolution!.agentProfileId,
    )!;
    const firstSkill =
      input.workflowLaunchResolution.skillIds.length > 0
        ? input.savedSkills.find(
            (skill) => skill.id === input.workflowLaunchResolution!.skillIds[0],
          )
        : null;
    const workflowPrompt = buildRunPromptPreview({
      issue: input.issue,
      profile: resolvedProfile,
      selectedWorkflowSkill: firstSkill?.name ?? null,
      remoteIssueUrl: input.remoteIssueUrl,
      workflowContext: {
        workflowName: input.workflowLaunchResolution.workflowName,
        teamName: input.workflowLaunchResolution.teamName,
        nodeName: input.workflowLaunchResolution.nodeName,
        nodeInstruction: input.workflowLaunchResolution.nodeInstruction,
      },
    });
    return startAgentSession({
      projectId: input.projectId,
      issueId: input.issue.id,
      agentProfileId: input.workflowLaunchResolution.agentProfileId,
      promptSnapshot: workflowPrompt.finalPrompt,
      workflowSkillName: firstSkill?.name ?? null,
      workspaceMode: input.workspaceMode,
      targetBranch: input.effectiveTargetBranch,
      worktreeSetupCommand: effectiveSetupCommand,
      ...(input.workflowLaunchResolution.model
        ? { model: input.workflowLaunchResolution.model }
        : {}),
      ...(input.workflowLaunchResolution.skillIds.length > 0
        ? { skillIds: input.workflowLaunchResolution.skillIds }
        : {}),
    });
  }

  const directPayload: DirectLaunchPayload = {
    mode: "direct",
    agentProfileId: input.selectedProfile!.id,
    model:
      input.shouldSubmitModel && input.selectedModelId
        ? input.selectedModelId
        : null,
    skillId: input.selectedSkillId,
  };

  return startAgentSession({
    projectId: input.projectId,
    issueId: input.issue.id,
    agentProfileId: directPayload.agentProfileId,
    promptSnapshot: input.directPromptSnapshot,
    workflowSkillName: input.selectedSkill?.name ?? null,
    skillIds:
      directPayload.skillId != null ? [directPayload.skillId] : undefined,
    workspaceMode: input.workspaceMode,
    targetBranch: input.effectiveTargetBranch,
    worktreeSetupCommand: effectiveSetupCommand,
    ...(directPayload.model ? { model: directPayload.model } : {}),
  });
}
