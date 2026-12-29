import { ExternalLink, Terminal } from "lucide-react";
import { useEffect, useMemo, type ReactElement } from "react";

import { Button } from "@/components/ui/button";
import type { WorkflowRunNodeRecord } from "../../../../shared/commands/workflow-run-commands";
import { useI18n } from "../../../../shared/i18n/i18n";
import type { SessionFileLinks } from "../../message-stream/session-file-links";
import {
  buildSortedSubagentItems,
  type SubagentDisplayItem,
} from "../../message-stream/subagent-roster";
import { useAgentMessageStream } from "../../message-stream/use-agent-message-stream";
import { buildTeamCollabConversationTurns } from "./team-collab-conversation";
import { TeamCollabConversationList } from "./team-collab-conversation-list";
import { TeamCollabAgentCardShell } from "./team-collab-header";
import { TeamCollabLiveStatusLine } from "./team-collab-live-status-line";
import { TeamCollabStageDivider } from "./team-collab-stage-divider";
import { formatCollabTime } from "./team-collab-steps-and-composer";
import type {
  TeamCollabLiveActivity,
  TeamCollabMemberSlotItem,
} from "./team-collab-types";

export interface TeamCollabLiveSlotBodyProps {
  projectId: number;
  slot: TeamCollabMemberSlotItem;
  isActiveMember?: boolean;
  sessionFileLinks?: SessionFileLinks;
  onOpenMemberTab?: (sessionId: number, node: WorkflowRunNodeRecord) => void;
  onLiveActivityChange?: (
    nodeId: string,
    activity: TeamCollabLiveActivity,
  ) => void;
  onSessionSubagentsChange?: (
    sessionId: number,
    subagents: SubagentDisplayItem[],
  ) => void;
}

interface LiveJsonStreamSlotProps {
  projectId: number;
  sessionId: number;
  slot: TeamCollabMemberSlotItem;
  isActiveMember: boolean;
  sessionFileLinks?: SessionFileLinks;
  onOpenMemberTab?: (sessionId: number, node: WorkflowRunNodeRecord) => void;
  onLiveActivityChange?: (
    nodeId: string,
    activity: TeamCollabLiveActivity,
  ) => void;
  onSessionSubagentsChange?: (
    sessionId: number,
    subagents: SubagentDisplayItem[],
  ) => void;
}

function LiveJsonStreamSlot({
  projectId,
  sessionId,
  slot,
  isActiveMember,
  sessionFileLinks,
  onOpenMemberTab,
  onLiveActivityChange,
  onSessionSubagentsChange,
}: LiveJsonStreamSlotProps): ReactElement {
  const { locale, t } = useI18n();
  const { state } = useAgentMessageStream({
    projectId,
    sessionId,
    readOnly: false,
  });

  const { turns, liveStatus } = useMemo(
    () =>
      buildTeamCollabConversationTurns({
        entries: state.entries,
        isFirstConversationSlot: slot.isFirstConversationSlot ?? false,
        nodeType: slot.node.nodeType,
        suppressReworkPrompt: slot.suppressReworkPrompt,
        embeddedSteers: slot.embeddedSteers,
        pendingSteers: slot.pendingSteers,
      }),
    [
      slot.embeddedSteers,
      slot.isFirstConversationSlot,
      slot.node.nodeType,
      slot.pendingSteers,
      slot.suppressReworkPrompt,
      state.entries,
    ],
  );

  const isTurnRunning = state.turnStatus === "running";
  const sortedSubagents = useMemo(
    () =>
      buildSortedSubagentItems(
        state.subagents ?? [],
        isTurnRunning,
        (ordinal) => t("agentsFeature.subagentDefaultName", { ordinal }),
      ),
    [isTurnRunning, state.subagents, t],
  );
  useEffect(() => {
    if (state.isInitialized) {
      onSessionSubagentsChange?.(sessionId, sortedSubagents);
    }
  }, [
    onSessionSubagentsChange,
    sessionId,
    state.isInitialized,
    sortedSubagents,
  ]);
  useEffect(() => {
    onLiveActivityChange?.(slot.nodeId, {
      isTurnRunning,
      summary: liveStatus,
      ...(state.effort ? { effort: state.effort } : {}),
    });
  }, [
    isTurnRunning,
    liveStatus,
    onLiveActivityChange,
    slot.nodeId,
    state.effort,
  ]);

  useEffect(() => {
    return () => {
      onLiveActivityChange?.(slot.nodeId, {
        isTurnRunning: false,
        summary: null,
      });
    };
  }, [onLiveActivityChange, slot.nodeId]);

  const slotCls = isActiveMember
    ? "tf-live-slot tf-row--streaming tf-row--active-member"
    : "tf-live-slot tf-row--streaming";
  const timeText = formatCollabTime(slot.startedAt, locale);
  const needsTrailingLiveCard = turns[turns.length - 1]?.role !== "agent";

  return (
    <section
      className={slotCls}
      data-node-id={slot.nodeId}
      data-slot-id={slot.id}
      data-slot-phase={slot.phase}
    >
      <TeamCollabStageDivider slot={slot} timeText={timeText} />
      {turns.length > 0 ? (
        <TeamCollabConversationList
          isTurnRunning={isTurnRunning}
          liveStatus={
            !needsTrailingLiveCard && isTurnRunning ? liveStatus : null
          }
          sessionFileLinks={sessionFileLinks}
          slot={slot}
          turns={turns}
          onOpenMemberTab={onOpenMemberTab}
        />
      ) : null}
      {needsTrailingLiveCard ? (
        <TeamCollabAgentCardShell
          slot={slot}
          timeText={timeText}
          onOpenMemberTab={onOpenMemberTab}
        >
          <TeamCollabLiveStatusLine
            text={
              liveStatus ?? t("agentsFeature.workflowRun.liveStreamReceiving")
            }
          />
        </TeamCollabAgentCardShell>
      ) : null}
    </section>
  );
}

/**
 * 运行中节点槽位主体：脚本提示、TUI/缺失会话降级，或单路 JSON 顺序对话流。
 */
export function TeamCollabLiveSlotBody({
  projectId,
  slot,
  isActiveMember = false,
  sessionFileLinks,
  onOpenMemberTab,
  onLiveActivityChange,
  onSessionSubagentsChange,
}: TeamCollabLiveSlotBodyProps): ReactElement {
  const { t } = useI18n();

  if (slot.node.nodeType === "script") {
    return (
      <div className="tf-live-trace">
        <div className="tf-live-trace__head">
          <span>
            <Terminal aria-hidden="true" size={12} strokeWidth={2} />
            <span>{t("agentsFeature.workflowRun.scriptRunningStatus")}</span>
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
      isActiveMember={isActiveMember}
      projectId={projectId}
      sessionFileLinks={sessionFileLinks}
      sessionId={slot.sessionId}
      slot={slot}
      onLiveActivityChange={onLiveActivityChange}
      onOpenMemberTab={onOpenMemberTab}
      onSessionSubagentsChange={onSessionSubagentsChange}
    />
  );
}
