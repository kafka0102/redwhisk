import { openUrl } from "@tauri-apps/plugin-opener";
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileCode2,
  GitCompareArrows,
  GitPullRequest,
  ScrollText,
} from "lucide-react";
import { memo, useMemo, type CSSProperties, type ReactElement } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { WorkflowRunNodeRecord } from "../../../../shared/commands/workflow-run-commands";
import { useI18n } from "../../../../shared/i18n/i18n";
import { AgentMarkdown } from "../../message-stream/agent-markdown";
import type { SessionFileLinks } from "../../message-stream/session-file-links";
import { formatSubagentElapsed } from "../../message-stream/subagent-roster";
import {
  WORKFLOW_NODE_STATUS_I18N_KEY,
  WORKFLOW_REASON_I18N_KEY,
} from "../workflow-run-node-labels";
import { ElapsedTimer } from "./elapsed-timer";
import { TeamCollabLiveSlotBody } from "./team-collab-live-slot-body";
import { TeamCollabStepsList } from "./team-collab-steps-list";
import { mapTimelineEntriesToCollabSteps } from "./team-collab-steps-and-composer";
import type {
  TeamCollabArtifact,
  TeamCollabFinding,
  TeamCollabMemberSlotItem,
} from "./team-collab-types";
import type { SlotTimelineTraceState } from "./use-team-collab-fold-trace";

