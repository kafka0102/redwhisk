import { invokeCommand } from "../commands/command-client";

export interface DeleteIssueInput {
  projectId: number;
  issueId: number;
  syncDeleteHost?: boolean;
}

export interface DeleteIssueWorktreeCleanup {
  repoPath: string;
  workspacePath: string;
  workspaceBranch: string;
}

export interface DeleteIssueResult {
  issueId: number;
  linkedSessionId: number | null;
  // Rust 带 skip_serializing_if = "Option::is_none"：键可能缺失，TS 用 ?。
  linkedSessionLogPath?: string | null;
  worktreeCleanup?: DeleteIssueWorktreeCleanup | null;
}

export function deleteIssue(
  input: DeleteIssueInput,
): Promise<DeleteIssueResult> {
  return invokeCommand<DeleteIssueResult>("delete_issue", {
    input,
  });
}
