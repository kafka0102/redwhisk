import { useRef, useState } from "react";

import type { AgentProfileRecord } from "../../../shared/commands/agent-profile-commands";
import type { SavedAgentSkillRecord } from "../../../shared/agent-skills/managed-skill-commands";
import {
  getCommandErrorMessage,
  toCommandError,
  type CommandError,
} from "../../../shared/commands/command-error";
import type { WorkflowDefinitionRecord } from "../../../shared/commands/workflow-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import type { WorkspaceMode } from "../issue-commands";
import { getExistingSessionId } from "./issue-run-defaults";
import {
  buildIssueStartAttemptContext,
  submitIssueRunLaunch,
  type IssueRunLaunchResult,
  type IssueStartAttemptContext,
} from "./issue-run-submit";
import type {
  LaunchMode,
  WorkflowNodeOverride,
  WorkflowTransitionLaunchResolution,
} from "./smart-launch-model";
import type {
  IssueRunDialogAgentDeps,
  IssueRunDialogIssue,
} from "./use-issue-run-dialog-state";

interface UseIssueRunSubmitArgs {
  issue: IssueRunDialogIssue;
  projectId: number;
  worktreeSetupCommand: string;
  workspaceMode: WorkspaceMode;
  effectiveTargetBranch: string;
  hasWorktreeInclude?: boolean;
  isReopen: boolean;
  launchMode: LaunchMode;
  selectedProfile: AgentProfileRecord | null;
  selectedModelId: string | null;
  shouldSubmitModel: boolean;
  selectedWorkflowId: number | null;
  selectedTeamId: number | null;
  selectedWorkflow: WorkflowDefinitionRecord | null;
  workflowLaunchResolution: WorkflowTransitionLaunchResolution | null;
  profiles: readonly AgentProfileRecord[];
  overrides: Record<string, WorkflowNodeOverride>;
  selectedSkill: SavedAgentSkillRecord | undefined;
  selectedSkillId: number | null;
  directPromptSnapshot: string;
  resumeSession: IssueRunDialogAgentDeps["resumeSession"];
  setStatusMessage: (message: string | null) => void;
  onStartAttempt?: (context: IssueStartAttemptContext) => void;
  onStartError?: (error: CommandError) => void;
  onStarted: (result: IssueRunLaunchResult) => void | Promise<void>;
}

/**
 * 封装 Issue Run 启动提交流程：并发重入守卫、步骤进度上下文回调、
 * 会话已存在幂等恢复与错误回显。
 */
export function useIssueRunSubmit({
  issue,
  projectId,
  worktreeSetupCommand,
  workspaceMode,
  effectiveTargetBranch,
  hasWorktreeInclude,
  isReopen,
  launchMode,
  selectedProfile,
  selectedModelId,
  shouldSubmitModel,
  selectedWorkflowId,
  selectedTeamId,
  selectedWorkflow,
  workflowLaunchResolution,
  profiles,
  overrides,
  selectedSkill,
  selectedSkillId,
  directPromptSnapshot,
  resumeSession,
  setStatusMessage,
  onStartAttempt,
  onStartError,
  onStarted,
}: UseIssueRunSubmitArgs) {
  const { messages, t } = useI18n();
  const [isStarting, setIsStarting] = useState(false);
  const isStartingRef = useRef(false);

  async function handleStart() {
    if (isStartingRef.current) {
      return;
    }

    isStartingRef.current = true;
    setIsStarting(true);
    setStatusMessage(null);
    onStartAttempt?.(
      buildIssueStartAttemptContext({
        workspaceMode,
        targetBranch: effectiveTargetBranch,
        hasWorktreeInclude,
        worktreeSetupCommand,
        isReopen,
        launchMode,
        selectedProfile,
        selectedModelId,
        selectedWorkflow,
        workflowLaunchResolution,
        profiles,
      }),
    );

    try {
      const result = await submitIssueRunLaunch({
        projectId,
        issue,
        isReopen,
        linkedSessionId: issue.linkedSessionId,
        launchMode,
        workspaceMode,
        effectiveTargetBranch,
        worktreeSetupCommand,
        worktreeOccupiedMessage: messages.issues.worktreeOccupiedMessage,
        selectedWorkflowId,
        selectedTeamId,
        overrides,
        selectedProfile,
        selectedSkill: selectedSkill ?? null,
        selectedSkillId,
        directPromptSnapshot,
        selectedModelId,
        shouldSubmitModel,
        resumeSession,
      });
      await onStarted(result);
    } catch (error) {
      const commandError = toCommandError(error);
      if (commandError.code === "AGENT_SESSION_ALREADY_EXISTS") {
        await onStarted({
          issueId: issue.id,
          sessionId: getExistingSessionId(commandError.details),
        });
        return;
      }

      setStatusMessage(getCommandErrorMessage(error, t));
      onStartError?.(commandError);
    } finally {
      isStartingRef.current = false;
      setIsStarting(false);
    }
  }

  return {
    isStarting,
    handleStart,
  };
}