export interface TeamCollabMemberCardProps {
  projectId: number;
  slot: TeamCollabMemberSlotItem;
  isActive?: boolean;
  isActiveMember?: boolean;
  isExpanded?: boolean;
  isJustSettled?: boolean;
  traceState?: SlotTimelineTraceState;
  pendingNodeId?: string | null;
  sessionFileLinks?: SessionFileLinks;
  onToggleFold?: (slot: TeamCollabMemberSlotItem) => void;
  onRetryFoldTrace?: (slot: TeamCollabMemberSlotItem) => void;
  onOpenMemberTab?: (sessionId: number, node: WorkflowRunNodeRecord) => void;
  onCompleteInteractiveNode?: (node: WorkflowRunNodeRecord) => void;
  onApproveGate?: (node: WorkflowRunNodeRecord) => void;
  onRerunNode?: (node: WorkflowRunNodeRecord) => void;
  onRejectToUpstream?: (node: WorkflowRunNodeRecord) => void;
  onOpenFilePath?: (filePath: string, sourceSessionId?: number | null) => void;
  onOpenDiffPath?: (filePath: string, sourceSessionId?: number | null) => void;
  onOpenChangesDrawer?: () => void;
  onRunningTurnChange?: (nodeId: string, isRunning: boolean) => void;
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
 * 小队成员消息槽位卡：头像状态点、流式实时输出、完成原地折叠、产物快捷卡与对称门禁操作条。
 */
export const TeamCollabMemberCard = memo(function TeamCollabMemberCard({
  projectId,
  slot,
  isActive = true,
  isActiveMember = false,
  isExpanded = false,
  isJustSettled = false,
  traceState,
  pendingNodeId = null,
  sessionFileLinks,
  onToggleFold,
  onRetryFoldTrace,
  onOpenMemberTab,
  onCompleteInteractiveNode,
  onApproveGate,
  onRerunNode,
  onRejectToUpstream,
  onOpenFilePath,
  onOpenDiffPath,
  onOpenChangesDrawer,
  onRunningTurnChange,
}: TeamCollabMemberCardProps): ReactElement {
  const { locale, t } = useI18n();
  const isStreaming = slot.phase === "streaming";
  const isGate = slot.phase === "gate";
  const validSessionId =
    slot.sessionId != null && slot.sessionId > 0 ? slot.sessionId : null;
  const hasSessionTab = validSessionId !== null;
  const isPending = pendingNodeId === slot.nodeId;
  const showStageBadge = slot.node.name !== slot.memberName;
  const canCompleteInteractive =
    slot.isLatestAttempt &&
    slot.node.nodeType === "interactive" &&
    slot.node.status === "running";
  const canDecideGate =
    slot.isLatestAttempt &&
    (slot.node.status === "waiting_approval" || slot.node.status === "failed");
  const canViewChanges =
    !isStreaming &&
    hasSessionTab &&
    (slot.node.nodeType === "agent" || slot.node.nodeType === "interactive");

  const dotMod = isStreaming
    ? "tf-avatar__dot--live"
    : isGate
      ? "tf-avatar__dot--gate"
      : "tf-avatar__dot--done";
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

  const timeMs = slot.finishedAt ?? slot.startedAt;
  const timeText =
    timeMs != null && Number.isFinite(timeMs) && timeMs > 0
      ? new Date(timeMs).toLocaleTimeString(
          locale === "zh" ? "zh-CN" : "en-US",
          { hour12: false },
        )
      : "";

  const mappedFold = useMemo(
    () =>
      isStreaming
        ? null
        : mapTimelineEntriesToCollabSteps({
            entries: traceState?.entries ?? [],
            nodeType: slot.node.nodeType,
            embeddedSteers: slot.embeddedSteers,
          }),
    [isStreaming, slot.embeddedSteers, slot.node.nodeType, traceState?.entries],
  );
  const steps = mappedFold?.steps ?? [];

  const waitText = slot.waitingReason
    ? t(WORKFLOW_REASON_I18N_KEY[slot.waitingReason] ?? slot.waitingReason)
    : null;
  const reasonLine = isGate
    ? [waitText, slot.gateReason].filter(Boolean).join(" · ")
    : "";

  const effectiveFileLinks = hasSessionTab ? sessionFileLinks : undefined;
  const { artifacts, findings, actionRequired } = slot.parsedGateResult;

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

  return (
    <article
      className={rowCls}
      data-node-id={slot.nodeId}
      data-slot-id={slot.id}
      data-slot-phase={slot.phase}
    >
      <div className="tf-row__aside">
        <div
          className="tf-avatar"
          style={{ "--tf-avatar-bg": slot.avatarColor } as CSSProperties}
          title={slot.memberName}
        >
          <span>{slot.abbr}</span>
          <span aria-hidden="true" className={`tf-avatar__dot ${dotMod}`} />
        </div>
      </div>

      <div className="tf-row__main">
        <div className="tf-head">
          <div className="tf-head__left">
            <strong className="tf-author">{slot.memberName}</strong>
            {showStageBadge ? (
              <Badge variant="outline">{slot.node.name}</Badge>
            ) : null}
            {isStreaming ? (
              <span className="tf-live-pill">
                <span aria-hidden="true" className="tf-live-pill__dot" />
                <ElapsedTimer
                  finishedAt={slot.finishedAt}
                  isActive={isActive}
                  render={(elapsed) =>
                    t("agentsFeature.workflowRun.liveOutputPill", { elapsed })
                  }
                  startedAt={slot.startedAt}
                />
              </span>
            ) : (
              <>
                {timeText ? <span className="tf-time">{timeText}</span> : null}
                {isGate ? (
                  <Badge
                    variant={
                      slot.node.status === "failed" ? "destructive" : "default"
                    }
                  >
                    {t(WORKFLOW_NODE_STATUS_I18N_KEY[slot.node.status])}
                  </Badge>
                ) : null}
              </>
            )}
          </div>
          <div className="tf-head__actions">
            {canCompleteInteractive ? (
              <Button
                disabled={isPending}
                size="sm"
                type="button"
                variant="default"
                onClick={() => onCompleteInteractiveNode?.(slot.node)}
              >
                {t("agentsFeature.workflowRun.completeStage")}
              </Button>
            ) : null}
            {validSessionId !== null ? (
              <button
                aria-label={t("agentsFeature.workflowRun.openMemberTab")}
                className="tf-log-btn"
                title={t("agentsFeature.workflowRun.openMemberTab")}
                type="button"
                onClick={() => onOpenMemberTab?.(validSessionId, slot.node)}
              >
                <ScrollText aria-hidden="true" size={14} strokeWidth={2} />
              </button>
            ) : null}
          </div>
        </div>

        {isStreaming ? (
          <TeamCollabLiveSlotBody
            isActive={isActive}
            projectId={projectId}
            sessionFileLinks={effectiveFileLinks}
            slot={slot}
            onOpenMemberTab={onOpenMemberTab}
            onRunningTurnChange={onRunningTurnChange}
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
                  {t("agentsFeature.workflowRun.foldSummary", {
                    elapsed:
                      formatSubagentElapsed(
                        slot.startedAt,
                        slot.finishedAt,
                        slot.finishedAt ?? 0,
                      ) ?? "—",
                  })}
                  {steps.length > 0
                    ? t("agentsFeature.workflowRun.foldStepCount", {
                        count: steps.length,
                      })
                    : ""}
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
                  ) : steps.length === 0 ? (
                    <span className="subtle">
                      {t("agentsFeature.workflowRun.foldEmpty")}
                    </span>
                  ) : (
                    <TeamCollabStepsList locale={locale} steps={steps} />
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
      </div>
    </article>
  );
});
