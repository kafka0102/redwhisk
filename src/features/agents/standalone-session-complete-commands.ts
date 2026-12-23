import { invokeCommand } from "../../shared/commands/command-client";

export type {
  CompletionNoMergeReason,
  CompletionProgressEvent,
  CompletionProgressPhase,
  CompletionProgressRoute,
  CompletionProgressScope,
} from "../../shared/issues/completion-progress-types";

export type StandaloneDirtyWorkspaceOption = "auto_commit" | "skip" | "cancel";

export type StandaloneCompleteFlowAction =
  | "completed"
  | "prompt_dirty_decision"
  | "waiting_auto_commit"
  | "confirm_continue_after_commit"
  | "confirm_worktree_cleanup"
  | "prompt_closeout_action"
  | "blocked"
  | "cancelled";

export type StandaloneDetectCommitOutcome =
  | "completed"
  | "no_commit_detected"
  | "commit_detected"
  | "commit_turn_finished_dirty"
  | "git_operation_blocked";

export interface CompleteStandaloneAgentSessionInput {
  projectId: number;
  sessionId: number;
  dirtyDecision?: StandaloneDirtyWorkspaceOption | null;
  /** 无状态多轮流程中收到 `confirm_worktree_cleanup` 且 `result.ignoreDirty === true` 时须透传为 `true`。 */
  ignoreDirty?: boolean | null;
  branchName?: string | null;
  actualPath?: string | null;
  continueAfterCommit?: boolean | null;
  worktreeCleanupDecision?: boolean | null;
}

export interface CompleteStandaloneAgentSessionResult {
  action: StandaloneCompleteFlowAction;
  sessionId: number;
  message: string;
  mergeBlockReason: string | null;
  targetBranch: string | null;
  workspaceBranch: string | null;
  workspacePath: string | null;
  actualPath: string | null;
  drifted: boolean;
  headBefore: string | null;
  archiveLogPath: string | null;
  worktreeCleaned: boolean;
  ignoreDirty: boolean;
}

export interface DetectStandaloneAgentCommitCompletionInput {
  projectId: number;
  sessionId: number;
  headBefore: string;
  actualPath?: string | null;
}

export interface DetectStandaloneAgentCommitCompletionResult {
  outcome: StandaloneDetectCommitOutcome;
  head: string | null;
  message: string;
}

export function completeStandaloneAgentSession(
  input: CompleteStandaloneAgentSessionInput,
): Promise<CompleteStandaloneAgentSessionResult> {
  return invokeCommand("complete_standalone_agent_session", { input });
}

export function detectStandaloneAgentCommitCompletion(
  input: DetectStandaloneAgentCommitCompletionInput,
): Promise<DetectStandaloneAgentCommitCompletionResult> {
  return invokeCommand("detect_standalone_agent_commit_completion", { input });
}
