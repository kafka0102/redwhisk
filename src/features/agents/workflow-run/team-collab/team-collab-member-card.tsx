import { ChevronDown, ChevronRight } from "lucide-react";
import { memo, useMemo, type ReactElement } from "react";

import { Button } from "@/components/ui/button";
import type { WorkflowRunNodeRecord } from "../../../../shared/commands/workflow-run-commands";
import { useI18n } from "../../../../shared/i18n/i18n";
import type { SessionFileLinks } from "../../message-stream/session-file-links";
import type { SubagentDisplayItem } from "../../message-stream/subagent-roster";
import { WORKFLOW_REASON_I18N_KEY } from "../workflow-run-node-labels";
import { TeamCollabConclusionCard } from "./team-collab-conclusion-card";
import { buildTeamCollabConversationTurns } from "./team-collab-conversation";
import { TeamCollabConversationList } from "./team-collab-conversation-list";
import { TeamCollabAgentCardShell } from "./team-collab-header";
import { TeamCollabLiveSlotBody } from "./team-collab-live-slot-body";
import { isTeamCollabAttemptFailed } from "./team-collab-slot-helpers";
import { TeamCollabStageDivider } from "./team-collab-stage-divider";
import { formatCollabTime } from "./team-collab-steps-and-composer";
import type {
  TeamCollabLiveActivity,
  TeamCollabMemberSlotItem,
} from "./team-collab-types";
import type { SlotTimelineTraceState } from "./use-team-collab-fold-trace";

export interface TeamCollabMemberCardProps {
  projectId: number;
  slot: TeamCollabMemberSlotItem;
  isActiveMember?: boolean;
  isExpanded?: boolean;
  isJustSettled?: boolean;
  traceState?: SlotTimelineTraceState;
  pendingNodeId?: string | null;
  sessionFileLinks?: SessionFileLinks;
  onToggleFold?: (slot: TeamCollabMemberSlotItem) => void;
  onRetryFoldTrace?: (slot: TeamCollabMemberSlotItem) => void;
  onOpenMemberTab?: (sessionId: number, node: WorkflowRunNodeRecord) => void;
  onApproveGate?: (node: WorkflowRunNodeRecord) => void;
  onRetryNode?: (node: WorkflowRunNodeRecord) => void;
  onSkipFailedGate?: (node: WorkflowRunNodeRecord) => void;
  onRerunNode?: (node: WorkflowRunNodeRecord) => void;
  onRejectToUpstream?: (node: WorkflowRunNodeRecord) => void;
  onOpenFilePath?: (filePath: string, sourceSessionId?: number | null) => void;
  onOpenDiffPath?: (filePath: string, sourceSessionId?: number | null) => void;
  onOpenChangesDrawer?: () => void;
  onLiveActivityChange?: (
    nodeId: string,
    activity: TeamCollabLiveActivity,
  ) => void;
  onSessionSubagentsChange?: (
    sessionId: number,
    subagents: SubagentDisplayItem[],
  ) => void;
}

/**
 * 小队成员消息槽位卡：流式 JSON 态直接平铺无背景时间线对话；非 JSON 运行态显示轻量状态；
 * 完成/门禁态展示阶段分隔线、可折叠过程与独立阶段结论卡。
 */
