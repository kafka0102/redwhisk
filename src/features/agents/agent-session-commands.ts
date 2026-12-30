import { invokeCommand } from "../../shared/commands/command-client";
import {
  deleteAgentSession,
  listAgentProfileModels,
  sendAgentMessage,
  startStandaloneAgentSession,
  type AgentMessageAttachment,
  type DeleteAgentSessionInput,
  type DeleteAgentSessionResult,
  type ListAgentProfileModelsInput,
  type SendAgentMessageInput,
  type StandaloneInitialAttachmentInput,
  type StartStandaloneAgentSessionInput,
  type StartStandaloneAgentSessionResult,
  type WorkspaceMode,
} from "../../shared/commands/standalone-agent-session-commands";
import type { AgentType } from "../../shared/agents/agent-type";
import type {
  AgentTimelineItem,
  ListAgentModelsResult,
  ListAgentModesResult,
  ReadAgentTimelineResult,
  SaveAgentAttachmentResult,
  TimelineViewScope,
} from "./agent-stream-types";

// 保持既有导入路径，同时让 AgentType 与跨 feature 共享会话命令由中性共享模块承载。
export type { AgentType } from "../../shared/agents/agent-type";
export type AgentSessionStatus = "running" | "closed" | "crashed" | "stopped";
export type AgentSessionKind =
  | "single_execution"
  | "standalone"
  | "workflow_node"
  | "subagent";
export type ManagedWorktreeStatus = "active" | "released" | "cleaned";
export type AgentSessionAttention = "none" | "requested";
export type IssueStatus =
  | "planning"
  | "backlog"
  | "running"
  | "review"
  | "blocked"
  | "completed"
  | "cancelled";
export type {
  AgentMessageAttachment,
  DeleteAgentSessionInput,
  DeleteAgentSessionResult,
  ListAgentProfileModelsInput,
  SendAgentMessageInput,
  StandaloneInitialAttachmentInput,
  StartStandaloneAgentSessionInput,
  StartStandaloneAgentSessionResult,
  WorkspaceMode,
};
export {
  deleteAgentSession,
  listAgentProfileModels,
  sendAgentMessage,
  startStandaloneAgentSession,
};
// Rust WorktreeOwner 枚举（redwhisk / external）序列化为 snake_case 字面量。
// AgentSessionListItem.worktreeOwner 与之同 shape，前端 UI 据此区分 RedWhisk 管理 vs 外部 worktree。
export type WorktreeOwner = "redwhisk" | "external";
export type OriginalSessionUnavailableReason =
  | "tui_resume_not_supported"
  | "missing_session_id"
  | "workspace_missing_unsupported_agent"
  | "project_dir_missing";

