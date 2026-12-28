// Codex session 结构化事件流的跨边界类型契约（TS 镜像）。
//
// 镜像 `src-tauri/src/types/agent_session_stream.rs`。命名约定：
// - union 用 `type` 字段做 snake_case 判别（与 Rust serde tag 一致）
// - enum 字面量用 snake_case 字符串联合
// - struct 用 camelCase interface
//
// 供 message-stream（任务 4）与 composer（任务 5）消费；本文件只定义
// 类型，不包含运行时逻辑。

import type {
  AgentAttachmentKindLiteral,
  AgentMessageAttachment,
  AgentModel,
  AgentUiCapabilities,
  ListAgentModelsResult,
  ModelCostTier,
} from "../../shared/commands/standalone-agent-session-commands";

// ---------------------------------------------------------------------------
// 顶层结构化事件（对应 `agent-session-stream-event` 广播载荷的 `event` 字段）
// ---------------------------------------------------------------------------

export type AgentStreamEvent =
  | { type: "thread_started"; threadId: string }
  | { type: "turn_started"; turnId: string | null }
  | {
      type: "turn_completed";
      turnId: string | null;
      usage: AgentUsage | null;
      /** SDK result.stop_reason（正常 end_turn）。异常终止时为 max_tokens / 空值等。 */
      stopReason?: string | null;
      /** SDK result.subtype（success / error_max_tokens 等）。 */
      subtype?: string | null;
    }
  | {
      type: "turn_failed";
      turnId: string | null;
      error: string;
      code?: string;
    }
  | { type: "turn_canceled"; turnId: string | null; reason: string }
  | {
      type: "timeline";
      item: AgentTimelineItem;
      turnId?: string;
      seq: number;
      timestamp: number;
      /** 这一条最新一次快照在会话日志中的起始字节。 */
      logOffset?: number;
    }
  | {
      type: "timeline_delta";
      kind: AgentTimelineDeltaKind;
      messageId?: string;
      subagentId?: string;
      delta: string;
      baseUtf16Len: number;
      durationMs?: number;
    }
  | { type: "usage_updated"; usage: AgentUsage }
  | { type: "permission_requested"; request: AgentPermissionRequest }
  | { type: "permission_resolved"; requestId: string; resolution: string }
  | {
      type: "mode_changed";
      currentModeId: string;
      availableModes: AgentMode[];
    }
  | { type: "model_changed"; modelId: string }
  | { type: "effort_changed"; effort: string | null }
  | { type: "session_title_updated"; title: string }
  | { type: "available_commands_updated"; commands: AgentSlashCommand[] };

export type AgentTimelineDeltaKind = "assistant_message" | "reasoning";

export interface AgentTimelineDelta {
  kind: AgentTimelineDeltaKind;
  messageId?: string;
  subagentId?: string;
  delta: string;
  baseUtf16Len: number;
  durationMs?: number;
}

export type AgentSlashCommandSource =
  | "built_in"
  | "project_custom"
  | "user_custom"
  | "live_session"
  | "cached_session";

export interface AgentSlashCommand {
  name: string;
  description: string | null;
  inputHint: string | null;
  source: AgentSlashCommandSource;
}

// ---------------------------------------------------------------------------
// 广播载荷 envelope
// ---------------------------------------------------------------------------

export interface AgentStreamEventEnvelope {
  projectId: number;
  sessionId: number;
  seq: number;
  epoch: string;
  event: AgentStreamEvent;
  /** 刚写入的会话日志行起始字节。只在实时广播里出现。 */
  logOffset?: number;
}

// ---------------------------------------------------------------------------
// Timeline 项（消息流核心载荷）
// ---------------------------------------------------------------------------

export type AgentTimelineItem =
  | {
      type: "user_message";
      text: string;
      messageId?: string;
      attachments?: AgentMessageAttachment[];
    }
  | {
      type: "assistant_message";
      text: string;
      messageId?: string;
      /** 子智能体 thread id。缺省表示主智能体。 */
      subagentId?: string;
    }
  | {
      type: "reasoning";
      text: string;
      durationMs?: number;
      /** 子智能体 thread id。缺省表示主智能体。 */
      subagentId?: string;
    }
  | {
      type: "tool_call";
      callId: string;
      name: string;
      detail: ToolCallDetail;
      status: ToolCallStatus;
      error?: string;
      /** 子智能体 thread id。缺省表示主智能体。 */
      subagentId?: string;
    }
  | { type: "todo"; items: TodoItem[] }
  | { type: "error"; message: string }
  | {
      type: "compaction";
      status: CompactionStatus;
      /** 子智能体 thread id。缺省表示主智能体。 */
      subagentId?: string;
    }
  | {
      type: "subagent_roster";
      subagentId: string;
      status: SubagentRosterStatus;
    };

