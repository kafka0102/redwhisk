import { resolveRememberedInitialProfileId } from "../../../shared/agents/agent-launch-preference";

export interface IssueSessionHistoryCandidate {
  sessionId: number;
  issueId: number | null;
  agentProfileId?: number;
  workspaceMode?: string;
  closedAt?: number | null;
  lastActiveAt?: number;
  startedAt: number;
}

function sessionSortTime(session: IssueSessionHistoryCandidate): number {
  return session.closedAt ?? session.lastActiveAt ?? session.startedAt;
}

function compareSessionsByMostRecent(
  left: IssueSessionHistoryCandidate,
  right: IssueSessionHistoryCandidate,
): number {
  return (
    sessionSortTime(right) - sessionSortTime(left) ||
    right.sessionId - left.sessionId
  );
}

/** 按「全局记住 Agent → 最近 Issue 会话 Agent → 列表默认项」解析 Issue 启动默认 Profile。 */
export function resolveIssueRunInitialProfile<
  TProfile extends { id: number },
  TSession extends IssueSessionHistoryCandidate,
>({
  profiles,
  sessions,
  rememberedProfileId,
  fallbackDefaultProfileId,
}: {
  profiles: readonly TProfile[];
  sessions: readonly TSession[];
  rememberedProfileId?: number | null;
  fallbackDefaultProfileId: number | null;
}): TProfile | null {
  const latestIssueSession = sessions
    .filter(
      (session) =>
        session.issueId !== null && typeof session.agentProfileId === "number",
    )
    .sort(compareSessionsByMostRecent)[0];
  const historicalProfile = latestIssueSession
    ? profiles.find(
        (profile) => profile.id === latestIssueSession.agentProfileId,
      )
    : null;
  const fallbackProfileId = historicalProfile?.id ?? fallbackDefaultProfileId;
  const initialProfileId = resolveRememberedInitialProfileId(
    profiles,
    rememberedProfileId,
    fallbackProfileId,
  );
  return profiles.find((profile) => profile.id === initialProfileId) ?? null;
}

/** 从最近一条 Issue 会话提取工作目录模式偏好。 */
export function resolveMostRecentIssueWorkspaceMode<
  TSession extends IssueSessionHistoryCandidate,
>(sessions: readonly TSession[]): TSession["workspaceMode"] | null {
  const latestIssueSession = sessions
    .filter((session) => session.issueId !== null)
    .sort(compareSessionsByMostRecent)[0];

  return latestIssueSession?.workspaceMode ?? null;
}
