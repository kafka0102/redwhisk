import { useCallback, useMemo, type ReactElement } from "react";

import { isTerminalIssueStatus } from "../../../shared/issues/issue-stages";
import { useHomePath } from "../../../shared/paths/use-home-path";
import type { AgentSessionListItem } from "../agent-session-commands";
import { formatAgentTypeLabel } from "../agent-visuals";
import { createInitialState } from "../message-stream/message-stream-reducer";
import type { SessionFileLinks } from "../message-stream/session-file-links";
import type { SubagentDisplayItem } from "../message-stream/subagent-roster";
import { useAgentMessageStream } from "../message-stream/use-agent-message-stream";
import { useExpandTimelineEntry } from "../message-stream/use-expand-timeline-entry";
import { isTuiArchiveLogPath } from "../session-pane/agent-tui-archive-path";
import { SessionSubagentTabView } from "../session-workspace/session-subagent-tab-view";

const EMPTY_STREAM_STATE = createInitialState();

export interface TeamSubagentTabHostProps {
  sourceSessionId: number;
  subagentId: string;
  sourceSession: AgentSessionListItem | null;
  subagent: SubagentDisplayItem | null;
  agentLabel?: string | null;
  isActive: boolean;
  onBackToMain: () => void;
  onOpenFilePath?: (sessionId: number, filePath: string) => void;
}

interface ConnectedTeamSubagentTabHostProps extends TeamSubagentTabHostProps {
  sourceSession: AgentSessionListItem;
}

function ConnectedTeamSubagentTabHost({
  sourceSessionId,
  subagentId,
  sourceSession,
  subagent,
  agentLabel = null,
  isActive,
  onBackToMain,
  onOpenFilePath,
}: ConnectedTeamSubagentTabHostProps): ReactElement {
  const homePath = useHomePath();
  const isClosedOrTerminal =
    sourceSession.status === "closed" ||
    isTerminalIssueStatus(sourceSession.issueStatus) ||
    isTuiArchiveLogPath(sourceSession.logPath);
  const stream = useAgentMessageStream({
    projectId: sourceSession.projectId,
    sessionId: sourceSessionId,
    readOnly: isClosedOrTerminal,
    isActive,
    viewScope: "subagent",
    subagentId,
  });
  const onEntryExpandedChange = useExpandTimelineEntry(
    sourceSession.projectId,
    sourceSessionId,
    stream.state,
    stream.dispatch,
  );
  const openFilePath = useCallback(
    (filePath: string) => {
      onOpenFilePath?.(sourceSessionId, filePath);
    },
    [onOpenFilePath, sourceSessionId],
  );
  const sessionFileLinks = useMemo<SessionFileLinks | undefined>(
    () =>
      onOpenFilePath === undefined
        ? undefined
        : {
            projectId: sourceSession.projectId,
            sessionId: sourceSessionId,
            workspacePath: sourceSession.workspacePath,
            homePath,
            issueNumber: sourceSession.issueNumber,
            verifyFileLinks: isClosedOrTerminal,
            openFilePath,
          },
    [
      homePath,
      isClosedOrTerminal,
      onOpenFilePath,
      openFilePath,
      sourceSession.issueNumber,
      sourceSession.projectId,
      sourceSession.workspacePath,
      sourceSessionId,
    ],
  );
  const resolvedAgentLabel =
    agentLabel?.trim() ||
    sourceSession.agentProfileName?.trim() ||
    formatAgentTypeLabel(sourceSession.agentType);

  return (
    <SessionSubagentTabView
      agentLabel={resolvedAgentLabel}
      agentType={sourceSession.agentType}
      isActive={isActive}
      onBackToMain={onBackToMain}
      onEntryExpandedChange={onEntryExpandedChange}
      onJumpToLatest={stream.jumpToLatest}
      onLoadEarlier={stream.loadEarlier}
      onLoadLater={stream.loadLater}
      sessionFileLinks={sessionFileLinks}
      streamState={stream.state}
      subagent={subagent}
      subagentId={subagentId}
    />
  );
}

/**
 * 小队模式跨会话独立 Subagent Tab 宿主：按源成员 Session 订阅消息流并复用
 * `SessionSubagentTabView` 展示过滤视图；源会话缺失时安全回退空态与返回按钮。
 */
export function TeamSubagentTabHost(
  props: TeamSubagentTabHostProps,
): ReactElement {
  if (!props.sourceSession) {
    return (
      <SessionSubagentTabView
        agentLabel={props.agentLabel ?? null}
        agentType="claude"
        isActive={props.isActive}
        onBackToMain={props.onBackToMain}
        sessionFileLinks={undefined}
        streamState={EMPTY_STREAM_STATE}
        subagent={null}
        subagentId={props.subagentId}
      />
    );
  }
  return (
    <ConnectedTeamSubagentTabHost
      {...props}
      sourceSession={props.sourceSession}
    />
  );
}
