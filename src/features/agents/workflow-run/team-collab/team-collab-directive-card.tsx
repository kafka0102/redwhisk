import { AlertTriangle, CheckCircle2, FileText, Send } from "lucide-react";
import type { ReactElement } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useI18n } from "../../../../shared/i18n/i18n";
import { AgentMarkdown } from "../../message-stream/agent-markdown";
import { TeamCollabDirectiveLiveBody } from "./team-collab-directive-live-body";
import type {
  TeamCollabDirectiveItem,
  TeamCollabDirectiveOrigin,
} from "./team-collab-types";

export interface TeamCollabDirectiveCardProps {
  item: TeamCollabDirectiveItem;
  projectId?: number;
  onOpenSessionTab?: (sessionId: number) => void;
}

const ORIGIN_I18N_KEY: Record<TeamCollabDirectiveOrigin, string> = {
  engine: "agentsFeature.workflowRun.directiveOriginEngine",
  leader: "agentsFeature.workflowRun.directiveOriginLeader",
  member: "agentsFeature.workflowRun.directiveOriginMember",
};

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
    return (
      <article
        className="tf-directive-card tf-directive-card--completed"
        data-directive-type={item.eventType}
      >
        <div className="tf-directive-card__head">
          <div className="tf-head__left">
            <CheckCircle2
              aria-hidden="true"
              className="size-3.5 text-emerald-600"
            />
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
        {item.summary ? (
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

  return (
    <article
      className="tf-directive-card"
      data-directive-type={item.eventType}
      data-directive-origin={item.origin}
    >
      <div className="tf-directive-card__head">
        <div className="tf-head__left">
          <Send aria-hidden="true" className="size-3.5 text-muted-foreground" />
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
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => onOpenSessionTab(sessionId)}
          >
            {t("agentsFeature.workflowRun.openMemberTab")}
          </Button>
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
