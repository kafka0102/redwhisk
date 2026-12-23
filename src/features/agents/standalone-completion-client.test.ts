import { describe, expect, it, vi } from "vitest";

import { CompletionCancelledError } from "../../shared/issues/completion-flow-shared";
import {
  runStandaloneCompletionFlow,
  waitForStandaloneAgentCommit,
  type StandaloneCompletionFlowDecisionPorts,
} from "./standalone-completion-client";
import type { CompleteStandaloneAgentSessionResult } from "./standalone-session-complete-commands";

function standaloneResult(
  action: CompleteStandaloneAgentSessionResult["action"],
  overrides: Partial<CompleteStandaloneAgentSessionResult> = {},
): CompleteStandaloneAgentSessionResult {
  return {
    action,
    sessionId: 100,
    message: overrides.message ?? `action:${action}`,
    mergeBlockReason: null,
    targetBranch: "main",
    workspaceBranch: "standalone-100",
    workspacePath: "/tmp/wt-100",
    actualPath: "/tmp/wt-100",
    drifted: false,
    headBefore: null,
    archiveLogPath:
      action === "completed"
        ? "/tmp/data/session-logs/archive/project-1/archive-project-1-standalone-session-100.log"
        : null,
    worktreeCleaned: action === "completed",
    ignoreDirty: false,
    ...overrides,
  };
}

function ports(
  overrides: Partial<StandaloneCompletionFlowDecisionPorts> = {},
): StandaloneCompletionFlowDecisionPorts {
  return {
    requestDirtyDecision: vi.fn(async () => ({
      decision: "skip" as const,
      branchName: null,
    })),
    confirmContinueAfterCommit: vi.fn(async () => true),
    confirmWorktreeCleanup: vi.fn(async () => false),
    messages: {
      gitOperationBlocked: "git blocked",
      noCommitDetected: "no commit",
      commitTurnFinishedDirty: "still dirty",
    },
    ...overrides,
  };
}

