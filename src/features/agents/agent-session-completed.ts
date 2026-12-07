import type { AgentSessionStatus, IssueStatus } from "./agent-session-commands";
import { isTuiArchiveLogPath } from "./session-pane/agent-tui-archive-path";

export interface CompletedStandaloneSessionCandidate {
  issueId?: number | null;
  status: AgentSessionStatus | string;
  logPath: string | null | undefined;
}

export interface CompletedSessionCandidate extends CompletedStandaloneSessionCandidate {
  issueStatus?: IssueStatus | string | null;
}

/**
 * 仅当无关联 Issue、状态为 closed 且 logPath 位于归档目录时，才判定为已完成独立 Session。
 * stopped、crashed 与 runtime/ 下的 closed（如 TUI 正常 /exit）均严格返回 false。
 */
export function isCompletedStandaloneSession(
  session: CompletedStandaloneSessionCandidate | null | undefined,
): boolean {
  return (
    session != null &&
    session.issueId === null &&
    session.status === "closed" &&
    isTuiArchiveLogPath(session.logPath)
  );
}

/**
 * 统一会话已完成判据：包含已完成 Issue 会话与已归档关闭的独立 Session。
 */
export function isSessionCompleted(
  session: CompletedSessionCandidate | null | undefined,
): boolean {
  return (
    session != null &&
    (session.issueStatus === "completed" ||
      isCompletedStandaloneSession(session))
  );
}
