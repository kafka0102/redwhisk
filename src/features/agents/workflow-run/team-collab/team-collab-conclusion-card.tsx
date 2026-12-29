import { openUrl } from "@tauri-apps/plugin-opener";
import {
  ExternalLink,
  FileCode2,
  GitCompareArrows,
  GitPullRequest,
} from "lucide-react";
import type { ReactElement } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { WorkflowRunNodeRecord } from "../../../../shared/commands/workflow-run-commands";
import { useI18n } from "../../../../shared/i18n/i18n";
import { AgentMarkdown } from "../../message-stream/agent-markdown";
import type { SessionFileLinks } from "../../message-stream/session-file-links";
import { WORKFLOW_NODE_STATUS_I18N_KEY } from "../workflow-run-node-labels";
import { TeamCollabBlockingList } from "./team-collab-blocking-list";
import {
  OpenMemberTabButton,
  TeamCollabMemberAvatar,
} from "./team-collab-header";
import { isTeamCollabAttemptFailed } from "./team-collab-slot-helpers";
import type {
  TeamCollabArtifact,
  TeamCollabFinding,
  TeamCollabMemberSlotItem,
} from "./team-collab-types";

export interface TeamCollabConclusionCardProps {
  slot: TeamCollabMemberSlotItem;
  timeText: string;
  validSessionId: number | null;
  reasonLine: string;
  canViewChanges: boolean;
  canDecideGate: boolean;
  isPending: boolean;
  sessionFileLinks?: SessionFileLinks;
  onOpenMemberTab?: (sessionId: number, node: WorkflowRunNodeRecord) => void;
  onApproveGate?: (node: WorkflowRunNodeRecord) => void;
  onRetryNode?: (node: WorkflowRunNodeRecord) => void;
  onSkipFailedGate?: (node: WorkflowRunNodeRecord) => void;
  onRerunNode?: (node: WorkflowRunNodeRecord) => void;
  onRejectToUpstream?: (node: WorkflowRunNodeRecord) => void;
  onOpenFilePath?: (filePath: string, sourceSessionId?: number | null) => void;
  onOpenDiffPath?: (filePath: string, sourceSessionId?: number | null) => void;
  onOpenChangesDrawer?: () => void;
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

/** 完成/门禁阶段的独立结论卡片：卡头复用成员头像与 Tab 按钮，正文按内容存在条件渲染。 */
export function TeamCollabConclusionCard({
  slot,
  timeText,
  validSessionId,
  reasonLine,
  canViewChanges,
  canDecideGate,
  isPending,
  sessionFileLinks,
  onOpenMemberTab,
  onApproveGate,
  onRetryNode,
  onSkipFailedGate,
  onRerunNode,
  onRejectToUpstream,
  onOpenFilePath,
  onOpenDiffPath,
  onOpenChangesDrawer,
}: TeamCollabConclusionCardProps): ReactElement {
  const { t } = useI18n();
  const isGate = slot.phase === "gate";
  const isAttemptFailed = isTeamCollabAttemptFailed(slot);
  const {
    artifacts,
    findings,
    actionRequired,
    blocking,
    blockingCategoryCounts,
  } = slot.parsedGateResult;

  const hasBlocking =
    (blocking?.length ?? 0) > 0 ||
    Object.keys(blockingCategoryCounts ?? {}).length > 0;
  const hasBody =
    Boolean(reasonLine) ||
    Boolean(slot.summary) ||
    Boolean(actionRequired) ||
    hasBlocking ||
    findings.length > 0 ||
    artifacts.length > 0 ||
    canViewChanges ||
    canDecideGate;

  const cardCls = [
    "tf-conclusion-card",
    isAttemptFailed
      ? "tf-conclusion-card--failed"
      : isGate
        ? "tf-conclusion-card--gate"
        : "",
  ]
    .filter(Boolean)
    .join(" ");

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
    <div className={cardCls}>
      <div className="tf-conclusion-card__head">
        <div className="tf-conclusion-card__head-left">
          <TeamCollabMemberAvatar slot={slot} />
          <strong className="tf-author">{slot.memberName}</strong>
          {slot.node.name !== slot.memberName ? (
            <Badge variant="outline">{slot.node.name}</Badge>
          ) : null}
          {isAttemptFailed ? (
            <Badge variant="destructive">
              {t("agentsFeature.workflowRun.nodeStatusFailed")}
            </Badge>
          ) : isGate ? (
            <Badge variant="default">
              {t(WORKFLOW_NODE_STATUS_I18N_KEY[slot.node.status])}
            </Badge>
          ) : (
            <Badge variant="outline">
              {t("agentsFeature.workflowRun.stageConclusionBadge")}
            </Badge>
          )}
          {timeText ? <span className="tf-time">{timeText}</span> : null}
        </div>
        {validSessionId !== null ? (
          <div className="tf-head__actions">
            <OpenMemberTabButton
              label={t("agentsFeature.workflowRun.openMemberTab")}
              node={slot.node}
              sessionId={validSessionId}
              onOpenMemberTab={onOpenMemberTab}
            />
          </div>
        ) : null}
      </div>

      {hasBody ? (
        <div className="tf-conclusion-card__body">
          {reasonLine ? (
            <p
              className={
                isAttemptFailed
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
              <AgentMarkdown sessionFileLinks={sessionFileLinks}>
                {slot.summary}
              </AgentMarkdown>
            </div>
          ) : null}

          {actionRequired ? (
            <div className="tf-action-required">
              <AgentMarkdown sessionFileLinks={sessionFileLinks}>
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
              {isAttemptFailed ? (
                <>
                  <Button
                    disabled={isPending}
                    size="sm"
                    type="button"
                    variant="default"
                    onClick={() => onRetryNode?.(slot.node)}
                  >
                    {t("agentsFeature.workflowRun.retryFailedNode")}
                  </Button>
                  <Button
                    disabled={isPending}
                    size="sm"
                    type="button"
                    variant="outline"
                    onClick={() => onRejectToUpstream?.(slot.node)}
                  >
                    {t("agentsFeature.workflowRun.rejectToStageGate")}
                  </Button>
                  <Button
                    disabled={isPending}
                    size="sm"
                    type="button"
                    variant="secondary"
                    onClick={() => onRerunNode?.(slot.node)}
                  >
                    {t("agentsFeature.workflowRun.rerunWithNoteGate")}
                  </Button>
                  <Button
                    disabled={isPending}
                    size="sm"
                    type="button"
                    variant="destructive"
                    onClick={() => onSkipFailedGate?.(slot.node)}
                  >
                    {t("agentsFeature.workflowRun.skipFailedContinueGate")}
                  </Button>
                </>
              ) : (
                <>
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
                </>
              )}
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
        </div>
      ) : null}
    </div>
  );
}
