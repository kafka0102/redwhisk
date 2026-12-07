import { invokeCommand } from "../../shared/commands/command-client";
import type {
  ProjectPathStatus,
  ProjectRecord,
  ProjectWorktreeLocation,
} from "../../shared/commands/project-management-commands";
import type {
  IssueSourceMode,
  IssueSyncScope,
  ProjectIssueConnection,
} from "../settings/issue-source-commands";

export {
  PROJECT_LIST_CHANGED_EVENT,
  deleteProject,
  removeProjectFromList,
  setProjectGlobalVisibility,
  setProjectPinned,
  type DeleteProjectInput,
  type ProjectListChangedEvent,
  type ProjectPathStatus,
  type ProjectRecord,
  type ProjectWorktreeLocation,
  type RemoveProjectFromListInput,
  type SetProjectGlobalVisibilityInput,
  type SetProjectPinnedInput,
} from "../../shared/commands/project-management-commands";

export interface LocalDataStatus {
  databaseExists: boolean;
  currentVersion: string | null;
  appliedVersions: string[];
}

export interface CreateProjectInput {
  name: string;
  repoPath: string;
  worktreeLocation: ProjectWorktreeLocation;
  worktreeSetupCommand: string;
  completionAction?: "merge_to_base" | "open_pull_request";
  prTarget?: "issue_base" | "repo_default";
  prDraft?: boolean;
  confirmCompletionAction?: boolean;
  issueSourceMode?: IssueSourceMode;
  issueSyncScope?: IssueSyncScope;
  issueSyncLabel?: string;
  issueSyncEnabled?: boolean;
  issueSyncIntervalSeconds?: number;
  issueWritebackCloseOnComplete?: boolean;
  issueWritebackCloseOnPrMerge?: boolean;
  issueWritebackComment?: boolean;
}

export interface ValidateProjectRepoPathInput {
  repoPath: string;
  probeConnection?: boolean;
}

export interface ValidateProjectRepoPathResponse {
  repoPath: string;
  suggestedName: string;
  host: "github" | "gitlab" | "none";
  completionAction: "merge_to_base" | "open_pull_request";
  confirmCompletionAction: boolean;
  existingProject?: ValidatedExistingProject;
  connection?: ProjectIssueConnection;
  repoDefaultBranch?: string;
}

export interface ValidatedExistingProject {
  id: number;
  removed: boolean;
  name: string;
  worktreeLocation: ProjectWorktreeLocation;
  worktreeSetupCommand: string;
  issueSourceMode: IssueSourceMode;
  issueSyncScope: IssueSyncScope;
  issueSyncLabel: string | null;
  issueSyncEnabled: boolean;
  issueSyncIntervalSeconds: number;
  issueWritebackCloseOnComplete: boolean;
  issueWritebackCloseOnPrMerge: boolean;
  issueWritebackComment: boolean;
  completionAction: "merge_to_base" | "open_pull_request";
  prTarget: "issue_base" | "repo_default";
  prDraft: boolean;
  confirmCompletionAction: boolean;
}

export interface OpenProjectInput {
  projectId: number;
}

export interface UpdateProjectSettingsInput {
  projectId: number;
  name: string;
  repoPath: string;
  worktreeLocation: ProjectWorktreeLocation;
  worktreeSetupCommand: string;
  completionAction?: "merge_to_base" | "open_pull_request";
  prTarget?: "issue_base" | "repo_default";
  prDraft?: boolean;
  confirmCompletionAction?: boolean;
}

export interface ProjectListItem extends Omit<ProjectRecord, "codeWorkspaces"> {
  pathStatus: ProjectPathStatus;
  hasOpenWindow: boolean;
}

export interface ProjectListResponse {
  projects: ProjectListItem[];
}

export interface OpenProjectWindowResponse {
  projectId: number;
  windowLabel: string;
}

export interface GetProjectIconInput {
  projectId: number;
}

export interface ProjectIconResponse {
  projectId: number;
  dataUri: string | null;
}

export function initializeLocalData(): Promise<LocalDataStatus> {
  return invokeCommand<LocalDataStatus>("initialize_local_data");
}

export function createProject(
  input: CreateProjectInput,
): Promise<ProjectRecord> {
  return invokeCommand<ProjectRecord>("create_project", { input });
}

export function validateProjectRepoPath(
  input: ValidateProjectRepoPathInput,
): Promise<ValidateProjectRepoPathResponse> {
  return invokeCommand<ValidateProjectRepoPathResponse>(
    "validate_project_repo_path",
    { input },
  );
}

export function listProjects(): Promise<ProjectListResponse> {
  return invokeCommand<ProjectListResponse>("list_projects");
}

export function openProject(input: OpenProjectInput): Promise<ProjectRecord> {
  return invokeCommand<ProjectRecord>("open_project", { input });
}

export function updateProjectSettings(
  input: UpdateProjectSettingsInput,
): Promise<ProjectRecord> {
  return invokeCommand<ProjectRecord>("update_project_settings", {
    input,
  });
}

export function openProjectWindow(
  input: OpenProjectInput,
): Promise<OpenProjectWindowResponse> {
  return invokeCommand<OpenProjectWindowResponse>("open_project_window", {
    input,
  });
}

export function getProjectIcon(
  input: GetProjectIconInput,
): Promise<ProjectIconResponse> {
  return invokeCommand<ProjectIconResponse>("get_project_icon", { input });
}