export type ToolCallDetail =
  | {
      type: "shell";
      command: string;
      output?: string;
      exitCode?: number;
    }
  | { type: "read"; path: string; content?: string }
  | { type: "edit"; path: string; diff?: string }
  | { type: "write"; path: string; content?: string }
  | {
      type: "search";
      query: string;
      mode: SearchMode;
      matches: string[];
    }
  | { type: "sub_agent"; childSessionId?: string }
  | {
      type: "collab_agent";
      prompt?: string;
      receiverThreadIds: string[];
      senderThreadId?: string;
    }
  | { type: "plan"; text: string }
  | { type: "unknown"; rawInput?: string; rawOutput?: string };

export type ToolCallStatus = "running" | "completed" | "failed" | "canceled";
export type SearchMode = "content" | "files_with_matches" | "count";
export type CompactionStatus = "loading" | "completed";
export type SubagentRosterStatus = "running" | "ended";

export interface TodoItem {
  text: string;
  completed: boolean;
}

// ---------------------------------------------------------------------------
// Token / 上下文窗口用量
// ---------------------------------------------------------------------------

export interface AgentUsage {
  inputTokens?: number;
  outputTokens?: number;
  contextWindowMaxTokens?: number;
  contextWindowUsedTokens?: number;
  sessionTokenInput?: number;
  sessionTokenOutput?: number;
  sessionTokenCache?: number;
}

// ---------------------------------------------------------------------------
// 权限请求（server→client request 归一化）
// ---------------------------------------------------------------------------

export interface AgentPermissionRequest {
  id: string;
  turnId?: string;
  kind: PermissionKind;
  title?: string;
  description?: string;
  actions: AgentPermissionAction[];
}

export type PermissionKind = "tool" | "plan" | "question" | "mode" | "other";

export interface AgentPermissionAction {
  id: string;
  label: string;
  behavior: PermissionBehavior;
}

export type PermissionBehavior = "allow" | "deny";

// ---------------------------------------------------------------------------
// 协作模式 / 模型（共享模型与附件类型从 shared/commands 重导出）
// ---------------------------------------------------------------------------

export interface AgentMode {
  modeId: string;
  name?: string;
}

export type {
  AgentAttachmentKindLiteral,
  AgentModel,
  AgentUiCapabilities,
  ListAgentModelsResult,
  ModelCostTier,
};

// ---------------------------------------------------------------------------
// 命令结果类型（镜像 `types/agent_session.rs` 的 List*Result /
// Save*Result，与 `agent-session-commands.ts` 配套）
// ---------------------------------------------------------------------------

export interface ListAgentModesResult {
  modes: AgentMode[];
}

export interface SaveAgentAttachmentResult {
  path: string;
  displayName: string;
  kind: AgentAttachmentKindLiteral;
}

export type TimelineViewScope = "all" | "main" | "subagent";

export interface TimelineSubagentSummary {
  subagentId: string;
  status: SubagentRosterStatus;
  latestSummary?: string | null;
  startedAtMs?: number | null;
  endedAtMs?: number | null;
  lastActivityOrder?: number | null;
}

export interface TimelineHistoryItem {
  item: AgentTimelineItem;
  /** 这一条最新一次快照在会话日志中的起始字节。 */
  logOffset?: number | null;
  /** 写入这条快照时所属的 Turn。新 Turn 以 `turn_started` 计。 */
  turnId?: string | null;
}

export interface ReadAgentTimelineResult {
  items: TimelineHistoryItem[];
  effort: string | null;
  model: string | null;
  /** 打开窗口内最后一条快照的起始字节。没有条目时缺省。 */
  windowEndOffset?: number | null;
  /** 本次返回窗口的起始字节。仅当该偏移之前仍有可渲染时间轴条目时返回。 */
  windowStartOffset?: number | null;
  /** 本次窗口之前是否仍有可渲染的历史时间轴条目。 */
  hasEarlier?: boolean;
  /** 本次窗口之后是否仍有可渲染的较新时间轴条目。 */
  hasLater?: boolean;
  /** 游标对不上当前日志时，调用方应整份替换。 */
  resetRequired?: boolean;
  /** 会话日志逻辑字节大小（明文文件大小、分块 gzip 解压大小或旧单流 gzip 估计大小）。 */
  logSizeBytes?: number | null;
  /** 本次读取是否因归档或运行态超阈值策略省略了部分 reasoning 条目。 */
  reasoningOmitted?: boolean;
  /** 打开窗口内仍待用户审批的请求（已被解决的不会出现）。 */
  pendingPermissions?: AgentPermissionRequest[];
  /** Main 视图沿途汇聚的子智能体轻量摘要。 */
  subagentSummaries?: TimelineSubagentSummary[];
}