describe("runStandaloneCompletionFlow", () => {
  it("无 worktree 或干净状态下首轮即返回 completed 结果", async () => {
    const complete = vi
      .fn()
      .mockResolvedValueOnce(standaloneResult("completed"));
    const onLoadingChange = vi.fn();

    const result = await runStandaloneCompletionFlow(
      { projectId: 1, sessionId: 100 },
      { ...ports(), onLoadingChange },
      {
        completeStandaloneAgentSession: complete,
        delay: async () => undefined,
        maxDetectAttempts: 1,
        detectIntervalMs: 0,
      },
    );

    expect(result.action).toBe("completed");
    expect(result.archiveLogPath).toContain("session-logs/archive");
    expect(complete).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 100,
      dirtyDecision: null,
      branchName: null,
      actualPath: null,
      continueAfterCommit: null,
      worktreeCleanupDecision: null,
    });
    expect(onLoadingChange).toHaveBeenCalledWith(true);
    expect(onLoadingChange).toHaveBeenLastCalledWith(false);
  });

  it("处理 prompt_dirty_decision -> waiting_auto_commit（透传 headBefore 与 actualPath）-> confirmContinueAfterCommit -> completed", async () => {
    const complete = vi
      .fn()
      .mockResolvedValueOnce(
        standaloneResult("prompt_dirty_decision", {
          actualPath: "/tmp/drifted-wt",
        }),
      )
      .mockResolvedValueOnce(
        standaloneResult("waiting_auto_commit", {
          headBefore: "abc1234",
          actualPath: "/tmp/drifted-wt",
        }),
      )
      .mockResolvedValueOnce(standaloneResult("completed"));

    const detect = vi.fn().mockResolvedValue({
      outcome: "commit_detected",
      head: "def5678",
      message: "ok",
    });
    const requestDirtyDecision = vi.fn(async () => ({
      decision: "auto_commit" as const,
      branchName: "feat/drifted",
    }));
    const confirmContinueAfterCommit = vi.fn(async () => true);
    const onWaitingAutoCommitChange = vi.fn();

    await runStandaloneCompletionFlow(
      { projectId: 1, sessionId: 100 },
      ports({
        requestDirtyDecision,
        confirmContinueAfterCommit,
        onWaitingAutoCommitChange,
      }),
      {
        completeStandaloneAgentSession: complete,
        detectStandaloneAgentCommitCompletion: detect,
        delay: async () => undefined,
        maxDetectAttempts: 3,
        detectIntervalMs: 0,
      },
    );

    expect(complete).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        dirtyDecision: "auto_commit",
        branchName: "feat/drifted",
        actualPath: "/tmp/drifted-wt",
      }),
    );
    expect(detect).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 100,
      headBefore: "abc1234",
      actualPath: "/tmp/drifted-wt",
    });
    expect(onWaitingAutoCommitChange).toHaveBeenCalledWith(true);
    expect(onWaitingAutoCommitChange).toHaveBeenLastCalledWith(false);
    expect(confirmContinueAfterCommit).toHaveBeenCalledTimes(1);
    expect(complete).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        continueAfterCommit: true,
        actualPath: "/tmp/drifted-wt",
      }),
    );
  });

  it("在 confirm_worktree_cleanup 阶段保留 result.ignoreDirty（true 与 false 分别透传）给下一轮请求", async () => {
    const completeDirtySkip = vi
      .fn()
      .mockResolvedValueOnce(standaloneResult("prompt_dirty_decision"))
      .mockResolvedValueOnce(
        standaloneResult("confirm_worktree_cleanup", {
          ignoreDirty: true,
          targetBranch: "develop",
          actualPath: "/tmp/ext-wt",
        }),
      )
      .mockResolvedValueOnce(standaloneResult("completed"));

    const confirmWorktreeCleanup = vi.fn(async () => true);

    await runStandaloneCompletionFlow(
      { projectId: 2, sessionId: 200 },
      ports({
        requestDirtyDecision: vi.fn(async () => ({
          decision: "skip" as const,
          branchName: null,
        })),
        confirmWorktreeCleanup,
      }),
      {
        completeStandaloneAgentSession: completeDirtySkip,
        delay: async () => undefined,
        maxDetectAttempts: 1,
        detectIntervalMs: 0,
      },
    );

    expect(confirmWorktreeCleanup).toHaveBeenCalledWith("develop");
    expect(completeDirtySkip).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        worktreeCleanupDecision: true,
        ignoreDirty: true,
        actualPath: "/tmp/ext-wt",
      }),
    );

    // 当 result.ignoreDirty 为 false 时，下一轮显式保留 false 而非 true。
    const completeCleanExternal = vi
      .fn()
      .mockResolvedValueOnce(
        standaloneResult("confirm_worktree_cleanup", {
          ignoreDirty: false,
          targetBranch: "main",
        }),
      )
      .mockResolvedValueOnce(standaloneResult("completed"));

    await runStandaloneCompletionFlow(
      { projectId: 2, sessionId: 201 },
      ports({ confirmWorktreeCleanup: vi.fn(async () => true) }),
      {
        completeStandaloneAgentSession: completeCleanExternal,
        delay: async () => undefined,
        maxDetectAttempts: 1,
        detectIntervalMs: 0,
      },
    );

    expect(completeCleanExternal).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        worktreeCleanupDecision: true,
        ignoreDirty: false,
      }),
    );
  });

  it("处理 confirm_continue_after_commit 返回 false 并抛出 CompletionCancelledError", async () => {
    const complete = vi
      .fn()
      .mockResolvedValueOnce(standaloneResult("confirm_continue_after_commit"))
      .mockResolvedValueOnce(standaloneResult("cancelled"));
    const confirmContinueAfterCommit = vi.fn(async () => false);

    await expect(
      runStandaloneCompletionFlow(
        { projectId: 1, sessionId: 100 },
        ports({ confirmContinueAfterCommit }),
        {
          completeStandaloneAgentSession: complete,
          delay: async () => undefined,
          maxDetectAttempts: 1,
          detectIntervalMs: 0,
        },
      ),
    ).rejects.toBeInstanceOf(CompletionCancelledError);

    expect(complete).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ continueAfterCommit: false }),
    );
  });

  it("处理 merge_conflict 抛出 WorktreeMergeConflictError，其它 blocked 抛出 CompletionFlowBlockedError", async () => {
    await expect(
      runStandaloneCompletionFlow({ projectId: 1, sessionId: 100 }, ports(), {
        completeStandaloneAgentSession: vi.fn().mockResolvedValueOnce(
          standaloneResult("blocked", {
            mergeBlockReason: "merge_conflict",
            message: "conflict",
            targetBranch: "main",
            workspaceBranch: "standalone-100",
          }),
        ),
        delay: async () => undefined,
        maxDetectAttempts: 1,
        detectIntervalMs: 0,
      }),
    ).rejects.toMatchObject({
      name: "WorktreeMergeConflictError",
      detail: expect.objectContaining({
        sessionId: 100,
        targetBranch: "main",
        workspaceBranch: "standalone-100",
      }),
    });

    await expect(
      runStandaloneCompletionFlow({ projectId: 1, sessionId: 100 }, ports(), {
        completeStandaloneAgentSession: vi.fn().mockResolvedValueOnce(
          standaloneResult("blocked", {
            mergeBlockReason: "target_worktree_dirty",
            message: "target dirty",
          }),
        ),
        delay: async () => undefined,
        maxDetectAttempts: 1,
        detectIntervalMs: 0,
      }),
    ).rejects.toMatchObject({
      name: "CompletionFlowBlockedError",
      message: "target dirty",
      result: expect.objectContaining({
        mergeBlockReason: "target_worktree_dirty",
      }),
    });
  });

  it("在 waiting_auto_commit 遇到 git_operation_blocked / commit_turn_finished_dirty / no_commit_detected 时报错并结束轮询", async () => {
    const detectBlocked = vi.fn().mockResolvedValue({
      outcome: "git_operation_blocked",
      head: null,
      message: "rebase active",
    });
    await expect(
      runStandaloneCompletionFlow({ projectId: 1, sessionId: 100 }, ports(), {
        completeStandaloneAgentSession: vi
          .fn()
          .mockResolvedValueOnce(
            standaloneResult("waiting_auto_commit", { headBefore: "h1" }),
          ),
        detectStandaloneAgentCommitCompletion: detectBlocked,
        delay: async () => undefined,
        maxDetectAttempts: 2,
        detectIntervalMs: 0,
      }),
    ).rejects.toThrow("rebase active");

    const detectBlockedEmptyMsg = vi.fn().mockResolvedValue({
      outcome: "git_operation_blocked",
      head: null,
      message: "",
    });
    await expect(
      runStandaloneCompletionFlow({ projectId: 1, sessionId: 100 }, ports(), {
        completeStandaloneAgentSession: vi.fn().mockResolvedValueOnce(
          standaloneResult("waiting_auto_commit", {
            headBefore: null,
            actualPath: null,
          }),
        ),
        detectStandaloneAgentCommitCompletion: detectBlockedEmptyMsg,
        delay: async () => undefined,
        maxDetectAttempts: 2,
        detectIntervalMs: 0,
      }),
    ).rejects.toThrow("git blocked");
    expect(detectBlockedEmptyMsg).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 100,
      headBefore: "",
      actualPath: null,
    });

    const detectDirty = vi.fn().mockResolvedValue({
      outcome: "commit_turn_finished_dirty",
      head: null,
      message: "dirty",
    });
    await expect(
      runStandaloneCompletionFlow({ projectId: 1, sessionId: 100 }, ports(), {
        completeStandaloneAgentSession: vi
          .fn()
          .mockResolvedValueOnce(
            standaloneResult("waiting_auto_commit", { headBefore: "h1" }),
          ),
        detectStandaloneAgentCommitCompletion: detectDirty,
        delay: async () => undefined,
        maxDetectAttempts: 2,
        detectIntervalMs: 0,
      }),
    ).rejects.toThrow("still dirty");

    const detectTimeout = vi.fn().mockResolvedValue({
      outcome: "no_commit_detected",
      head: null,
      message: "",
    });
    await expect(
      runStandaloneCompletionFlow({ projectId: 1, sessionId: 100 }, ports(), {
        completeStandaloneAgentSession: vi
          .fn()
          .mockResolvedValueOnce(
            standaloneResult("waiting_auto_commit", { headBefore: "h1" }),
          ),
        detectStandaloneAgentCommitCompletion: detectTimeout,
        delay: async () => undefined,
        maxDetectAttempts: 2,
        detectIntervalMs: 0,
      }),
    ).rejects.toThrow("no commit");
  });

  it("透传初始 ignoreDirty / initialDirtyDecision / initialBranchName / initialActualPath，并在未知 action 时抛出错误", async () => {
    const complete = vi.fn().mockResolvedValueOnce(
      standaloneResult("prompt_closeout_action", {
        message: "unsupported action",
      }),
    );

    await expect(
      runStandaloneCompletionFlow(
        {
          projectId: 1,
          sessionId: 100,
          ignoreDirty: true,
          initialDirtyDecision: "skip",
          initialBranchName: "feat/init",
          initialActualPath: "/tmp/init",
        },
        ports(),
        {
          completeStandaloneAgentSession: complete,
          delay: async () => undefined,
          maxDetectAttempts: 1,
          detectIntervalMs: 0,
        },
      ),
    ).rejects.toThrow("unsupported action");

    expect(complete).toHaveBeenCalledWith(
      expect.objectContaining({
        ignoreDirty: true,
        dirtyDecision: "skip",
        branchName: "feat/init",
        actualPath: "/tmp/init",
      }),
    );
  });

  it("completeStandaloneAgentSession 抛错时必须回调 onLoadingChange(false)", async () => {
    const onLoadingChange = vi.fn();
    const complete = vi.fn().mockRejectedValueOnce(new Error("ipc failed"));

    await expect(
      runStandaloneCompletionFlow(
        { projectId: 1, sessionId: 100 },
        ports({ onLoadingChange }),
        {
          completeStandaloneAgentSession: complete,
          delay: async () => undefined,
          maxDetectAttempts: 1,
          detectIntervalMs: 0,
        },
      ),
    ).rejects.toThrow("ipc failed");

    expect(onLoadingChange.mock.calls).toEqual([[true], [false]]);
  });

  it("waiting_auto_commit 轮询期间 detectStandaloneAgentCommitCompletion 抛错时同步复位 waiting 与 loading", async () => {
    const onLoadingChange = vi.fn();
    const onWaitingAutoCommitChange = vi.fn();
    const complete = vi
      .fn()
      .mockResolvedValueOnce(
        standaloneResult("waiting_auto_commit", { headBefore: "h1" }),
      );
    const detect = vi.fn().mockRejectedValueOnce(new Error("detect failed"));

    await expect(
      runStandaloneCompletionFlow(
        { projectId: 1, sessionId: 100 },
        ports({ onLoadingChange, onWaitingAutoCommitChange }),
        {
          completeStandaloneAgentSession: complete,
          detectStandaloneAgentCommitCompletion: detect,
          delay: async () => undefined,
          maxDetectAttempts: 2,
          detectIntervalMs: 0,
        },
      ),
    ).rejects.toThrow("detect failed");

    expect(onWaitingAutoCommitChange.mock.calls).toEqual([[true], [false]]);
    expect(onLoadingChange.mock.calls).toEqual([[true], [false]]);
  });
});

