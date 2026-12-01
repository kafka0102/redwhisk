import { invokeCommand } from "../../shared/commands/command-client";

// AgentType 统一定义在中性共享模块，避免多处定义冲突与 cross-feature 类型依赖。
// 后端 AgentType 枚举（Codex/Claude）序列化为 "codex"/"claude"；
// "claude_code" 为前端 UI 别名（agent-visuals 视作 Claude）。
export type { AgentType } from "../../shared/agents/agent-type";
import type { AgentType } from "../../shared/agents/agent-type";

export type AgentScope = "project" | "global";
export type AgentSkillScope = "project" | "global";
export type AgentSkillRefreshStatus = "idle" | "loading" | "ready" | "failed";
export type ProjectLabelScope = "project" | "global";

// ADR-0020：displayMode（json/tui）默认 json；enabled（默认 true）。
// 与 Rust `AgentProfileRecord` 字段一一对应（camelCase 跨边界）。
export type AgentDisplayMode = "json" | "tui";
export const AGENT_PROFILE_LIMIT_PER_SCOPE = 30;

export interface AgentProfileRecord {
  id: number;
  name: string;
  agentType: AgentType;
  command: string;
  scope: AgentScope;
  projectId: number | null;
  mode: string;
  dangerous: boolean;
  defaultSkill: string;
  promptTemplate: string;
  del: number;
  displayMode: AgentDisplayMode;
  enabled: boolean;
  displayOrder: number;
}

export interface ListAgentProfilesInput {
  scope: AgentScope;
  projectId?: number | null;
}

export interface SaveAgentProfileInput {
  id?: number;
  name: string;
  agentType: AgentType;
  command: string;
  scope: AgentScope;
  projectId?: number | null;
  mode: string;
  dangerous: boolean;
  defaultSkill: string;
  promptTemplate: string;
  displayMode: AgentDisplayMode;
  enabled: boolean;
}

// ADR-0020：参数预览入参。与 Rust `PreviewAgentCommandArgsInput` 一一对应（camelCase）。
export interface PreviewAgentCommandArgsInput {
  agentType: AgentType;
  command: string;
  mode: string;
  dangerous: boolean;
}

export interface AgentProfileListResponse {
  profiles: AgentProfileRecord[];
}

export interface DeleteAgentProfileInput {
  id: number;
}

export interface SaveAgentDisplayOrderInput {
  profileIds: number[];
}

export interface AgentSkillRecord {
  name: string;
  path: string;
  agentType: AgentType;
  scope: AgentSkillScope;
  projectId: number | null;
  sourceRoot: string;
}

export interface ListAgentSkillsInput {
  agentType?: AgentType;
  projectId?: number | null;
}

export interface RefreshAgentSkillsInput {
  projectId?: number | null;
}

export interface RefreshAgentSkillsResult {
  changedCount: number;
}

export interface ReconcileSavedAgentSkillsInput {
  scope: AgentSkillScope;
  projectId?: number | null;
}

export interface AgentSkillListResponse {
  skills: AgentSkillRecord[];
  globalStatus: AgentSkillRefreshStatus;
  projectStatus: AgentSkillRefreshStatus;
  lastError: string | null;
}

export interface ProjectLabelRecord {
  id: number;
  name: string;
  scope: ProjectLabelScope;
  projectId: number | null;
  color: string;
  workflowSkill: string | null;
  // Rust ProjectLabelRecord.del: i64（始终序列化）；前端不直接消费，
  // 但需声明字段以维持 Rust→TS 契约对齐（parity gate）。
  del: number;
}

export interface SavedAgentSkillPath {
  agentType: AgentType;
  path: string;
}

export interface SavedAgentSkillRecord {
  id: number;
  name: string;
  scope: AgentSkillScope;
  projectId: number | null;
  skillPaths: SavedAgentSkillPath[];
}

export interface SaveSavedAgentSkillInput {
  id?: number;
  name: string;
  scope: AgentSkillScope;
  projectId?: number | null;
  skillPaths: SavedAgentSkillPath[];
}

export interface ListSavedAgentSkillsInput {
  scope?: AgentSkillScope;
  projectId?: number | null;
}

export interface SavedAgentSkillListResponse {
  skills: SavedAgentSkillRecord[];
}

export interface DeleteSavedAgentSkillInput {
  id: number;
}

export interface ListProjectLabelsInput {
  scope: ProjectLabelScope;
  projectId?: number | null;
}

// 全局 Label 与项目级 Label 同名（大小写不敏感，与后端 find_duplicate_name 的 lower() 一致）
// 时，项目级覆盖全局级：本项目内该全局 Label 不再可用。该判定在设置面板（覆盖行提示）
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

export interface ProjectLabelListResponse {
  labels: ProjectLabelRecord[];
}

export interface SaveProjectLabelInput {
  id?: number;
  name: string;
  scope: ProjectLabelScope;
  projectId?: number | null;
  color: string;
  workflowSkill?: string | null;
}

export interface DeleteProjectLabelInput {
  id: number;
}

export interface AgentCommandCheckResult {
  command: string;
  detectedAgentType?: AgentType;
  versionOutput?: string;
}

export interface UserProfileRecord {
  id: number;
  name: string;
  avatarPath: string | null;
}

export interface UpdateUserProfileInput {
  name?: string;
  avatarSourcePath?: string;
}

