import {
  CompletionCancelledError,
  CompletionFlowBlockedError,
  WorktreeMergeConflictError,
} from "../../shared/issues/completion-flow-shared";
import {
  completeStandaloneAgentSession,
  detectStandaloneAgentCommitCompletion,
  type CompleteStandaloneAgentSessionInput,
  type CompleteStandaloneAgentSessionResult,
  type StandaloneDirtyWorkspaceOption,
} from "./standalone-session-complete-commands";

export interface StandaloneCompletionFlowDecisionPorts {
  onLoadingChange?: (loading: boolean) => void;
  onWaitingAutoCommitChange?: (waiting: boolean) => void;
  requestDirtyDecision: (
    result: CompleteStandaloneAgentSessionResult,
  ) => Promise<{
    decision: StandaloneDirtyWorkspaceOption;
    branchName: string | null;
  }>;
  confirmContinueAfterCommit: () => Promise<boolean>;
  confirmWorktreeCleanup: (targetBranch: string | null) => Promise<boolean>;
  messages: {
    gitOperationBlocked: string;
    noCommitDetected: string;
    commitTurnFinishedDirty: string;
  };
}

export interface RunStandaloneCompletionFlowInput {
  projectId: number;
  sessionId: number;
  ignoreDirty?: boolean | null;
  initialDirtyDecision?: StandaloneDirtyWorkspaceOption | null;
  initialBranchName?: string | null;
  initialActualPath?: string | null;
}

export interface StandaloneCompletionFlowClientDependencies {
  completeStandaloneAgentSession: (
    input: CompleteStandaloneAgentSessionInput,
  ) => Promise<CompleteStandaloneAgentSessionResult>;
  detectStandaloneAgentCommitCompletion: typeof detectStandaloneAgentCommitCompletion;
  delay: (milliseconds: number) => Promise<void>;
  maxDetectAttempts: number;
  detectIntervalMs: number;
}

const defaultDependencies: StandaloneCompletionFlowClientDependencies = {
  completeStandaloneAgentSession,
  detectStandaloneAgentCommitCompletion,
  delay: (milliseconds) =>
    new Promise((resolve) => {
      setTimeout(resolve, milliseconds);
    }),
  maxDetectAttempts: 60,
  detectIntervalMs: 2000,
};

function toMergeConflictError(
  result: CompleteStandaloneAgentSessionResult,
): WorktreeMergeConflictError {
  return new WorktreeMergeConflictError({
    sessionId: result.sessionId,
    targetBranch: result.targetBranch ?? undefined,
    workspaceBranch: result.workspaceBranch ?? undefined,
    workspacePath: result.workspacePath ?? undefined,
    message: result.message,
  });
}

/**
 * 独立 Session 完成协议 client：驱动 complete_standalone_agent_session 与
 * detect_standalone_agent_commit_completion 轮询，并在 confirm_worktree_cleanup
 * 阶段保留 ignoreDirty 跨轮透传（适配无状态后端多轮请求）。
 */
