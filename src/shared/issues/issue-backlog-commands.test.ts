import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  confirmReturnToBacklogPrompts,
  deleteIssueWorktree,
  getIssueWorktreeStatus,
  returnIssueToBacklog,
  type ConfirmReturnToBacklogMessages,
} from "./issue-backlog-commands";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

const invokeMock = vi.mocked(invoke);

const testMessages: { issues: ConfirmReturnToBacklogMessages } = {
  issues: {
    confirmTerminateAndReturnToBacklog:
      "当前 issue 正在执行，是否终止并退回至待办？",
    confirmReturnToBacklog: "确定要退回至待办阶段吗？",
    worktreeConflictTitle: "存在同名 worktree",
    worktreeConflictMessage:
      "存在上次运行残留的同名 worktree，是否在退回待办前删除？",
    worktreeConflictDeleteLabel: "删除 worktree",
    worktreeConflictKeepLabel: "保留",
  },
};

describe("issue-backlog-commands", () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  it("封装 get_issue_worktree_status、delete_issue_worktree 与 advance_issue_status(backlog) 命令", async () => {
    invokeMock
      .mockResolvedValueOnce({
        exists: true,
        canDelete: true,
        workspacePath: "/tmp/wt",
        workspaceBranch: "issue-9",
      })
      .mockResolvedValueOnce({
        issueId: 9,
        deleted: true,
        workspacePath: "/tmp/wt",
      })
      .mockResolvedValueOnce({
        id: 9,
        status: "backlog",
        updatedAt: 1_234,
      });

    await expect(
      getIssueWorktreeStatus({ projectId: 3, issueId: 9 }),
    ).resolves.toEqual({
      exists: true,
      canDelete: true,
      workspacePath: "/tmp/wt",
      workspaceBranch: "issue-9",
    });
    expect(invokeMock).toHaveBeenNthCalledWith(1, "get_issue_worktree_status", {
      input: { projectId: 3, issueId: 9 },
    });

    await expect(
      deleteIssueWorktree({ projectId: 3, issueId: 9 }),
    ).resolves.toEqual({
      issueId: 9,
      deleted: true,
      workspacePath: "/tmp/wt",
    });
    expect(invokeMock).toHaveBeenNthCalledWith(2, "delete_issue_worktree", {
      input: { projectId: 3, issueId: 9 },
    });

    await expect(
      returnIssueToBacklog({ projectId: 3, issueId: 9 }),
    ).resolves.toEqual({
      id: 9,
      status: "backlog",
      updatedAt: 1_234,
    });
    expect(invokeMock).toHaveBeenNthCalledWith(3, "advance_issue_status", {
      input: { projectId: 3, issueId: 9, targetStatus: "backlog" },
    });
  });

  it("confirmReturnToBacklogPrompts 按运行态切换首步文案，取消时不查询 worktree", async () => {
    const getWorktreeStatus = vi.fn();
    const confirmRunning = vi.fn().mockResolvedValueOnce(false);

    await expect(
      confirmReturnToBacklogPrompts({
        projectId: 1,
        issueId: 10,
        isLinkedSessionRunning: true,
        messages: testMessages,
        confirm: confirmRunning,
        getWorktreeStatus,
      }),
    ).resolves.toEqual({ confirmed: false });
    expect(confirmRunning).toHaveBeenCalledWith({
      message: testMessages.issues.confirmTerminateAndReturnToBacklog,
    });
    expect(getWorktreeStatus).not.toHaveBeenCalled();

    const confirmStopped = vi.fn().mockResolvedValueOnce(false);
    await expect(
      confirmReturnToBacklogPrompts({
        projectId: 1,
        issueId: 10,
        isLinkedSessionRunning: false,
        messages: testMessages,
        confirm: confirmStopped,
        getWorktreeStatus,
      }),
    ).resolves.toEqual({ confirmed: false });
    expect(confirmStopped).toHaveBeenCalledWith({
      message: testMessages.issues.confirmReturnToBacklog,
    });
    expect(getWorktreeStatus).not.toHaveBeenCalled();
  });

  it("confirmReturnToBacklogPrompts 省略 getWorktreeStatus 默认调用 getIssueWorktreeStatus，并在无残留或不可删时跳过第二步弹窗", async () => {
    invokeMock.mockResolvedValueOnce({
      exists: false,
      canDelete: false,
      workspacePath: null,
      workspaceBranch: null,
    });
    const confirmNoWorktree = vi.fn().mockResolvedValueOnce(true);

    await expect(
      confirmReturnToBacklogPrompts({
        projectId: 2,
        issueId: 21,
        isLinkedSessionRunning: false,
        messages: testMessages,
        confirm: confirmNoWorktree,
      }),
    ).resolves.toEqual({ confirmed: true, shouldDeleteWorktree: false });
    expect(invokeMock).toHaveBeenCalledWith("get_issue_worktree_status", {
      input: { projectId: 2, issueId: 21 },
    });
    expect(confirmNoWorktree).toHaveBeenCalledTimes(1);

    // exists=true 但 canDelete=false 同样跳过第二步弹窗（覆盖 && 右侧隔离分支）
    const getWorktreeStatus = vi.fn().mockResolvedValueOnce({
      exists: true,
      canDelete: false,
      workspacePath: "/tmp/ext",
      workspaceBranch: "ext",
    });
    const confirmExternal = vi.fn().mockResolvedValueOnce(true);
    await expect(
      confirmReturnToBacklogPrompts({
        projectId: 2,
        issueId: 22,
        isLinkedSessionRunning: true,
        messages: testMessages,
        confirm: confirmExternal,
        getWorktreeStatus,
      }),
    ).resolves.toEqual({ confirmed: true, shouldDeleteWorktree: false });
    expect(confirmExternal).toHaveBeenCalledTimes(1);
  });

  it("confirmReturnToBacklogPrompts 存在可删 worktree 时弹出 destructive 确认并透传查询异常", async () => {
    const getWorktreeStatus = vi.fn().mockResolvedValue({
      exists: true,
      canDelete: true,
      workspacePath: "/tmp/wt",
      workspaceBranch: "issue-23",
    });
    const confirmDelete = vi
      .fn()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true);

    await expect(
      confirmReturnToBacklogPrompts({
        projectId: 4,
        issueId: 23,
        isLinkedSessionRunning: true,
        messages: testMessages,
        confirm: confirmDelete,
        getWorktreeStatus,
      }),
    ).resolves.toEqual({ confirmed: true, shouldDeleteWorktree: true });
    expect(confirmDelete).toHaveBeenNthCalledWith(2, {
      title: testMessages.issues.worktreeConflictTitle,
      message: testMessages.issues.worktreeConflictMessage,
      confirmLabel: testMessages.issues.worktreeConflictDeleteLabel,
      cancelLabel: testMessages.issues.worktreeConflictKeepLabel,
      confirmVariant: "destructive",
    });

    const confirmKeep = vi
      .fn()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    await expect(
      confirmReturnToBacklogPrompts({
        projectId: 4,
        issueId: 23,
        isLinkedSessionRunning: false,
        messages: testMessages,
        confirm: confirmKeep,
        getWorktreeStatus,
      }),
    ).resolves.toEqual({ confirmed: true, shouldDeleteWorktree: false });

    const queryError = new Error("worktree probe failed");
    getWorktreeStatus.mockRejectedValueOnce(queryError);
    await expect(
      confirmReturnToBacklogPrompts({
        projectId: 4,
        issueId: 23,
        isLinkedSessionRunning: false,
        messages: testMessages,
        confirm: vi.fn().mockResolvedValueOnce(true),
        getWorktreeStatus,
      }),
    ).rejects.toThrow("worktree probe failed");
  });
});
