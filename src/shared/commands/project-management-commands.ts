import type { ProjectRecord } from "../../features/project/project-commands";
import { invokeCommand } from "./command-client";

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