export interface AgentSessionListItem {
  sessionId: number;
  /** 项目内 session 自增编号（用于日志命名等，不在 UI 展示）。 */
  number: number;
  projectId: number;
  projectName: string;
  issueId: number | null;
  /** 关联 Issue 的项目内编号（展示用）；与全局 issueId 区分。无关联 Issue 时为 null。 */
  issueNumber: number | null;
  issueTitle: string | null;
  issueStatus: IssueStatus | null;
  issueSource: "local" | "remote" | null;
  issueExternalProvider: "github" | "gitlab" | null;
  agentProfileId: number;
  agentProfileName: string;
  workflowSkillName: string | null;
  canCompleteClean: boolean;
  canCompleteAgentCommit: boolean;
  title: string | null;
  agentType: AgentType;
  displayMode: "json" | "tui";
  status: AgentSessionStatus;
  attention: AgentSessionAttention;
  isTurnRunning: boolean;
  pendingPermissionCount?: number | null;
  workspaceMode: WorkspaceMode;
  workingDir: string;
  workspacePath: string | null;
  originBranch: string | null;
  targetBranch: string | null;
  workspaceBranch: string | null;
  // Rust WorktreeOwner（Redwhisk / External）→ "redwhisk" / "external"。
  worktreeOwner: WorktreeOwner;
  logPath: string;
  /** 完成后保留的运行日志。只读回放用它；未完成为 null。 */
  runtimeLogPath: string | null;
  latestOutput: string | null;
  lastActiveAt: number;
  startedAt: number;
  closedAt: number | null;
  processingMs: number;
  lastOutputAt: number | null;
  /** 运行参数模型：启动时认定并冻结的快照；历史 Session 为 null。 */
  startupModel: string | null;
  /** 运行参数模型展示名快照；历史 Session 且无法反查时省略。 */
  startupModelDisplayName?: string | null;
  /** Session Token 消耗累计输入；尚未收到用量为 null，已收到 0 为 0。 */
  tokenInput: number | null;
  /** Session Token 消耗累计输出；尚未收到用量为 null，已收到 0 为 0。 */
  tokenOutput: number | null;
  /** Session Token 消耗累计缓存读取；尚未收到用量为 null，已收到 0 为 0。 */
  tokenCache: number | null;
  /** Provider 原生会话标识；空白归一为 null。 */
  providerSessionId: string | null;
  /** 完成态不可打开原始会话的原因；可打开或非完成态为 null。 */
  originalSessionUnavailableReason: OriginalSessionUnavailableReason | null;
  sessionKind: AgentSessionKind;
  parentSessionId: number | null;
  workflowRunNodeId: string | null;
}

export interface AgentSessionListResponse {
  sessions: AgentSessionListItem[];
}

export interface IssueSharedWorktreeInfo {
  workspacePath: string;
  workspaceBranch: string;
  targetBranch: string | null;
  worktreeOwner: WorktreeOwner;
  refCount: number;
  status: ManagedWorktreeStatus;
  activeSessionIds: number[];
}

export interface ListIssueAgentSessionsInput {
  projectId: number;
  issueId: number;
  includeClosed?: boolean;
  includeDeleted?: boolean;
}

export interface ListIssueAgentSessionsResponse {
  sessions: AgentSessionListItem[];
  sharedWorktree: IssueSharedWorktreeInfo | null;
}

export interface SetAgentSessionAttentionInput {
  projectId: number;
  sessionId: number;
  attention: AgentSessionAttention;
}

export interface SetAgentSessionAttentionResult {
  sessionId: number;
  attention: AgentSessionAttention;
}

export type AgentSessionPromptKind = "follow_up" | "completion";

export interface InjectAgentSessionPromptInput {
  projectId: number;
  sessionId: number;
  prompt: string;
  kind: AgentSessionPromptKind;
}

export interface InjectAgentSessionPromptResult {
  sessionId: number;
  // Rust provider_session_id: Option<String> 无 skip_serializing_if，键始终存在。
  providerSessionId: string | null;
}

/** 与 Rust `IssueSessionStartProgressPhase` 同步（snake_case）。 */
export type StandaloneSessionStartProgressPhase =
  | "creating_worktree"
  | "copying_worktree_includes"
  | "running_setup_command"
  | "starting_session";

/** 与 Rust `StandaloneSessionStartProgressEvent` 同步。 */
export interface StandaloneSessionStartProgressEvent {
  requestId: string;
  projectId: number;
  phase: StandaloneSessionStartProgressPhase;
  command?: string;
}

export {
  STANDALONE_SESSION_START_PROGRESS_EVENT,
  isStandaloneSessionStartProgressEvent,
} from "./session-create/standalone-session-events";

export interface UpdateAgentSessionTitleInput {
  projectId: number;
  sessionId: number;
  title: string;
}

export interface UpdateAgentSessionTitleResult {
  sessionId: number;
  title: string;
}

export function listAgentSessions(
  projectId: number | null,
  options?: { status?: AgentSessionStatus },
): Promise<AgentSessionListResponse> {
  return invokeCommand<AgentSessionListResponse>("list_agent_sessions", {
    projectId,
    status: options?.status,
  });
}

