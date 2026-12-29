import { invokeCommand } from "./command-client";
import type { AgentDisplayMode } from "../agents/agent-display-mode";
import type { AgentType } from "../agents/agent-type";

export type { AgentDisplayMode } from "../agents/agent-display-mode";
export type AgentScope = "project" | "global";
export type WorkspaceMode = "current_branch" | "worktree";

// ADR-0020：displayMode（json/tui）默认 json；enabled（默认 true）。
// 与 Rust `AgentProfileRecord` 字段一一对应（camelCase 跨边界）。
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

export interface AgentProfileListResponse {
  profiles: AgentProfileRecord[];
}

export type ModelCostTier = "free" | "paid";

export interface AgentModel {
  modelId: string;
  /** 发给 LLM 的模型参数；缺省时与 modelId 相同。 */
  wireModel?: string;
  displayName?: string;
  isDefault?: boolean;
  defaultReasoningEffort?: string;
  supportedReasoningEfforts: string[];
  supportsReasoningEffort?: boolean;
  costTier?: ModelCostTier;
}

/** Agent UI 能力投影，由后端 list_agent_models 下发（与 Rust AgentUiCapabilities 对齐）。 */
export interface AgentUiCapabilities {
  modelTypeLabel: string;
  canShowModel: boolean;
  supportsModelSwitching: boolean;
  supportsReasoningEffort: boolean;
  supportsModes: boolean;
  /** 是否支持 TUI 路径的 Agent Session 续接（ADR-0033）。 */
  supportsTuiResume: boolean;
}

export interface ListAgentModelsResult {
  models: AgentModel[];
  /** 模型列表是否只读（第三方接口不允许切换）。 */
  isReadOnly?: boolean;
  /** 模型目录是否回退自内置静态表（仅冷启动无历史探测且回退时为 true）。 */
  isFallback?: boolean;
  /** Provider UI 能力（模型展示 / Think / modes 等）。 */
  capabilities: AgentUiCapabilities;
}

export type AgentAttachmentKindLiteral =
  | "image"
  | "pdf"
  | "word"
  | "text"
  | "generic";

export interface AgentMessageAttachment {
  /** `saveAgentAttachment` 返回的落盘绝对路径。 */
  path: string;
  /** 经过 sanitize 的展示名。 */
  displayName: string;
  kind: AgentAttachmentKindLiteral;
}

export interface SendAgentMessageInput {
  projectId: number;
  sessionId: number;
  message: string;
  /** 随消息发送的已落盘附件；空数组表示纯文本消息。 */
  attachments?: AgentMessageAttachment[];
}

export interface DeleteAgentSessionInput {
  projectId: number;
  sessionId: number;
  deleteWorktree?: boolean;
}

export interface DeleteAgentSessionResult {
  sessionId: number;
}

export interface StandaloneInitialAttachmentInput {
  sourcePath: string;
  displayName: string;
}

export interface StartStandaloneAgentSessionInput {
  projectId: number;
  agentProfileId: number;
  workspaceMode?: WorkspaceMode;
  targetBranch?: string | null;
  worktreeSetupCommand?: string | null;
  model?: string | null;
  title?: string | null;
  initialPrompt?: string | null;
  initialAttachments?: StandaloneInitialAttachmentInput[] | null;
  requestId?: string | null;
  skillIds?: number[];
}

export interface StartStandaloneAgentSessionResult {
  sessionId: number;
}

/** 按「项目（可选）+ Agent Profile」查模型目录的入参（Run Dialog 启动前或工作室详情使用，不依赖 session）。 */
export interface ListAgentProfileModelsInput {
  projectId?: number | null;
  agentProfileId: number;
  forceRefresh?: boolean;
}

export function listAgentProfiles(
  input: ListAgentProfilesInput,
): Promise<AgentProfileListResponse> {
  return invokeCommand<AgentProfileListResponse>("list_agent_profiles", {
    input,
  });
}

export function listAgentProfileModels(
  input: ListAgentProfileModelsInput,
): Promise<ListAgentModelsResult> {
  return invokeCommand<ListAgentModelsResult>("list_agent_profile_models", {
    input,
  });
}

export function startStandaloneAgentSession(
  input: StartStandaloneAgentSessionInput,
): Promise<StartStandaloneAgentSessionResult> {
  return invokeCommand<StartStandaloneAgentSessionResult>(
    "start_standalone_agent_session",
    { input },
  );
}

export function sendAgentMessage(input: SendAgentMessageInput): Promise<void> {
  return invokeCommand("send_agent_message", { input });
}

export function deleteAgentSession(
  input: DeleteAgentSessionInput,
): Promise<DeleteAgentSessionResult> {
  return invokeCommand<DeleteAgentSessionResult>("delete_agent_session", {
    input,
  });
}
