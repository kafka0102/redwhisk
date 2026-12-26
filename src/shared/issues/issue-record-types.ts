import type { AgentType } from "../agents/agent-type";

export type IssueStatus =
  | "planning"
  | "backlog"
  | "running"
  | "review"
  | "blocked"
  | "completed"
  | "cancelled";
export type AgentSessionStatus = "running" | "closed" | "crashed" | "stopped";
export type AgentSessionAttention = "none" | "requested";
export type IssueLabelScope = "project" | "global";
export type IssueAttachmentKind = "image" | "pdf" | "word" | "text" | "generic";

export interface IssueLabelRecord {
  id: number;
  name: string;
  scope: IssueLabelScope;
  projectId: number | null;
  color: string;
  workflowSkill: string | null;
  workflowIds: number[];
  skillIds: number[];
}

export interface IssueAttachmentRecord {
  id: number;
  issueId: number;
  displayName: string;
  // Rust IssueAttachmentRecord.stored_name: String（始终序列化）；前端不直接消费，
  // 但需声明字段以维持 Rust→TS 契约对齐（parity gate）。
  storedName: string;
  relativePath: string;
  absolutePath: string;
  // Rust mime_type 是 Option<String> 无 skip_serializing_if，序列化为 null 或字符串。
  mimeType: string | null;
  fileSize: number;
  kind: IssueAttachmentKind;
  isPreviewable: boolean;
  createdAt: number;
}

export interface IssueRecord {
  id: number;
  /** 项目内自增编号（展示给人看）；与全局 id 区分。 */
  number: number;
  projectId: number;
  title: string;
  description: string;
  attachments: IssueAttachmentRecord[];
  labels: IssueLabelRecord[];
  status: IssueStatus;
  linkedSessionId: number | null;
  linkedSessionStatus: AgentSessionStatus | null;
  linkedSessionAttention: AgentSessionAttention | null;
  linkedSessionLogPath: string | null;
  linkedSessionLatestOutput: string | null;
  /** 关联 Session 的 Agent。无关联 Session 时为 null。 */
  linkedSessionAgentProfileId: number | null;
  /** 关联 Session 的展示形式。 */
  linkedSessionDisplayMode: "json" | "tui" | null;
  /** 关联 Session 的 Provider 会话标识。空值表示不能续接。 */
  linkedSessionProviderSessionId: string | null;
  /** 关联 Session 的 Agent 类型。TUI 且为 deepseek 时不能续接。 */
  linkedSessionAgentType: AgentType | null;
  createdAt: number;
  updatedAt: number;
  /** 进入当前 status 的时刻（epoch 毫秒）；仅在状态迁移时刷新。 */
  statusChangedAt: number;
  parentIssueId: number | null;
  stage: number;
}
