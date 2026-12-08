import { ArrowLeft } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { useI18n } from "../../../shared/i18n/i18n";
import type { AgentType } from "../agent-session-commands";
import { AgentMessageStreamView } from "../message-stream/agent-message-stream";
import type { MessageStreamState } from "../message-stream/message-stream-types";
import { projectMessageStream } from "../message-stream/output-source";
import type { SessionFileLinks } from "../message-stream/session-file-links";
import {
  SUBAGENT_STATUS_I18N_KEY,
  formatSubagentElapsed,
  getSubagentStatusDotClass,
  type SubagentDisplayItem,
} from "../message-stream/subagent-roster";

interface SessionSubagentTabViewProps {
  subagentId: string;
  subagent: SubagentDisplayItem | null;
  streamState: MessageStreamState;
  agentType: AgentType;
  agentLabel?: string | null;
  isActive: boolean;
  onEntryExpandedChange?: (entryId: string, expanded: boolean) => void;
  sessionFileLinks: SessionFileLinks | undefined;
  onBackToMain: () => void;
}

/**
 * 中区独立 Subagent Tab 视图：顶部展示状态条与「返回主会话」按钮，
 * 主体只读复用 `AgentMessageStreamView` 展示该 Subagent 的过滤消息流。
 */
export function SessionSubagentTabView({
  subagentId,
  subagent,
  streamState,
  agentType,
  agentLabel = null,
  isActive,
  onEntryExpandedChange,
  sessionFileLinks,
  onBackToMain,
}: SessionSubagentTabViewProps) {
  const { t } = useI18n();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const isRunning = subagent?.isRunning ?? false;
  const hasRunningTimer =
    subagent?.status === "running" && subagent.startedAtMs != null;

  useEffect(() => {
    if (!hasRunningTimer) {
      return;
    }
    const timerId = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timerId);
  }, [hasRunningTimer]);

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
          <button
            className="session-subagent-tab__back"
            type="button"
            onClick={onBackToMain}
          >
            <ArrowLeft aria-hidden="true" size={13} strokeWidth={1.8} />
            <span>{t("agentsFeature.subagentBackToMain")}</span>
          </button>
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
        <button
          className="session-subagent-tab__back"
          type="button"
          onClick={onBackToMain}
        >
          <ArrowLeft aria-hidden="true" size={13} strokeWidth={1.8} />
          <span>{t("agentsFeature.subagentBackToMain")}</span>
        </button>
      </div>
      <div className="session-subagent-tab__stream">
        <AgentMessageStreamView
          agentType={agentType}
          autoScrollOnActivate={isRunning}
          isActive={isActive}
          isTurnRunning={isRunning}
          onEntryExpandedChange={onEntryExpandedChange}
          sessionFileLinks={sessionFileLinks}
          sessionId={undefined}
          sourceEntries={streamState.entries}
          state={projectedState}
        />
      </div>
    </div>
  );
}
