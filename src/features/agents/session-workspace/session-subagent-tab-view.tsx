import { useCallback, useMemo, useState } from "react";

import { useI18n } from "../../../shared/i18n/i18n";
import { BackButton } from "../../../shared/layout/back-button";
import { useWindowFocus } from "../../../shared/window/use-window-focus";
import { useConditionalPolling } from "../../../shared/workspace/use-conditional-polling";
import type { AgentType } from "../agent-session-commands";
import { AgentMessageStreamView } from "../message-stream/agent-message-stream";
import { createInitialState } from "../message-stream/message-stream-reducer";
import type { MessageStreamState } from "../message-stream/message-stream-types";
import { projectMessageStream } from "../message-stream/output-source";
import type { SessionFileLinks } from "../message-stream/session-file-links";
import {
  SUBAGENT_STATUS_I18N_KEY,
  formatSubagentElapsed,
  getSubagentStatusDotClass,
  type SubagentDisplayItem,
} from "../message-stream/subagent-roster";
import { useAgentMessageStream } from "../message-stream/use-agent-message-stream";
import { useExpandTimelineEntry } from "../message-stream/use-expand-timeline-entry";

const EMPTY_STREAM_STATE = createInitialState();

interface SessionSubagentTabViewProps {
  subagentId: string;
  subagent: SubagentDisplayItem | null;
  streamState?: MessageStreamState;
  projectId?: number;
  sessionId?: number;
  readOnly?: boolean;
  agentType: AgentType;
  agentLabel?: string | null;
  isActive: boolean;
  onEntryExpandedChange?: (entryId: string, expanded: boolean) => void;
  onLoadEarlier?: () => void;
  onLoadLater?: () => void;
  onJumpToLatest?: () => void;
  sessionFileLinks: SessionFileLinks | undefined;
  onBackToMain: () => void;
}

interface SessionSubagentTabViewInnerProps extends SessionSubagentTabViewProps {
  streamState: MessageStreamState;
}

function SessionSubagentTabViewInner({
  subagentId,
  subagent,
  streamState,
  agentType,
  agentLabel = null,
  isActive,
  onEntryExpandedChange,
  onLoadEarlier,
  onLoadLater,
  onJumpToLatest,
  sessionFileLinks,
  onBackToMain,
}: SessionSubagentTabViewInnerProps) {
  const { t } = useI18n();
  const isWindowFocused = useWindowFocus();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const isRunning = subagent?.isRunning ?? false;
  const hasRunningTimer =
    subagent?.status === "running" && subagent.startedAtMs != null;
  const refreshNow = useCallback(() => {
    setNowMs(Date.now());
  }, []);

  useConditionalPolling({
    refresh: refreshNow,
    intervalMs: 1_000,
    isActive: hasRunningTimer && isActive && isWindowFocused,
  });

  const outputView = useMemo(
    () => projectMessageStream(streamState, subagentId, isRunning),
    [isRunning, streamState, subagentId],
  );

  const projectedState = useMemo<MessageStreamState>(
    () => ({
      ...streamState,
      entries: outputView.entries,
      turnStatus: isRunning ? "running" : "idle",
      turnInterrupted: false,
      interruptedStopReason: null,
      subagentInterrupted: false,
    }),
    [isRunning, outputView.entries, streamState],
  );

  if (subagent === null) {
    return (
      <div className="session-subagent-tab">
        <div className="session-subagent-tab__not-found">
          <p className="session-subagent-tab__not-found-text">
            {t("agentsFeature.subagentNotFound")}
          </p>
          <BackButton
            className="session-subagent-tab__back"
            onClick={onBackToMain}
          />
        </div>
      </div>
    );
  }

  const elapsed = formatSubagentElapsed(
    subagent.startedAtMs,
    subagent.endedAtMs,
    nowMs,
  );

  return (
    <div className="session-subagent-tab">
      <div className="session-subagent-tab__banner">
        <div className="session-subagent-tab__info">
          <span
            aria-hidden="true"
            className={getSubagentStatusDotClass(subagent.status)}
          />
          <span className="session-subagent-tab__name">{subagent.title}</span>
          {agentLabel ? (
            <span className="session-subagent-tab__agent">{agentLabel}</span>
          ) : null}
          <span className="session-subagent-tab__status">
            {t(SUBAGENT_STATUS_I18N_KEY[subagent.status])}
          </span>
          {elapsed ? (
            <span className="session-subagent-tab__elapsed">{elapsed}</span>
          ) : null}
        </div>
        <BackButton
          className="session-subagent-tab__back"
          onClick={onBackToMain}
        />
      </div>
      <div className="session-subagent-tab__stream">
        <AgentMessageStreamView
          agentType={agentType}
          autoScrollOnActivate={isRunning}
          isActive={isActive}
          isTurnRunning={isRunning}
          onEntryExpandedChange={onEntryExpandedChange}
          onJumpToLatest={onJumpToLatest}
          onLoadEarlier={onLoadEarlier}
          onLoadLater={onLoadLater}
          sessionFileLinks={sessionFileLinks}
          sessionId={undefined}
          sourceEntries={streamState.entries}
          state={projectedState}
        />
      </div>
    </div>
  );
}

interface ConnectedSessionSubagentTabViewProps extends Omit<
  SessionSubagentTabViewProps,
  "streamState"
> {
  projectId: number;
  sessionId: number;
}

function ConnectedSessionSubagentTabView({
  projectId,
  sessionId,
  readOnly,
  subagentId,
  isActive,
  ...rest
}: ConnectedSessionSubagentTabViewProps) {
  const stream = useAgentMessageStream({
    projectId,
    sessionId,
    readOnly,
    isActive,
    viewScope: "subagent",
    subagentId,
  });
  const onEntryExpandedChange = useExpandTimelineEntry(
    projectId,
    sessionId,
    stream.state,
    stream.dispatch,
  );
  return (
    <SessionSubagentTabViewInner
      {...rest}
      isActive={isActive}
      onEntryExpandedChange={onEntryExpandedChange}
      onJumpToLatest={stream.jumpToLatest}
      onLoadEarlier={stream.loadEarlier}
      onLoadLater={stream.loadLater}
      streamState={stream.state}
      subagentId={subagentId}
    />
  );
}

/**
 * 中区独立 Subagent Tab 视图：顶部展示状态条与「返回主会话」按钮。
 * 外部显式传入 `streamState` 时沿用外部流；否则在提供 `projectId` + `sessionId`
 * 时按 `viewScope: "subagent"` 按需挂载独立双向滑动窗口流。
 */
export function SessionSubagentTabView(props: SessionSubagentTabViewProps) {
  if (props.streamState !== undefined) {
    return (
      <SessionSubagentTabViewInner {...props} streamState={props.streamState} />
    );
  }
  if (props.projectId != null && props.sessionId != null) {
    return (
      <ConnectedSessionSubagentTabView
        {...props}
        projectId={props.projectId}
        sessionId={props.sessionId}
      />
    );
  }
  return (
    <SessionSubagentTabViewInner {...props} streamState={EMPTY_STREAM_STATE} />
  );
}
