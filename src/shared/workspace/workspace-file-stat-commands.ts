import { invokeCommand } from "../commands/command-client";

export interface StatProjectWorktreeFilesInput {
  projectId: number;
  sessionId?: number | null;
  workspacePath?: string | null;
  filePaths: string[];
}

export interface WorkspaceFileExistenceEntry {
  filePath: string;
  exists: boolean;
}

export interface WorkspaceFileExistenceBatchResponse {
  entries: WorkspaceFileExistenceEntry[];
}

export function statProjectWorktreeFiles(
  input: StatProjectWorktreeFilesInput,
): Promise<WorkspaceFileExistenceBatchResponse> {
  return invokeCommand<WorkspaceFileExistenceBatchResponse>(
    "stat_project_worktree_files",
    { input },
  );
}
