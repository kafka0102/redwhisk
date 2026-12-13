import { invokeCommand } from "./command-client";

export type ProjectLabelScope = "project" | "global";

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
}

// 全局 Label 与项目级 Label 同名（大小写不敏感，与后端 find_duplicate_name 的 lower() 一致）
// 时，项目级覆盖全局级：本项目内该全局 Label 不再可用。该判定在标签管理面板（覆盖行提示）
// 与 Issue 标签下拉（隐藏被覆盖的全局 Label）共用。
export function isGlobalLabelOverridden(
  label: ProjectLabelRecord,
  projectLabels: ProjectLabelRecord[],
): boolean {
  if (label.scope !== "global") {
    return false;
  }

  const name = label.name.toLowerCase();
  return projectLabels.some(
    (projectLabel) => projectLabel.name.toLowerCase() === name,
  );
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
