import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  FileText,
  ScrollText,
} from "lucide-react";
import { useState, type CSSProperties, type ReactElement } from "react";

import { Badge } from "@/components/ui/badge";
import { useI18n } from "../../../../shared/i18n/i18n";
import { AgentMarkdown } from "../../message-stream/agent-markdown";
import { TeamCollabDirectiveLiveBody } from "./team-collab-directive-live-body";
import { isTechnicalDirectiveSummary } from "./team-collab-feed-reconcile";
import type {
  TeamCollabDirectiveAction,
  TeamCollabDirectiveItem,
  TeamCollabDirectiveOrigin,
} from "./team-collab-types";

export interface TeamCollabDirectiveCardProps {
  item: TeamCollabDirectiveItem;
  projectId?: number;
  onOpenSessionTab?: (sessionId: number) => void;
}

const DEFAULT_AVATAR_COLOR = "#64748b";

const ORIGIN_I18N_KEY: Record<TeamCollabDirectiveOrigin, string> = {
  engine: "agentsFeature.workflowRun.directiveOriginEngine",
  leader: "agentsFeature.workflowRun.directiveOriginLeader",
  member: "agentsFeature.workflowRun.directiveOriginMember",
};

function deriveFallbackAbbr(name: string): string {
  const trimmed = name.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 2).toUpperCase() : "AI";
}

function renderDirectiveAvatar(
  item: TeamCollabDirectiveItem,
  label: string,
  isLive: boolean,
): ReactElement {
  const bg = item.memberAvatarColor?.trim() || DEFAULT_AVATAR_COLOR;
  const abbr = item.memberAbbr?.trim() || deriveFallbackAbbr(label);
  return (
    <div
      className="tf-avatar"
      style={{ "--tf-avatar-bg": bg } as CSSProperties}
      title={label}
    >
      <span>{abbr}</span>
      {isLive ? (
        <span
          aria-hidden="true"
          className="tf-avatar__dot tf-avatar__dot--live"
        />
      ) : null}
    </div>
  );
}

function formatDirectiveActionLabel(
  action: TeamCollabDirectiveAction,
  t: ReturnType<typeof useI18n>["t"],
): string {
  const target = action.targetLabel.trim();
  switch (action.kind) {
    case "rerun_node":
      return target
        ? t("agentsFeature.workflowRun.directiveActionRerunNode", { target })
        : t("agentsFeature.workflowRun.directiveActionRerunNodeGeneric");
    case "dispatch_member":
      return target
        ? t("agentsFeature.workflowRun.directiveActionDispatchMember", {
            target,
          })
        : t("agentsFeature.workflowRun.directiveActionDispatchMemberGeneric");
    case "plan_revision":
      return target
        ? t("agentsFeature.workflowRun.directiveActionPlanRevision", { target })
        : t("agentsFeature.workflowRun.directiveActionPlanRevisionGeneric");
    case "child_issue":
      return target
        ? t("agentsFeature.workflowRun.directiveActionChildIssue", { target })
        : t("agentsFeature.workflowRun.directiveActionChildIssueGeneric");
  }
}

function formatTime(timestamp: number, locale: string): string {
  if (!timestamp || !Number.isFinite(timestamp)) return "";
  return new Date(timestamp).toLocaleTimeString(
    locale === "zh" ? "zh-CN" : "en-US",
    { hour12: false },
  );
}

function formatTripReason(
  reason: string | null,
  t: ReturnType<typeof useI18n>["t"],
): string {
  if (reason === "max_dispatch_rounds_exceeded") {
    return t("agentsFeature.workflowRun.directiveTripReasonMaxRounds");
  }
  if (reason === "consecutive_pair_ping_pong") {
    return t("agentsFeature.workflowRun.directiveTripReasonPingPong");
  }
  return reason ?? "";
}

/**
 * 渲染 `@成员` Directive 调度、完成汇报与双层乒乓熔断告警卡片。
 */
