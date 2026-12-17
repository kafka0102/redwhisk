import { formatSessionStartAgentDetail } from "../../../shared/agents/session-start-progress";
import type { AgentProfileRecord } from "../../../shared/commands/agent-profile-commands";
import type { WorkflowDefinitionRecord } from "../../../shared/commands/workflow-commands";
import { startWorkflowRun } from "../../../shared/commands/workflow-run-commands";
import type { SavedAgentSkillRecord } from "../../../shared/agent-skills/managed-skill-commands";
import {
  getIssueWorktreeStatus,
  startAgentSession,
  type IssueRecord,
  type StartAgentSessionResult,
  type WorkspaceMode,
} from "../issue-commands";
import type {
  DirectLaunchPayload,
  LaunchMode,
  WorkflowNodeOverride,
  WorkflowTransitionLaunchResolution,
} from "./smart-launch-model";

export interface IssueStartAttemptContext {
  workspaceMode: WorkspaceMode;
  targetBranch: string;
  hasWorktreeInclude: boolean;
  worktreeSetupCommand: string;
  isReopen: boolean;
  launchMode: LaunchMode;
  sessionDetail: string | null;
}

export interface BuildIssueStartAttemptContextInput {
  workspaceMode: WorkspaceMode;
  targetBranch: string;
  hasWorktreeInclude?: boolean;
  worktreeSetupCommand: string;
  isReopen: boolean;
  launchMode: LaunchMode;
  selectedProfile: Pick<AgentProfileRecord, "name"> | null;
  selectedModelId: string | null;
  selectedWorkflow: Pick<WorkflowDefinitionRecord, "name"> | null;
  workflowLaunchResolution: Pick<
    WorkflowTransitionLaunchResolution,
    "agentProfileId"
  > | null;
  profiles: readonly Pick<AgentProfileRecord, "id" | "name">[];
}

function resolveWorkflowAgentName(
  workflowLaunchResolution: Pick<
    WorkflowTransitionLaunchResolution,
    "agentProfileId"
  > | null,
  profiles: readonly Pick<AgentProfileRecord, "id" | "name">[],
): string | null {
  if (!workflowLaunchResolution) {
    return null;
  }
  return (
    profiles.find(
      (profile) => profile.id === workflowLaunchResolution.agentProfileId,
    )?.name ?? null
  );
}

/** 构造本次 Issue 启动提交的进度上下文快照，供进度弹窗推导初始步骤。 */
export function buildIssueStartAttemptContext(
  input: BuildIssueStartAttemptContextInput,
): IssueStartAttemptContext {
  const sessionDetail =
    input.launchMode === "workflow"
      ? formatSessionStartAgentDetail(
          input.selectedWorkflow?.name,
          resolveWorkflowAgentName(
            input.workflowLaunchResolution,
            input.profiles,
          ),
        )
      : formatSessionStartAgentDetail(
          input.selectedProfile?.name,
          input.selectedModelId,
        );
  return {
    workspaceMode: input.workspaceMode,
    targetBranch: input.targetBranch,
    hasWorktreeInclude: Boolean(input.hasWorktreeInclude),
    worktreeSetupCommand: input.worktreeSetupCommand,
    isReopen: input.isReopen,
    launchMode: input.launchMode,
    sessionDetail,
  };
}

export interface IssueRunLaunchResult extends StartAgentSessionResult {
  runId?: number;
}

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
  selectedWorkflowId: number | null;
  selectedTeamId: number | null;
  overrides: Record<string, WorkflowNodeOverride>;
  skippedNodeIds?: readonly string[];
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
): Promise<IssueRunLaunchResult> {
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
  if (input.launchMode === "workflow") {
    const overrides = Object.entries(input.overrides).map(
      ([nodeId, override]) => ({
        nodeId,
        agentProfileId: override.agentProfileId,
        model: override.model,
      }),
    );
    const detail = await startWorkflowRun({
      projectId: input.projectId,
      issueId: input.issue.id,
      workflowId: input.selectedWorkflowId,
      teamId: input.selectedTeamId,
      overrides,
      ...(input.skippedNodeIds && input.skippedNodeIds.length > 0
        ? { skippedNodeIds: [...input.skippedNodeIds] }
        : {}),
      workspaceMode: input.workspaceMode,
      targetBranch: input.effectiveTargetBranch,
      worktreeSetupCommand: effectiveSetupCommand,
    });
    return {
      issueId: detail.run.issueId,
      sessionId: detail.run.anchorSessionId,
      runId: detail.run.id,
    };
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
