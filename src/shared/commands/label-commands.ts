import { invokeCommand } from "./command-client";

export type ProjectLabelScope = "project" | "global";

export interface ProjectLabelIssueStats {
  total: number;
  open: number;
  running: number;
}

export interface ProjectLabelRecord {
  id: number;
  name: string;
  scope: ProjectLabelScope;
  projectId: number | null;
  color: string;
  workflowSkill: string | null;
  workflowIds: number[];
  skillIds: number[];
  // Rust ProjectLabelRecord.del: i64（始终序列化）；前端不直接消费，
  // 但需声明字段以维持 Rust→TS 契约对齐（parity gate）。
  del: number;
  issueStats?: ProjectLabelIssueStats | null;
}

export interface ListProjectLabelsInput {
  scope?: ProjectLabelScope | null;
  projectId?: number | null;
}

export interface ProjectLabelListResponse {
  labels: ProjectLabelRecord[];
}

export interface SaveProjectLabelInput {
  id?: number | null;
  name: string;
  scope?: ProjectLabelScope | null;
  projectId?: number | null;
  color: string;
  workflowSkill?: string | null;
  workflowIds?: number[] | null;
  skillIds?: number[] | null;
}

export interface DeleteProjectLabelInput {
  id: number;
}

export interface GetProjectLabelDeleteImpactInput {
  id: number;
}

export interface ProjectLabelDeleteImpact {
  labelId: number;
  workflowNames: string[];
  skillNames: string[];
  issueStats?: ProjectLabelIssueStats | null;
}

export function listProjectLabels(
  input?: ListProjectLabelsInput,
): Promise<ProjectLabelListResponse> {
  return invokeCommand<ProjectLabelListResponse>(
    "list_project_labels",
    input ? { input } : undefined,
  );
}

export function saveProjectLabel(
  input: SaveProjectLabelInput,
): Promise<ProjectLabelRecord> {
  return invokeCommand<ProjectLabelRecord>("save_project_label", {
    input,
  });
}

export function getProjectLabelDeleteImpact(
  input: GetProjectLabelDeleteImpactInput,
): Promise<ProjectLabelDeleteImpact> {
  return invokeCommand<ProjectLabelDeleteImpact>(
    "get_project_label_delete_impact",
    { input },
  );
}

export function deleteProjectLabel(
  input: DeleteProjectLabelInput,
): Promise<void> {
  return invokeCommand("delete_project_label", {
    input,
  });
}
