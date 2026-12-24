import { openUrl } from "@tauri-apps/plugin-opener";
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileCode2,
  GitCompareArrows,
  GitPullRequest,
} from "lucide-react";
import { memo, useMemo, type ReactElement } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { WorkflowRunNodeRecord } from "../../../../shared/commands/workflow-run-commands";
import { useI18n } from "../../../../shared/i18n/i18n";
import { AgentMarkdown } from "../../message-stream/agent-markdown";
import type { SessionFileLinks } from "../../message-stream/session-file-links";
import type { SubagentDisplayItem } from "../../message-stream/subagent-roster";
import {
  WORKFLOW_NODE_STATUS_I18N_KEY,
  WORKFLOW_REASON_I18N_KEY,
} from "../workflow-run-node-labels";
import { TeamCollabBlockingList } from "./team-collab-blocking-list";
import { buildTeamCollabConversationTurns } from "./team-collab-conversation";
import { TeamCollabConversationList } from "./team-collab-conversation-list";
import { TeamCollabAgentCardShell } from "./team-collab-header";
import { TeamCollabLiveSlotBody } from "./team-collab-live-slot-body";
import { formatCollabTime } from "./team-collab-steps-and-composer";
import type {
  TeamCollabArtifact,
  TeamCollabFinding,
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

const FINDING_SEVERITY_I18N_KEY: Record<TeamCollabFinding["severity"], string> =
  {
    info: "agentsFeature.workflowRun.findingSeverityInfo",
    warn: "agentsFeature.workflowRun.findingSeverityWarn",
    error: "agentsFeature.workflowRun.findingSeverityError",
  };

function renderArtifactIcon(kind: TeamCollabArtifact["kind"]): ReactElement {
  switch (kind) {
    case "pr":
      return <GitPullRequest aria-hidden="true" size={12} strokeWidth={2} />;
    case "diff":
      return <GitCompareArrows aria-hidden="true" size={12} strokeWidth={2} />;
    case "file":
      return <FileCode2 aria-hidden="true" size={12} strokeWidth={2} />;
  }
}

/**
 * 小队成员消息槽位卡：流式 JSON 态直接平铺顺序对话流；非 JSON 运行态显示轻量状态；
 * 完成/门禁态自动折叠为结论与产物卡，展开后原地回看该阶段问答。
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
            embeddedSteers: slot.embeddedSteers,
            pendingSteers: slot.pendingSteers,
          }),
    [
      isStreaming,
      slot.embeddedSteers,
      slot.isFirstConversationSlot,
      slot.node.nodeType,
      slot.pendingSteers,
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
    isStreaming ? "tf-row--streaming" : "",
    isGate ? "tf-row--gate" : "",
    isActiveMember ? "tf-row--active-member" : "",
    isJustSettled ? "tf-row--just-settled" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const timeText = formatCollabTime(slot.finishedAt ?? slot.startedAt, locale);
  const turns = conversation?.turns ?? [];

  const waitText = slot.waitingReason
    ? t(WORKFLOW_REASON_I18N_KEY[slot.waitingReason] ?? slot.waitingReason)
    : null;
  const reasonLine = isGate
    ? [waitText, slot.gateReason].filter(Boolean).join(" · ")
    : "";

  const {
    artifacts,
    findings,
    actionRequired,
    blocking,
    blockingCategoryCounts,
  } = slot.parsedGateResult;

  const handleArtifactClick = (artifact: TeamCollabArtifact): void => {
    if (artifact.kind === "pr") {
      void openUrl(artifact.target);
      return;
    }
    if (artifact.kind === "diff") {
      onOpenDiffPath?.(artifact.target, slot.sessionId);
      return;
    }
    onOpenFilePath?.(artifact.target, slot.sessionId);
  };

  const gateBadge = isGate ? (
    <Badge variant={slot.node.status === "failed" ? "destructive" : "default"}>
      {t(WORKFLOW_NODE_STATUS_I18N_KEY[slot.node.status])}
    </Badge>
  ) : null;

  return (
    <TeamCollabAgentCardShell
      badge={gateBadge}
      className={rowCls}
      slot={slot}
      slotData
      timeText={timeText}
      onOpenMemberTab={onOpenMemberTab}
    >
      {isStreaming ? (
        <TeamCollabLiveSlotBody
          projectId={projectId}
          sessionFileLinks={effectiveFileLinks}
          slot={slot}
          onOpenMemberTab={onOpenMemberTab}
        />
      ) : (
        <>
          <div className="tf-settled-trace">
            <button
              aria-expanded={isExpanded}
              className="tf-fold-bar"
              type="button"
              onClick={() => onToggleFold?.(slot)}
            >
              <span className="tf-fold-bar__summary">
                {t("agentsFeature.workflowRun.foldSummary")}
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

          {reasonLine ? (
            <p
              className={
                slot.node.status === "failed"
                  ? "wf-node-card__alert"
                  : "wf-node-card__waiting"
              }
              role="status"
            >
              {reasonLine}
            </p>
          ) : null}

          {slot.summary ? (
            <div className="tf-conclusion">
              <AgentMarkdown sessionFileLinks={effectiveFileLinks}>
                {slot.summary}
              </AgentMarkdown>
            </div>
          ) : null}

          {actionRequired ? (
            <div className="tf-action-required">
              <AgentMarkdown sessionFileLinks={effectiveFileLinks}>
                {actionRequired}
              </AgentMarkdown>
            </div>
          ) : null}

          <TeamCollabBlockingList
            categoryCounts={blockingCategoryCounts}
            items={blocking}
          />

          {findings.length > 0 ? (
            <ul className="tf-findings">
              {findings.map((finding, idx) => (
                <li key={`${idx}:${finding.title}`} className="tf-finding">
                  <Badge
                    variant={
                      finding.severity === "error"
                        ? "destructive"
                        : finding.severity === "warn"
                          ? "default"
                          : "outline"
                    }
                  >
                    {t(FINDING_SEVERITY_I18N_KEY[finding.severity])}
                  </Badge>
                  <span className="tf-finding__title">{finding.title}</span>
                  {finding.evidence ? (
                    <code className="tf-finding__evidence">
                      {finding.evidence}
                    </code>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}

          {artifacts.length > 0 || canViewChanges ? (
            <div className="tf-artifacts">
              {artifacts.map((artifact) => (
                <button
                  key={`${artifact.kind}:${artifact.target}`}
                  className="tf-artifact-chip"
                  type="button"
                  onClick={() => handleArtifactClick(artifact)}
                >
                  {renderArtifactIcon(artifact.kind)}
                  <span>{artifact.label}</span>
                </button>
              ))}
              {canViewChanges ? (
                <Button
                  size="sm"
                  type="button"
                  variant="outline"
                  onClick={() => onOpenChangesDrawer?.()}
                >
                  <GitCompareArrows aria-hidden="true" size={12} />
                  {t("agentsFeature.workflowRun.viewWorkspaceChanges")}
                </Button>
              ) : null}
            </div>
          ) : null}

          {canDecideGate ? (
            <div className="wf-node-card__actions">
              <Button
                disabled={isPending}
                size="sm"
                type="button"
                variant="default"
                onClick={() => onApproveGate?.(slot.node)}
              >
                {t("agentsFeature.workflowRun.approveGate")}
              </Button>
              <Button
                disabled={isPending}
                size="sm"
                type="button"
                variant="outline"
                onClick={() => onRejectToUpstream?.(slot.node)}
              >
                {t("agentsFeature.workflowRun.rejectUpstreamGate")}
              </Button>
              <Button
                disabled={isPending}
                size="sm"
                type="button"
                variant="secondary"
                onClick={() => onRerunNode?.(slot.node)}
              >
                {t("agentsFeature.workflowRun.rerunGate")}
              </Button>
              {validSessionId !== null ? (
                <Button
                  size="sm"
                  type="button"
                  variant="ghost"
                  onClick={() => onOpenMemberTab?.(validSessionId, slot.node)}
                >
                  <ExternalLink aria-hidden="true" size={12} />
                  {t("agentsFeature.workflowRun.openMemberTabArrow")}
                </Button>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </TeamCollabAgentCardShell>
  );
});