export interface TestAgentCommandInput {
  agentType: AgentType;
  command: string;
}

export function detectCodexCommand(): Promise<AgentCommandCheckResult> {
  return invokeCommand<AgentCommandCheckResult>("detect_codex_command");
}

export function testAgentCommand(
  input: TestAgentCommandInput,
): Promise<AgentCommandCheckResult> {
  return invokeCommand<AgentCommandCheckResult>("test_agent_command", {
    input,
  });
}

export function getUserProfile(): Promise<UserProfileRecord> {
  return invokeCommand<UserProfileRecord>("get_user_profile");
}

export function updateUserProfile(
  input: UpdateUserProfileInput,
): Promise<UserProfileRecord> {
  return invokeCommand<UserProfileRecord>("update_user_profile", { input });
}

export function listAgentProfiles(
  input: ListAgentProfilesInput,
): Promise<AgentProfileListResponse> {
  return invokeCommand<AgentProfileListResponse>("list_agent_profiles", {
    input,
  });
}

export function saveAgentProfile(
  input: SaveAgentProfileInput,
): Promise<AgentProfileRecord> {
  return invokeCommand<AgentProfileRecord>("save_agent_profile", {
    input,
  });
}

// ADR-0020：预览某 profile 启动时附带的命令行参数（不含命令本身）。
// codex/claude 在 dangerous 下返回非空参数；opencode/grok 当前为空（占位 descriptor）。
export function previewAgentCommandArgs(
  input: PreviewAgentCommandArgsInput,
): Promise<string[]> {
  return invokeCommand<string[]>("preview_agent_command_args", {
    input,
  });
}

export function saveAgentDisplayOrder(
  input: SaveAgentDisplayOrderInput,
): Promise<void> {
  return invokeCommand("save_agent_display_order", {
    input,
  });
}

export function deleteAgentProfile(
  input: DeleteAgentProfileInput,
): Promise<void> {
  return invokeCommand("delete_agent_profile", {
    input,
  });
}

export function listAgentSkills(
  input: ListAgentSkillsInput,
): Promise<AgentSkillListResponse> {
  return invokeCommand<AgentSkillListResponse>("list_agent_skills", {
    input,
  });
}

export function refreshAgentSkills(
  input: RefreshAgentSkillsInput,
): Promise<RefreshAgentSkillsResult> {
  return invokeCommand<RefreshAgentSkillsResult>("refresh_agent_skills", {
    input,
  });
}

export function reconcileSavedAgentSkills(
  input: ReconcileSavedAgentSkillsInput,
): Promise<RefreshAgentSkillsResult> {
  return invokeCommand<RefreshAgentSkillsResult>(
    "reconcile_saved_agent_skills",
    {
      input,
    },
  );
}

export function listProjectLabels(
  input: ListProjectLabelsInput,
): Promise<ProjectLabelListResponse> {
  return invokeCommand<ProjectLabelListResponse>("list_project_labels", {
    input,
  });
}

export function saveProjectLabel(
  input: SaveProjectLabelInput,
): Promise<ProjectLabelRecord> {
  return invokeCommand<ProjectLabelRecord>("save_project_label", {
    input,
  });
}

export function deleteProjectLabel(
  input: DeleteProjectLabelInput,
): Promise<void> {
  return invokeCommand("delete_project_label", {
    input,
  });
}

export function listSavedAgentSkills(
  input: ListSavedAgentSkillsInput,
): Promise<SavedAgentSkillListResponse> {
  return invokeCommand("list_saved_agent_skills", {
    input,
  });
}

export function saveSavedAgentSkill(
  input: SaveSavedAgentSkillInput,
): Promise<SavedAgentSkillRecord> {
  return invokeCommand("save_saved_agent_skill", {
    input,
  });
}

export function deleteSavedAgentSkill(
  input: DeleteSavedAgentSkillInput,
): Promise<void> {
  return invokeCommand("delete_saved_agent_skill", {
    input,
  });
}

export type TuiHookAgentKind = "codex" | "grok" | "antigravity";

export interface TuiHookRegistrationStatus {
  codexRegistered: boolean;
  grokRegistered: boolean;
  antigravityRegistered: boolean;
  codexHooksOutdated: boolean;
  grokHooksOutdated: boolean;
  antigravityHooksOutdated: boolean;
  codexHooksFeatureEnabled: boolean;
  channelAvailable: boolean;
  registrationAllowed: boolean;
}

export interface TuiHookAgentInput {
  agent: TuiHookAgentKind;
}

export function detectTuiHookRegistration(): Promise<TuiHookRegistrationStatus> {
  return invokeCommand<TuiHookRegistrationStatus>(
    "detect_tui_hook_registration",
  );
}

export function installTuiHook(
  input: TuiHookAgentInput,
): Promise<TuiHookRegistrationStatus> {
  return invokeCommand<TuiHookRegistrationStatus>("install_tui_hook", {
    input,
  });
}

export function uninstallTuiHook(
  input: TuiHookAgentInput,
): Promise<TuiHookRegistrationStatus> {
  return invokeCommand<TuiHookRegistrationStatus>("uninstall_tui_hook", {
    input,
  });
}

export function enableCodexHooksFeature(): Promise<TuiHookRegistrationStatus> {
  return invokeCommand<TuiHookRegistrationStatus>("enable_codex_hooks_feature");
}