export function listIssueAgentSessions(
  input: ListIssueAgentSessionsInput,
): Promise<ListIssueAgentSessionsResponse> {
  return invokeCommand<ListIssueAgentSessionsResponse>(
    "list_issue_agent_sessions",
    { input },
  );
}

export function setAgentSessionAttention(
  input: SetAgentSessionAttentionInput,
): Promise<SetAgentSessionAttentionResult> {
  return invokeCommand<SetAgentSessionAttentionResult>(
    "set_agent_session_attention",
    { input },
  );
}

export function injectAgentSessionPrompt(
  input: InjectAgentSessionPromptInput,
): Promise<InjectAgentSessionPromptResult> {
  return invokeCommand<InjectAgentSessionPromptResult>(
    "inject_agent_session_prompt",
    { input },
  );
}

export function updateAgentSessionTitle(
  input: UpdateAgentSessionTitleInput,
): Promise<UpdateAgentSessionTitleResult> {
  return invokeCommand<UpdateAgentSessionTitleResult>(
    "update_agent_session_title",
    {
      input,
    },
  );
}

// ---------------------------------------------------------------------------
// 结构化 Agent Session（codex app-server JSON-RPC 路径）命令
//
// 与上面 PTY 路径的命令并存。这些命令对应任务 3 新增的 11 个 Rust
// `#[tauri::command]`，DTO 与 `src-tauri/src/types/agent_session.rs` 镜像。
// 事件流类型见 `agent-stream-types.ts`（镜像
// `src-tauri/src/types/agent_session_stream.rs`）。
// ---------------------------------------------------------------------------

export type AgentPermissionDecisionLiteral = "accept" | "decline" | "cancel";
export type { AgentAttachmentKindLiteral } from "./agent-stream-types";

export interface ResumeAgentSessionInput {
  projectId: number;
  sessionId: number;
  /** 用户确认把已完成 Issue 切回运行中。 */
  reopenCompleted?: boolean;
  /** worktree 已删除时，用来重建的已有本地分支。 */
  workspaceBranch?: string | null;
}

export interface ResumeAgentSessionResult {
  sessionId: number;
  threadId: string;
}

export interface OpenOriginalAgentSessionInput {
  projectId: number;
  sessionId: number;
}

export interface OpenOriginalAgentSessionResult {
  terminalSessionId: number;
  name: string;
  workingDir: string;
  launchCommand: string;
  usedFallbackDir: boolean;
}

/** 把消息插入正在运行的 Turn。没有可插入的 Turn 时 reason 为 `noSteerableTurn`。 */
export function steerAgentTurn(input: SendAgentMessageInput): Promise<void> {
  return invokeCommand("steer_agent_turn", { input });
}

export interface CancelAgentTurnInput {
  projectId: number;
  sessionId: number;
}

export interface RespondAgentPermissionInput {
  projectId: number;
  sessionId: number;
  requestId: string;
  /** accept / decline / cancel。 */
  decision: AgentPermissionDecisionLiteral;
}

export interface SetAgentModelInput {
  projectId: number;
  sessionId: number;
  modelId: string;
}

export interface SetAgentThinkingInput {
  projectId: number;
  sessionId: number;
  /** reasoning effort 由 Agent 模型声明，常见值为 low / medium / high / xhigh。 */
  effort?: string;
}

export interface SetAgentModeInput {
  projectId: number;
  sessionId: number;
  modeId: string;
}

export interface ListAgentModelsInput {
  projectId: number;
  sessionId: number;
}

export interface ListAgentModesInput {
  projectId: number;
  sessionId: number;
}

export interface SaveAgentAttachmentInput {
  projectId: number;
  sessionId: number;
  /** 本地源路径（由 `@tauri-apps/plugin-dialog` 的 open() 返回）。 */
  sourcePath: string;
  displayName: string;
}

