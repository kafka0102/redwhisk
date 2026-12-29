import { useMemo, type ReactElement } from "react";

import { useI18n } from "../../../../shared/i18n/i18n";
import { AgentMarkdown } from "../../message-stream/agent-markdown";
import { useAgentMessageStream } from "../../message-stream/use-agent-message-stream";
import { buildTeamCollabConversationTurns } from "./team-collab-conversation";
import { TeamCollabLiveStatusLine } from "./team-collab-live-status-line";

export interface TeamCollabDirectiveLiveBodyProps {
  projectId: number;
  sessionId: number;
}

/**
 * 活跃 Directive 派发卡的实时流式槽位：订阅目标成员会话流并展示最新活动摘要与回复。
 */
export function TeamCollabDirectiveLiveBody({
  projectId,
  sessionId,
}: TeamCollabDirectiveLiveBodyProps): ReactElement {
  const { t } = useI18n();
  const { state } = useAgentMessageStream({
    projectId,
    sessionId,
    readOnly: false,
  });

  const { turns, liveStatus } = useMemo(
    () =>
      buildTeamCollabConversationTurns({
        entries: state.entries,
        isFirstConversationSlot: false,
        nodeType: "agent",
      }),
    [state.entries],
  );

  const latestAgentTurn = useMemo(() => {
    const agentTurns = turns.filter(
      (turn): turn is Extract<typeof turn, { role: "agent" }> =>
        turn.role === "agent",
    );
    return agentTurns[agentTurns.length - 1] ?? null;
  }, [turns]);

  const isTurnRunning = state.turnStatus === "running";

  if (!liveStatus && !latestAgentTurn) {
    return (
      <TeamCollabLiveStatusLine
        text={t("agentsFeature.workflowRun.liveStreamReceiving")}
      />
    );
  }

  return (
    <>
      {liveStatus ? <TeamCollabLiveStatusLine text={liveStatus} /> : null}
      {latestAgentTurn ? (
        latestAgentTurn.isError ? (
          <p className="wf-node-card__alert" role="alert">
            {latestAgentTurn.text}
          </p>
        ) : (
          <div className="tf-directive-card__body">
            <AgentMarkdown isStreaming={isTurnRunning}>
              {latestAgentTurn.text}
            </AgentMarkdown>
          </div>
        )
      ) : null}
    </>
  );
}
