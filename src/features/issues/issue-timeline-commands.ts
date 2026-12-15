import { invokeCommand } from "../../shared/commands/command-client";

/** Issue 时间轴变更事件名（与 Rust `ISSUE_TIMELINE_CHANGED_EVENT` 同步）。 */
export const ISSUE_TIMELINE_CHANGED_EVENT = "issue-timeline-changed";

/** `issue-timeline-changed` 事件载荷（与 Rust `IssueTimelineChangedEvent` 同步）。 */
export interface IssueTimelineChangedEvent {
  issueId?: number | null;
  sessionId?: number | null;
}

export type IssueTimelineActionType =
  | "issue_created"
  | "agent_session_started"
  | "issue_review_marked"
  | "issue_status_changed"
  | "issue_completed"
  | "issue_comment_added"
  | "remote_comment"
  | "remote_event"
  | "remote_origin";

export type IssueTimelineSource = "local" | "remote";

export interface IssueTimelineActor {
  name: string;
  avatarPath: string | null;
  /** 远程操作者的安全头像 URL（仅远程条目存在；本地条目省略）。 */
  avatarUrl?: string | null;
  /** 操作者类型：`user`、`agent` 或 `remote`。前端按此切换头像来源。 */
  actorKind: string;
  /** Agent 操作者的类型（如 `codex` / `claude`）；用户操作者为 `undefined`。 */
  agentType?: string;
}

export type IssueTimelineCommentKind =
  | "user"
  | "agent"
  | "progress"
  | "delivery";

export interface IssueTimelineEntry {
  actionType: IssueTimelineActionType;
  actor: IssueTimelineActor;
  createdAt: number;
  /** 评论正文。本地评论与远程评论都放这里，其余动作为 `undefined`。 */
  commentBody?: string;
  source: IssueTimelineSource;
  commentKind?: IssueTimelineCommentKind | (string & {}) | null;
  sourceLabel?: string | null;
  runId?: number | null;
}

export interface IssueTimelineResponse {
  entries: IssueTimelineEntry[];
}

export interface GetIssueTimelineInput {
  projectId: number;
  issueId: number;
}

export interface AddIssueCommentInput {
  projectId: number;
  issueId: number;
  body: string;
}

export function addIssueComment(input: AddIssueCommentInput): Promise<void> {
  return invokeCommand<void>("add_issue_comment", { input });
}