export const TeamCollabMemberCard = memo(function TeamCollabMemberCard({
  projectId,
  slot,
  isActiveMember = false,
  isExpanded = false,
  isJustSettled = false,
  traceState,
  pendingNodeId = null,
  sessionFileLinks,
  onToggleFold,
  onRetryFoldTrace,
  onOpenMemberTab,
  onApproveGate,
  onRetryNode,
  onSkipFailedGate,
  onRerunNode,
  onRejectToUpstream,
  onOpenFilePath,
  onOpenDiffPath,
  onOpenChangesDrawer,
  onLiveActivityChange,
  onSessionSubagentsChange,
}: TeamCollabMemberCardProps): ReactElement {
  const { locale, t } = useI18n();
  const isStreaming = slot.phase === "streaming";
  const isGate = slot.phase === "gate";
  const validSessionId =
    slot.sessionId != null && slot.sessionId > 0 ? slot.sessionId : null;
  const effectiveFileLinks =
    validSessionId !== null ? sessionFileLinks : undefined;

  const conversation = useMemo(
    () =>
      isStreaming
        ? null
        : buildTeamCollabConversationTurns({
            entries: traceState?.entries ?? [],
            isFirstConversationSlot: slot.isFirstConversationSlot ?? false,
            nodeType: slot.node.nodeType,
            suppressReworkPrompt: slot.suppressReworkPrompt,
            embeddedSteers: slot.embeddedSteers,
            pendingSteers: slot.pendingSteers,
          }),
    [
      isStreaming,
      slot.embeddedSteers,
      slot.isFirstConversationSlot,
      slot.node.nodeType,
      slot.pendingSteers,
      slot.suppressReworkPrompt,
      traceState?.entries,
    ],
  );

  if (
    isStreaming &&
    slot.node.nodeType !== "script" &&
    slot.displayMode !== "tui" &&
    validSessionId !== null
  ) {
    return (
      <TeamCollabLiveSlotBody
        isActiveMember={isActiveMember}
        projectId={projectId}
        sessionFileLinks={effectiveFileLinks}
        slot={slot}
        onLiveActivityChange={onLiveActivityChange}
        onOpenMemberTab={onOpenMemberTab}
        onSessionSubagentsChange={onSessionSubagentsChange}
      />
    );
  }

  const timeText = formatCollabTime(slot.finishedAt ?? slot.startedAt, locale);

  if (isStreaming) {
    const streamingCls = isActiveMember
      ? "tf-live-slot tf-row--streaming tf-row--active-member"
      : "tf-live-slot tf-row--streaming";
    return (
      <section
        className={streamingCls}
        data-node-id={slot.nodeId}
        data-slot-id={slot.id}
        data-slot-phase={slot.phase}
      >
        <TeamCollabStageDivider slot={slot} timeText={timeText} />
        <TeamCollabAgentCardShell
          slot={slot}
          timeText={timeText}
          onOpenMemberTab={onOpenMemberTab}
        >
          <TeamCollabLiveSlotBody
            projectId={projectId}
            slot={slot}
            onOpenMemberTab={onOpenMemberTab}
          />
        </TeamCollabAgentCardShell>
      </section>
    );
  }

  const isPending = pendingNodeId === slot.nodeId;
  const canDecideGate =
    slot.isLatestAttempt &&
    (slot.node.status === "waiting_approval" || slot.node.status === "failed");
  const canViewChanges =
    validSessionId !== null &&
    (slot.node.nodeType === "agent" || slot.node.nodeType === "interactive");

  const rowCls = [
    "tf-row",
    "tf-row--agent",
    "tf-row--stage-settled",
    isGate ? "tf-row--gate" : "",
    isActiveMember ? "tf-row--active-member" : "",
    isJustSettled ? "tf-row--just-settled" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const turns = conversation?.turns ?? [];

  const isAttemptFailed = isTeamCollabAttemptFailed(slot);
  const waitText = slot.waitingReason
    ? t(WORKFLOW_REASON_I18N_KEY[slot.waitingReason] ?? slot.waitingReason)
    : null;
  const reasonLine =
    isGate || isAttemptFailed
      ? [waitText, slot.gateReason].filter(Boolean).join(" · ")
      : "";

  return (
    <article
      className={rowCls}
      data-node-id={slot.nodeId}
      data-slot-id={slot.id}
      data-slot-phase={slot.phase}
    >
      <TeamCollabStageDivider slot={slot} timeText={timeText} />

      <div className="tf-settled-trace">
        <button
          aria-expanded={isExpanded}
          className={
            isAttemptFailed ? "tf-fold-bar tf-fold-bar--failed" : "tf-fold-bar"
          }
          type="button"
          onClick={() => onToggleFold?.(slot)}
        >
          <span className="tf-fold-bar__summary">
            {t(
              isAttemptFailed
                ? "agentsFeature.workflowRun.foldSummaryFailed"
                : "agentsFeature.workflowRun.foldSummary",
            )}
          </span>
          {isExpanded ? (
            <ChevronDown aria-hidden="true" size={12} strokeWidth={2} />
          ) : (
            <ChevronRight aria-hidden="true" size={12} strokeWidth={2} />
          )}
          <span className="tf-fold-line" />
        </button>

        {isExpanded ? (
          <div className="tf-folded-body">
            {traceState?.isLoading ? (
              <span className="subtle">
                {t("agentsFeature.workflowRun.foldLoading")}
              </span>
            ) : traceState?.errorMessage ? (
              <div className="tf-folded-error">
                <span>
                  {t("agentsFeature.workflowRun.foldLoadFailed", {
                    error: traceState.errorMessage,
                  })}
                </span>
                <Button
                  size="sm"
                  type="button"
                  variant="outline"
                  onClick={() => onRetryFoldTrace?.(slot)}
                >
                  {t("agentsFeature.workflowRun.foldRetry")}
                </Button>
              </div>
            ) : turns.length === 0 ? (
              <span className="subtle">
                {t("agentsFeature.workflowRun.foldEmpty")}
              </span>
            ) : (
              <TeamCollabConversationList
                sessionFileLinks={effectiveFileLinks}
                slot={slot}
                turns={turns}
                onOpenMemberTab={onOpenMemberTab}
              />
            )}
          </div>
        ) : null}
      </div>

      <TeamCollabConclusionCard
        canDecideGate={canDecideGate}
        canViewChanges={canViewChanges}
        isPending={isPending}
        reasonLine={reasonLine}
        sessionFileLinks={effectiveFileLinks}
        slot={slot}
        timeText={timeText}
        validSessionId={validSessionId}
        onApproveGate={onApproveGate}
        onRetryNode={onRetryNode}
        onSkipFailedGate={onSkipFailedGate}
        onOpenChangesDrawer={onOpenChangesDrawer}
        onOpenDiffPath={onOpenDiffPath}
        onOpenFilePath={onOpenFilePath}
        onOpenMemberTab={onOpenMemberTab}
        onRejectToUpstream={onRejectToUpstream}
        onRerunNode={onRerunNode}
      />
    </article>
  );
});
