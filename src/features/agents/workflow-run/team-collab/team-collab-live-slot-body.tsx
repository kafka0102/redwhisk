import { ExternalLink, Terminal } from "lucide-react";
import { useEffect, useMemo, type ReactElement } from "react";

import { Button } from "@/components/ui/button";
import type { WorkflowRunNodeRecord } from "../../../../shared/commands/workflow-run-commands";
import { useI18n } from "../../../../shared/i18n/i18n";
import { AgentMarkdown } from "../../message-stream/agent-markdown";
import type { SessionFileLinks } from "../../message-stream/session-file-links";
import { useAgentMessageStream } from "../../message-stream/use-agent-message-stream";
import { TeamCollabStepsList } from "./team-collab-steps-list";
import { mapTimelineEntriesToCollabSteps } from "./team-collab-steps-and-composer";
import type { TeamCollabMemberSlotItem } from "./team-collab-types";

export interface TeamCollabLiveSlotBodyProps {
  projectId: number;
  slot: TeamCollabMemberSlotItem;
  elapsed: string | null;
  sessionFileLinks?: SessionFileLinks;
  onOpenMemberTab?: (sessionId: number, node: WorkflowRunNodeRecord) => void;
  onRunningTurnChange?: (nodeId: string, isRunning: boolean) => void;
}

interface LiveJsonStreamSlotProps {
  projectId: number;
  sessionId: number;
  slot: TeamCollabMemberSlotItem;
  elapsed: string | null;
  sessionFileLinks?: SessionFileLinks;
  onRunningTurnChange?: (nodeId: string, isRunning: boolean) => void;
}

function LiveJsonStreamSlot({
  projectId,
  sessionId,
  slot,
  elapsed,
  sessionFileLinks,
  onRunningTurnChange,
}: LiveJsonStreamSlotProps): ReactElement {
  const { locale, t } = useI18n();
  const { state } = useAgentMessageStream({
    projectId,
    sessionId,
    readOnly: false,
  });

  const isTurnRunning = state.turnStatus === "running";
  useEffect(() => {
    onRunningTurnChange?.(slot.nodeId, isTurnRunning);
    return () => {
      onRunningTurnChange?.(slot.nodeId, false);
    };
  }, [isTurnRunning, onRunningTurnChange, slot.nodeId]);

  const { steps, liveStatus, streamDraft } = useMemo(
    () =>
      mapTimelineEntriesToCollabSteps({
        entries: state.entries,
        nodeType: slot.node.nodeType,
        embeddedSteers: slot.embeddedSteers,
      }),
    [slot.embeddedSteers, slot.node.nodeType, state.entries],
  );

  return (
    <div className="tf-live-trace">
      <div className="tf-live-trace__head">
        <span>
          <Terminal aria-hidden="true" size={12} strokeWidth={2} />
          {t("agentsFeature.workflowRun.liveTraceHead", {
            elapsed: elapsed ?? "0s",
          })}
        </span>
        <span className="subtle truncate">
          {liveStatus ?? t("agentsFeature.workflowRun.liveStreamReceiving")}
        </span>
      </div>
      <div className="tf-fold-line" />
      <TeamCollabStepsList locale={locale} steps={steps} />
      {streamDraft ? (
        <div className="tf-stream-draft">
          <AgentMarkdown
            isStreaming={isTurnRunning}
            sessionFileLinks={sessionFileLinks}
          >
            {streamDraft}
          </AgentMarkdown>
          <span aria-hidden="true" className="tf-cursor" />
        </div>
      ) : null}
    </div>
  );
}

/**
 * 运行中节点槽位主体：脚本提示、TUI/缺失会话降级，或单路 JSON 实时流式步骤与草稿。
 */
export function TeamCollabLiveSlotBody({
  projectId,
  slot,
  elapsed,
  sessionFileLinks,
  onOpenMemberTab,
  onRunningTurnChange,
}: TeamCollabLiveSlotBodyProps): ReactElement {
  const { t } = useI18n();

  if (slot.node.nodeType === "script") {
    return (
      <div className="tf-live-trace">
        <div className="tf-live-trace__head">
          <span>
            <Terminal aria-hidden="true" size={12} strokeWidth={2} />
            {t("agentsFeature.workflowRun.scriptRunningStatus", {
              elapsed: elapsed ?? "0s",
            })}
          </span>
        </div>
      </div>
    );
  }

  if (
    slot.displayMode === "tui" ||
    slot.sessionId == null ||
    slot.sessionId <= 0
  ) {
    const validSessionId =
      slot.sessionId != null && slot.sessionId > 0 ? slot.sessionId : null;
    const hintKey =
      slot.displayMode === "tui"
        ? "agentsFeature.workflowRun.liveStreamTuiHint"
        : "agentsFeature.workflowRun.liveStreamNoSessionHint";
    return (
      <div className="tf-live-trace">
        <div className="tf-live-fallback">
          <span>{t(hintKey)}</span>
          {validSessionId !== null ? (
            <Button
              size="sm"
              type="button"
              variant="outline"
              onClick={() => onOpenMemberTab?.(validSessionId, slot.node)}
            >
              <ExternalLink aria-hidden="true" size={12} />
              {t("agentsFeature.workflowRun.openMemberTab")}
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <LiveJsonStreamSlot
      elapsed={elapsed}
      projectId={projectId}
      sessionFileLinks={sessionFileLinks}
      sessionId={slot.sessionId}
      slot={slot}
      onRunningTurnChange={onRunningTurnChange}
    />
  );
}
