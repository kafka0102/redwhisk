import type { ConfirmDialogOptions } from "@/components/ui/confirm-dialog";

import { invokeCommand } from "../commands/command-client";

export interface GetIssueWorktreeStatusInput {
  projectId: number;
  issueId: number;
}

/** Issue 关联 worktree 的残留状态（后端 `IssueWorktreeStatusResult`）。 */
export interface IssueWorktreeStatusResult {
  exists: boolean;
  canDelete: boolean;
  workspacePath: string | null;
  workspaceBranch: string | null;
}

export interface DeleteIssueWorktreeInput {
  projectId: number;
  issueId: number;
}

export interface DeleteIssueWorktreeResult {
  issueId: number;
  deleted: boolean;
  workspacePath: string | null;
}

export interface ReturnIssueToBacklogInput {
  projectId: number;
  issueId: number;
}

export interface ReturnIssueToBacklogResult {
  id: number;
  status: "backlog";
  updatedAt: number;
}

export interface ConfirmReturnToBacklogMessages {
  confirmTerminateAndReturnToBacklog: string;
  confirmReturnToBacklog: string;
  worktreeConflictTitle: string;
  worktreeConflictMessage: string;
  worktreeConflictDeleteLabel: string;
  worktreeConflictKeepLabel: string;
}

export interface ConfirmReturnToBacklogPromptsOptions {
  projectId: number;
  issueId: number;
  isLinkedSessionRunning: boolean;
  messages: {
    issues: ConfirmReturnToBacklogMessages;
  };
  confirm: (options: ConfirmDialogOptions) => Promise<boolean>;
  getWorktreeStatus?: (
    input: GetIssueWorktreeStatusInput,
  ) => Promise<IssueWorktreeStatusResult>;
}

export type ConfirmReturnToBacklogPromptsResult =
  | { confirmed: false }
  | { confirmed: true; shouldDeleteWorktree: boolean };

export function getIssueWorktreeStatus(
  input: GetIssueWorktreeStatusInput,
): Promise<IssueWorktreeStatusResult> {
  return invokeCommand<IssueWorktreeStatusResult>("get_issue_worktree_status", {
    input,
  });
}

export function deleteIssueWorktree(
  input: DeleteIssueWorktreeInput,
): Promise<DeleteIssueWorktreeResult> {
  return invokeCommand<DeleteIssueWorktreeResult>("delete_issue_worktree", {
    input,
  });
}

/** 将指定 Issue 退回至 `backlog` 状态（不复用同名 `AdvanceIssueStatusInput` 以保持 DTO parity 唯一声明）。 */
export function returnIssueToBacklog(
  input: ReturnIssueToBacklogInput,
): Promise<ReturnIssueToBacklogResult> {
  return invokeCommand<ReturnIssueToBacklogResult>("advance_issue_status", {
    input: {
      projectId: input.projectId,
      issueId: input.issueId,
      targetStatus: "backlog",
    },
  });
}

/**
 * 退回待办前的两步确认编排：先按关联会话是否运行中询问是否退回（必要时终止），
 * 确认后再检测是否存在可删除的同名残留 worktree 并按需询问是否删除。
 */
export async function confirmReturnToBacklogPrompts({
  projectId,
  issueId,
  isLinkedSessionRunning,
  messages,
  confirm,
  getWorktreeStatus = getIssueWorktreeStatus,
}: ConfirmReturnToBacklogPromptsOptions): Promise<ConfirmReturnToBacklogPromptsResult> {
  const isConfirmed = await confirm({
    message: isLinkedSessionRunning
      ? messages.issues.confirmTerminateAndReturnToBacklog
      : messages.issues.confirmReturnToBacklog,
  });
  if (!isConfirmed) {
    return { confirmed: false };
  }

  // 退回 Backlog 时，若存在上次运行残留的同名 worktree，叠加询问是否删除。
  // CurrentBranch 模式无 worktree session，getIssueWorktreeStatus 会返回 exists=false，自然跳过。
  const worktreeStatus = await getWorktreeStatus({ projectId, issueId });
  if (!worktreeStatus.exists || !worktreeStatus.canDelete) {
    return { confirmed: true, shouldDeleteWorktree: false };
  }

  const shouldDeleteWorktree = await confirm({
    title: messages.issues.worktreeConflictTitle,
    message: messages.issues.worktreeConflictMessage,
    confirmLabel: messages.issues.worktreeConflictDeleteLabel,
    cancelLabel: messages.issues.worktreeConflictKeepLabel,
    confirmVariant: "destructive",
  });
  return { confirmed: true, shouldDeleteWorktree };
}
