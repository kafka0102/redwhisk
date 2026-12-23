import { invokeCommand } from "../commands/command-client";
import type { ProjectWorkspaceInput } from "./workspace-commands";

export interface CheckoutBranchItem {
  name: string;
  authorName: string;
  shortHash: string;
  message: string;
  /** 最后提交时间，epoch 毫秒。 */
  committedAt: number;
}

export interface ProjectCheckoutBranchesResponse {
  currentBranch: string;
  hasUncommittedChanges: boolean;
  localBranches: CheckoutBranchItem[];
  remoteBranches: CheckoutBranchItem[];
}

export function listProjectCheckoutBranches(
  input: ProjectWorkspaceInput,
): Promise<ProjectCheckoutBranchesResponse> {
  return invokeCommand<ProjectCheckoutBranchesResponse>(
    "list_project_checkout_branches",
    { input },
  );
}

export function fetchProjectRemotes(
  input: ProjectWorkspaceInput,
): Promise<void> {
  return invokeCommand<void>("fetch_project_remotes", { input });
}

export type CheckoutBranchKind = "local" | "remote";

export interface ProjectCheckoutBranchInput extends ProjectWorkspaceInput {
  kind: CheckoutBranchKind;
  /** 本地分支短名，或完整 remote-tracking 名（如 origin/feature/foo）。 */
  name: string;
}

export interface ProjectCheckoutBranchResponse {
  branch: string;
}

export function checkoutProjectBranch(
  input: ProjectCheckoutBranchInput,
): Promise<ProjectCheckoutBranchResponse> {
  return invokeCommand<ProjectCheckoutBranchResponse>(
    "checkout_project_branch",
    {
      input,
    },
  );
}

export interface ProjectCreateBranchInput extends ProjectWorkspaceInput {
  /** 新分支名（无前端格式校验，空/非法由 Git 拒绝）。 */
  name: string;
}

export interface ProjectCreateBranchResponse {
  branch: string;
}

export function createProjectBranch(
  input: ProjectCreateBranchInput,
): Promise<ProjectCreateBranchResponse> {
  return invokeCommand<ProjectCreateBranchResponse>("create_project_branch", {
    input,
  });
}

export function listProjectMergeBranches(
  input: ProjectWorkspaceInput,
): Promise<ProjectCheckoutBranchesResponse> {
  return invokeCommand<ProjectCheckoutBranchesResponse>(
    "list_project_merge_branches",
    { input },
  );
}

export interface ProjectMergeBranchInput extends ProjectWorkspaceInput {
  kind: CheckoutBranchKind;
  /** 本地分支短名，或完整 remote-tracking 名（如 origin/feature/foo）。 */
  name: string;
}

export interface ProjectMergeBranchResponse {
  branch: string;
  alreadyUpToDate: boolean;
}

export function mergeProjectBranch(
  input: ProjectMergeBranchInput,
): Promise<ProjectMergeBranchResponse> {
  return invokeCommand<ProjectMergeBranchResponse>("merge_project_branch", {
    input,
  });
}

export function pullProjectWorktree(
  input: ProjectWorkspaceInput,
): Promise<void> {
  return invokeCommand<void>("pull_project_worktree", { input });
}

export function pushProjectWorktree(
  input: ProjectWorkspaceInput,
): Promise<void> {
  return invokeCommand<void>("push_project_worktree", { input });
}

export function deleteCodeWorkspaceWorktree(
  input: ProjectWorkspaceInput,
): Promise<void> {
  return invokeCommand<void>("delete_code_workspace_worktree", { input });
}

export type {
  WorkspaceRemoteOperation,
  WorkspaceRemoteProgressEvent,
  WorkspaceRemoteProgressPhase,
} from "./workspace-remote-progress-types";