export function TeamCollabDirectiveCard({
  item,
  projectId,
  onOpenSessionTab,
}: TeamCollabDirectiveCardProps): ReactElement {
  const { locale, t } = useI18n();
  const [rawOpen, setRawOpen] = useState(false);
  const timeText = formatTime(item.timestamp, locale);

  if (item.eventType === "circuit_breaker_tripped") {
    const reasonLabel = formatTripReason(item.tripReason, t);
    return (
      <article
        className="tf-directive-card tf-directive-card--breaker"
        data-directive-type={item.eventType}
        role="alert"
      >
        <div className="tf-directive-card__head">
          <div className="tf-head__left">
            <AlertTriangle
              aria-hidden="true"
              className="size-4 text-destructive"
            />
            <strong className="tf-author text-destructive">
              {t("agentsFeature.workflowRun.directiveCircuitBreakerTitle")}
            </strong>
            <Badge variant="outline">{t(ORIGIN_I18N_KEY[item.origin])}</Badge>
            {timeText ? <span className="tf-time">{timeText}</span> : null}
          </div>
        </div>
        <p className="tf-directive-card__alert">
          {t("agentsFeature.workflowRun.directiveCircuitBreakerDetail", {
            used: item.roundsUsed ?? 0,
            max: item.maxDispatchRounds ?? 6,
            pairRounds: item.consecutivePairRounds ?? 0,
            reason: reasonLabel,
          })}
        </p>
      </article>
    );
  }

  if (item.eventType === "directive_completed") {
    const memberLabel = item.targetMemberName ?? item.fromMemberName ?? "";
    const actions = item.actions ?? [];
    const actionLabels = actions.map((action) =>
      formatDirectiveActionLabel(action, t),
    );
    const isLegacyTechnical =
      actions.length > 0 && isTechnicalDirectiveSummary(item.summary);
    const friendlySummary = isLegacyTechnical
      ? t("agentsFeature.workflowRun.directiveFriendlySummaryPrefix", {
          actions: actionLabels.join(locale === "zh" ? "、" : ", "),
        })
      : null;

    return (
      <article
        className="tf-directive-card tf-directive-card--completed"
        data-directive-type={item.eventType}
      >
        <div className="tf-directive-card__head">
          <div className="tf-head__left">
            {renderDirectiveAvatar(item, memberLabel, false)}
            <strong className="tf-author">
              {t("agentsFeature.workflowRun.directiveCompletedTitle", {
                name: memberLabel,
              })}
            </strong>
            <Badge variant="outline">
              {t("agentsFeature.workflowRun.directiveRoundBadge", {
                round: item.round,
              })}
            </Badge>
            {timeText ? <span className="tf-time">{timeText}</span> : null}
          </div>
        </div>
        {actions.length > 0 ? (
          <div className="tf-directive-card__actions-row">
            {actions.map((action, idx) => (
              <span
                key={`${idx}:${action.kind}:${action.targetLabel}`}
                className="tf-directive-action-chip"
                data-action-kind={action.kind}
              >
                {actionLabels[idx]}
              </span>
            ))}
            {isLegacyTechnical ? (
              <span className="tf-time">
                {t("agentsFeature.workflowRun.directiveFriendlySummaryHint")}
              </span>
            ) : null}
          </div>
        ) : null}
        {isLegacyTechnical ? (
          <>
            <div className="tf-directive-card__body">{friendlySummary}</div>
            <button
              aria-expanded={rawOpen}
              className="tf-raw-toggle"
              type="button"
              onClick={() => setRawOpen((prev) => !prev)}
            >
              {rawOpen ? (
                <ChevronDown aria-hidden="true" size={12} strokeWidth={2} />
              ) : (
                <ChevronRight aria-hidden="true" size={12} strokeWidth={2} />
              )}
              <span>
                {t(
                  rawOpen
                    ? "agentsFeature.workflowRun.directiveRawToggleCollapse"
                    : "agentsFeature.workflowRun.directiveRawToggleExpand",
                )}
              </span>
            </button>
            {rawOpen ? (
              <pre className="tf-directive-card__raw">{item.summary}</pre>
            ) : null}
          </>
        ) : item.summary ? (
          <div className="tf-directive-card__body">
            <AgentMarkdown>{item.summary}</AgentMarkdown>
          </div>
        ) : null}
        {item.artifacts.length > 0 ? (
          <div className="tf-directive-card__artifacts">
            {item.artifacts.map((artifact) => (
              <span key={artifact} className="tf-artifact-chip">
                <FileText aria-hidden="true" className="size-3" />
                <span>{artifact}</span>
              </span>
            ))}
          </div>
        ) : null}
      </article>
    );
  }

  const sessionId = item.sessionId;
  const hasValidSession = sessionId != null && sessionId > 0;
  const canOpenSession = onOpenSessionTab != null && hasValidSession;
  const showLiveBody =
    !item.isCompleted && projectId != null && hasValidSession;
  const avatarLabel = item.targetMemberName ?? item.fromMemberName ?? "";

  return (
    <article
      className="tf-directive-card"
      data-directive-type={item.eventType}
      data-directive-origin={item.origin}
    >
      <div className="tf-directive-card__head">
        <div className="tf-head__left">
          {renderDirectiveAvatar(item, avatarLabel, !item.isCompleted)}
          <Badge variant={item.origin === "leader" ? "default" : "secondary"}>
            {t(ORIGIN_I18N_KEY[item.origin])}
          </Badge>
          <strong className="tf-author">
            {t("agentsFeature.workflowRun.directiveTargetLabel", {
              target: item.targetMemberName ?? "",
            })}
          </strong>
          {item.fromMemberName ? (
            <span className="tf-time">
              {t("agentsFeature.workflowRun.directiveFromLabel", {
                from: item.fromMemberName,
              })}
            </span>
          ) : null}
          <Badge variant="outline">
            {t("agentsFeature.workflowRun.directiveRoundBadge", {
              round: item.round,
            })}
          </Badge>
          {timeText ? <span className="tf-time">{timeText}</span> : null}
        </div>
        {canOpenSession ? (
          <button
            aria-label={t("agentsFeature.workflowRun.openMemberTab")}
            className="tf-log-btn"
            title={t("agentsFeature.workflowRun.openMemberTab")}
            type="button"
            onClick={() => onOpenSessionTab(sessionId)}
          >
            <ScrollText aria-hidden="true" size={14} strokeWidth={2} />
          </button>
        ) : null}
      </div>
      {item.prompt ? (
        <div className="tf-directive-card__body">
          <AgentMarkdown>{item.prompt}</AgentMarkdown>
        </div>
      ) : null}
      {showLiveBody ? (
        <TeamCollabDirectiveLiveBody
          projectId={projectId}
          sessionId={sessionId}
        />
      ) : null}
    </article>
  );
}
