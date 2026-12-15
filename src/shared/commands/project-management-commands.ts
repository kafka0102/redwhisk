import { invokeCommand } from "./command-client";

export type ProjectWorktreeLocation =
  | "repo_sibling"
  | "repo_internal"
  | "user_home";

export type ProjectPathStatus = "available" | "missing";

export interface ProjectRecord {
  id: number;
  name: string;
  repoPath: string;
  worktreeLocation: ProjectWorktreeLocation;
  worktreeSetupCommand: string;
  completionAction: "merge_to_base" | "open_pull_request";
  prTarget: "issue_base" | "repo_default";
  prDraft: boolean;
  confirmCompletionAction: boolean;
  createdAt: number;
  lastOpenedAt: number;
  hiddenInAll: boolean;
  pinnedAt: number | null;
  lastIssueActivityAt: number | null;
  defaultWorkflowId: number | null;
  // Rust ProjectSummary.code_workspaces 是 Vec<CodeWorkspaceRoot>，无 skip_serializing_if，
  // 序列化时键始终存在（值可能为空数组）。前端 ProjectRecord.codeWorkspaces 与之同步。
  codeWorkspaces: Array<{
    branch: string;
    path: string;
    isProjectRoot: boolean;
  }>;
}

export interface RemoveProjectFromListInput {
  projectId: number;
}

export interface DeleteProjectInput {
  projectId: number;
}

export interface SetProjectGlobalVisibilityInput {
  projectId: number;
  hiddenInAll: boolean;
}

export interface SetProjectPinnedInput {
  projectId: number;
  pinned: boolean;
}

export const PROJECT_LIST_CHANGED_EVENT = "project-list-changed";

export interface ProjectListChangedEvent {
  projectId: number;
  reason: string;
}

export interface ProjectListItem extends Omit<ProjectRecord, "codeWorkspaces"> {
  pathStatus: ProjectPathStatus;
}

export interface ProjectListResponse {
  projects: ProjectListItem[];
}

export function listProjects(): Promise<ProjectListResponse> {
  return invokeCommand<ProjectListResponse>("list_projects");
}

export function setProjectGlobalVisibility(
  input: SetProjectGlobalVisibilityInput,
): Promise<ProjectRecord> {
  return invokeCommand<ProjectRecord>("set_project_global_visibility", {
    input,
  });
}

export function setProjectPinned(
  input: SetProjectPinnedInput,
): Promise<ProjectRecord> {
  return invokeCommand<ProjectRecord>("set_project_pinned", { input });
}

export function removeProjectFromList(
  input: RemoveProjectFromListInput,
): Promise<void> {
  return invokeCommand<void>("remove_project_from_list", { input });
}

export function deleteProject(input: DeleteProjectInput): Promise<void> {
  return invokeCommand<void>("delete_project", { input });
}