export async function runStandaloneCompletionFlow(
  input: RunStandaloneCompletionFlowInput,
  ports: StandaloneCompletionFlowDecisionPorts,
  dependencies: Partial<StandaloneCompletionFlowClientDependencies> = {},
): Promise<CompleteStandaloneAgentSessionResult> {
  const deps: StandaloneCompletionFlowClientDependencies = {
    ...defaultDependencies,
    ...dependencies,
  };

  let dirtyDecision: StandaloneDirtyWorkspaceOption | null =
    input.initialDirtyDecision ?? null;
  let ignoreDirty: boolean | null = input.ignoreDirty ?? null;
  let branchName: string | null = input.initialBranchName ?? null;
  let actualPath: string | null = input.initialActualPath ?? null;
  let continueAfterCommit: boolean | null = null;
  let worktreeCleanupDecision: boolean | null = null;

  while (true) {
    ports.onLoadingChange?.(true);

    const result = await deps.completeStandaloneAgentSession({
      projectId: input.projectId,
      sessionId: input.sessionId,
      ...(ignoreDirty != null ? { ignoreDirty } : {}),
      dirtyDecision,
      branchName,
      actualPath,
      continueAfterCommit,
      worktreeCleanupDecision,
    });

    // 每轮决策只消费一次；actualPath 延续给下一轮继续定位工作区。
    dirtyDecision = null;
    ignoreDirty = null;
    branchName = null;
    actualPath = result.actualPath ?? null;
    continueAfterCommit = null;
    worktreeCleanupDecision = null;

    if (result.action === "completed") {
      ports.onLoadingChange?.(false);
      return result;
    }

    if (result.action === "cancelled") {
      ports.onLoadingChange?.(false);
      throw new CompletionCancelledError();
    }

    if (result.action === "blocked") {
      ports.onLoadingChange?.(false);
      if (result.mergeBlockReason === "merge_conflict") {
        throw toMergeConflictError(result);
      }
      throw new CompletionFlowBlockedError(result);
    }

    if (result.action === "prompt_dirty_decision") {
      ports.onLoadingChange?.(false);
      const decision = await ports.requestDirtyDecision(result);
      dirtyDecision = decision.decision;
      branchName = decision.branchName;
      continue;
    }

    if (result.action === "waiting_auto_commit") {
      ports.onWaitingAutoCommitChange?.(true);
      try {
        const detection = await waitForStandaloneAgentCommit(
          input.projectId,
          input.sessionId,
          result.headBefore ?? "",
          result.actualPath ?? null,
          deps,
        );
        if (detection.outcome === "blocked") {
          ports.onLoadingChange?.(false);
          throw new Error(
            detection.message || ports.messages.gitOperationBlocked,
          );
        }
        if (detection.outcome === "no_commit_detected") {
          ports.onLoadingChange?.(false);
          throw new Error(ports.messages.noCommitDetected);
        }
        if (detection.outcome === "commit_turn_finished_dirty") {
          ports.onLoadingChange?.(false);
          throw new Error(ports.messages.commitTurnFinishedDirty);
        }
      } finally {
        ports.onWaitingAutoCommitChange?.(false);
      }

      ports.onLoadingChange?.(false);
      continueAfterCommit = await ports.confirmContinueAfterCommit();
      continue;
    }

    if (result.action === "confirm_continue_after_commit") {
      ports.onLoadingChange?.(false);
      continueAfterCommit = await ports.confirmContinueAfterCommit();
      continue;
    }

    if (result.action === "confirm_worktree_cleanup") {
      ports.onLoadingChange?.(false);
      // 后端无状态：必须保留当前轮 ignoreDirty，避免下一轮重新退回 prompt_dirty_decision。
      ignoreDirty = result.ignoreDirty;
      worktreeCleanupDecision = await ports.confirmWorktreeCleanup(
        result.targetBranch,
      );
      continue;
    }

    ports.onLoadingChange?.(false);
    throw new Error(result.message);
  }
}

export type StandaloneAgentCommitWaitOutcome =
  | { outcome: "commit_detected" }
  | { outcome: "no_commit_detected" }
  | { outcome: "commit_turn_finished_dirty" }
  | { outcome: "blocked"; message: string };

/** 轮询 detect_standalone_agent_commit_completion，直到检测到提交 / 阻塞 / 超时。 */
export async function waitForStandaloneAgentCommit(
  projectId: number,
  sessionId: number,
  headBefore: string,
  actualPath: string | null = null,
  dependencies: Partial<StandaloneCompletionFlowClientDependencies> = {},
): Promise<StandaloneAgentCommitWaitOutcome> {
  const deps: StandaloneCompletionFlowClientDependencies = {
    ...defaultDependencies,
    ...dependencies,
  };

  for (let attempt = 0; attempt < deps.maxDetectAttempts; attempt += 1) {
    await deps.delay(deps.detectIntervalMs);
    const detection = await deps.detectStandaloneAgentCommitCompletion({
      projectId,
      sessionId,
      headBefore,
      actualPath,
    });
    if (
      detection.outcome === "commit_detected" ||
      detection.outcome === "completed"
    ) {
      return { outcome: "commit_detected" };
    }
    if (detection.outcome === "git_operation_blocked") {
      return { outcome: "blocked", message: detection.message };
    }
    if (detection.outcome === "commit_turn_finished_dirty") {
      return { outcome: "commit_turn_finished_dirty" };
    }
  }

  return { outcome: "no_commit_detected" };
}