export interface ReadAgentTimelineInput {
  projectId: number;
  sessionId: number;
  /** 已覆盖到的会话日志字节。不传则回放整个打开窗口。 */
  sinceLogOffset?: number;
  /** 向上分页的独占字节上界。传入时读取该偏移之前的窗口。 */
  beforeLogOffset?: number;
  /** 向下分页的独占字节下界。传入时读取起始偏移严格大于该值的后续窗口。 */
  afterLogOffset?: number;
  /** 视图过滤范围：all（默认）、main 或 subagent。 */
  viewScope?: TimelineViewScope;
  /** 当 viewScope 为 subagent 时必填的子智能体标识。 */
  subagentId?: string;
  /** 可选单页最大估算字节覆盖（仅用于收紧默认 2 MiB 预算）。 */
  maxBytes?: number;
  /** 可选单页最大条目数覆盖（仅用于收紧默认 80 条预算）。 */
  maxItems?: number;
}

export interface SwitchAgentSessionDisplayModeInput {
  projectId: number;
  sessionId: number;
}

export interface SwitchAgentSessionDisplayModeResult {
  sessionId: number;
  displayMode: "json" | "tui";
  providerSessionId: string;
}

export function switchAgentSessionDisplayMode(
  input: SwitchAgentSessionDisplayModeInput,
): Promise<SwitchAgentSessionDisplayModeResult> {
  return invokeCommand<SwitchAgentSessionDisplayModeResult>(
    "switch_agent_session_display_mode",
    { input },
  );
}

export function resumeAgentSession(
  input: ResumeAgentSessionInput,
): Promise<ResumeAgentSessionResult> {
  return invokeCommand<ResumeAgentSessionResult>("resume_agent_session", {
    input,
  });
}

export function openOriginalAgentSession(
  input: OpenOriginalAgentSessionInput,
): Promise<OpenOriginalAgentSessionResult> {
  return invokeCommand<OpenOriginalAgentSessionResult>(
    "open_original_agent_session",
    { input },
  );
}

export function cancelAgentTurn(input: CancelAgentTurnInput): Promise<void> {
  return invokeCommand("cancel_agent_turn", { input });
}

export function respondAgentPermission(
  input: RespondAgentPermissionInput,
): Promise<void> {
  return invokeCommand("respond_agent_permission", { input });
}

export function setAgentModel(input: SetAgentModelInput): Promise<void> {
  return invokeCommand("set_agent_model", { input });
}

export function setAgentThinking(input: SetAgentThinkingInput): Promise<void> {
  return invokeCommand("set_agent_thinking", { input });
}

export function setAgentMode(input: SetAgentModeInput): Promise<void> {
  return invokeCommand("set_agent_mode", { input });
}

export function listAgentModels(
  input: ListAgentModelsInput,
): Promise<ListAgentModelsResult> {
  return invokeCommand<ListAgentModelsResult>("list_agent_models", { input });
}

export function listAgentModes(
  input: ListAgentModesInput,
): Promise<ListAgentModesResult> {
  return invokeCommand<ListAgentModesResult>("list_agent_modes", { input });
}

export function saveAgentAttachment(
  input: SaveAgentAttachmentInput,
): Promise<SaveAgentAttachmentResult> {
  return invokeCommand<SaveAgentAttachmentResult>("save_agent_attachment", {
    input,
  });
}

export function readAgentTimeline(
  input: ReadAgentTimelineInput,
): Promise<ReadAgentTimelineResult> {
  return invokeCommand<ReadAgentTimelineResult>("read_agent_timeline", {
    input,
  });
}

export interface ReadTimelineItemAtOffsetInput {
  projectId: number;
  sessionId: number;
  logOffset: number;
}

export function readTimelineItemAtOffset(
  input: ReadTimelineItemAtOffsetInput,
): Promise<AgentTimelineItem> {
  return invokeCommand<AgentTimelineItem>("read_timeline_item_at_offset", {
    input,
  });
}

export * from "./agent-terminal-commands";