describe("waitForStandaloneAgentCommit", () => {
  it("透传 headBefore 与 actualPath 并在超限后返回 no_commit_detected", async () => {
    const detect = vi.fn().mockResolvedValue({
      outcome: "no_commit_detected",
      head: null,
      message: "",
    });
    const outcome = await waitForStandaloneAgentCommit(
      1,
      100,
      "deadbeef",
      "/tmp/wt",
      {
        detectStandaloneAgentCommitCompletion: detect,
        delay: async () => undefined,
        maxDetectAttempts: 3,
        detectIntervalMs: 0,
      },
    );
    expect(outcome).toEqual({ outcome: "no_commit_detected" });
    expect(detect).toHaveBeenCalledTimes(3);
    expect(detect).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 100,
      headBefore: "deadbeef",
      actualPath: "/tmp/wt",
    });
  });

  it("在 git_operation_blocked / commit_turn_finished_dirty / completed 时立即结束", async () => {
    await expect(
      waitForStandaloneAgentCommit(1, 100, "h1", null, {
        detectStandaloneAgentCommitCompletion: vi.fn().mockResolvedValue({
          outcome: "git_operation_blocked",
          head: null,
          message: "blocked",
        }),
        delay: async () => undefined,
        maxDetectAttempts: 2,
        detectIntervalMs: 0,
      }),
    ).resolves.toEqual({ outcome: "blocked", message: "blocked" });

    await expect(
      waitForStandaloneAgentCommit(1, 100, "h1", null, {
        detectStandaloneAgentCommitCompletion: vi.fn().mockResolvedValue({
          outcome: "commit_turn_finished_dirty",
          head: null,
          message: "still dirty",
        }),
        delay: async () => undefined,
        maxDetectAttempts: 2,
        detectIntervalMs: 0,
      }),
    ).resolves.toEqual({ outcome: "commit_turn_finished_dirty" });

    await expect(
      waitForStandaloneAgentCommit(1, 100, "h1", null, {
        detectStandaloneAgentCommitCompletion: vi.fn().mockResolvedValue({
          outcome: "completed",
          head: "h2",
          message: "done",
        }),
        delay: async () => undefined,
        maxDetectAttempts: 2,
        detectIntervalMs: 0,
      }),
    ).resolves.toEqual({ outcome: "commit_detected" });
  });
});
