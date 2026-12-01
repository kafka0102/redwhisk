import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  buildRuntimeParameterItems,
  buildSessionTokenInfoItems,
  formatProcessingDuration,
  getSessionEndedAt,
} from "../agent-session-formatters";
import { ExpandableText } from "../expandable-text";
import type { AgentSessionListItem } from "../agent-session-commands";
import { listIssues, type IssueRecord } from "../../issues/issue-commands";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import { useI18n } from "../../../shared/i18n/i18n";

interface SessionIssuePanelProps {
  issueId: number | null;
  issueTitle: string | null;
  projectId: number;
  session: AgentSessionListItem | null;
  onOpenIssue: (issueId: number) => void;
}

export function SessionIssuePanel({
  issueId,
  issueTitle,
  projectId,
  session,
  onOpenIssue,
}: SessionIssuePanelProps) {
  const { locale, messages, t } = useI18n();
  const issueRequestKey = issueId != null ? `${projectId}:${issueId}` : null;
  const [issueState, setIssueState] = useState<{
    requestKey: string;
    issue: IssueRecord | null;
    errorMessage: string | null;
  } | null>(null);

  useEffect(() => {
    if (issueId == null || issueRequestKey == null) {
      return;
    }

    let isMounted = true;
    const targetIssueId = issueId;
    const targetRequestKey = issueRequestKey;

    async function loadIssue() {
      try {
        const response = await listIssues({ projectId });
        if (!isMounted) {
          return;
        }

        const nextIssue =
          response.issues.find((candidate) => candidate.id === targetIssueId) ??
          null;
        setIssueState({
          requestKey: targetRequestKey,
          issue: nextIssue,
          errorMessage: nextIssue ? null : messages.agentsFeature.issueNotFound,
        });
      } catch (error) {
        if (!isMounted) {
          return;
        }

        setIssueState({
          requestKey: targetRequestKey,
          issue: null,
          errorMessage: getCommandErrorMessage(error, t),
        });
      }
    }

    void loadIssue();

    return () => {
      isMounted = false;
    };
  }, [
    issueId,
    issueRequestKey,
    messages.agentsFeature.issueNotFound,
    projectId,
    t,
  ]);

  const isLoading =
    issueRequestKey != null && issueState?.requestKey !== issueRequestKey;
  const issue =
    issueRequestKey != null && issueState?.requestKey === issueRequestKey
      ? issueState.issue
      : null;
  const errorMessage =
    issueRequestKey != null && issueState?.requestKey === issueRequestKey
      ? issueState.errorMessage
      : null;

  const description = issue?.description?.trim().length
    ? issue.description
    : messages.agentsFeature.noDetailsProvided;
  const labels = issue?.labels ?? [];
  const runtimeParameters = useMemo(
    () => buildRuntimeParameterItems(session, t),
    [session, t],
  );
  const sessionInfo = useMemo(
    () => [
      {
        label: messages.issueSummary.startedAt,
        value: formatTimestamp(session?.startedAt ?? null, locale),
      },
      {
        label: messages.agentsFeature.endedAt,
        value: formatTimestamp(getSessionEndedAt(session), locale),
      },
      {
        label: messages.agentsFeature.totalDuration,
        value: formatProcessingDuration(session, locale),
      },
      {
        label: messages.issueSummary.sessionStatus,
        value: formatSessionStatus(session?.status, messages),
      },
      ...buildSessionTokenInfoItems(session, t),
    ],
    [locale, messages, session, t],
  );
  const logPathLabel =
    session?.status === "running"
      ? messages.agentsFeature.runtimeLogPath
      : messages.agentsFeature.archivedLogPath;
  const logPathValue = session?.logPath?.trim() || messages.agentsFeature.none;

  if (issueId != null && isLoading) {
    return (
      <div className="session-issue-panel">
        <p className="session-side-panel__empty" role="status">
          {messages.agentsFeature.loadingIssue}
        </p>
      </div>
    );
  }

  if (issueId != null && errorMessage) {
    return (
      <div className="session-issue-panel">
        <p className="session-side-panel__empty" role="status">
          {errorMessage}
        </p>
      </div>
    );
  }

  return (
    <div className="session-issue-panel">
      {issueId != null ? (
        <section className="session-issue-panel__card">
          <div className="session-issue-panel__header">
            <h3 className="issue-detail__title">
              {messages.agentsFeature.issueInfo}
            </h3>
            <Button
              className="session-issue-panel__action"
              size="sm"
              type="button"
              variant="secondary"
              onClick={() => onOpenIssue(issueId)}
            >
              {messages.agentsFeature.viewIssue}
            </Button>
          </div>
          <div className="issue-detail__divider" aria-hidden="true" />
          <h4 className="session-issue-panel__issue-title">
            {issue?.title ?? issueTitle ?? ""}
          </h4>
          <ExpandableText
            key={issueId}
            className="issue-detail__description"
            text={description}
            maxLines={8}
            expandLabel={messages.agentsFeature.viewAllContent}
            collapseLabel={messages.agentsFeature.collapseContent}
          />
          {labels.length > 0 ? (
            <>
              <div className="issue-detail__divider" aria-hidden="true" />
              <div className="issue-label-picker__selected issue-detail__labels">
                {labels.map((label) => (
                  <span
                    key={label.id}
                    className="issue-label-chip"
                    style={{ backgroundColor: label.color }}
                  >
                    <span>{label.name}</span>
                  </span>
                ))}
              </div>
            </>
          ) : null}
        </section>
      ) : null}

      <section className="session-issue-panel__card">
        <h3 className="issue-detail__title">
          {messages.agentsFeature.runParameters}
        </h3>
        <div className="issue-detail__divider" aria-hidden="true" />
        <dl className="session-issue-panel__meta-list">
          {runtimeParameters.map((item) => (
            <div className="session-issue-panel__meta-row" key={item.label}>
              <dt>{item.label}</dt>
              <dd>{item.value}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="session-issue-panel__card">
        <h3 className="issue-detail__title">
          {messages.agentsFeature.sessionInfo}
        </h3>
        <div className="issue-detail__divider" aria-hidden="true" />
        <dl className="session-issue-panel__meta-list">
          {sessionInfo.map((item) => (
            <div className="session-issue-panel__meta-row" key={item.label}>
              <dt>{item.label}</dt>
              <dd>{item.value}</dd>
            </div>
          ))}
        </dl>
        <div className="session-issue-panel__meta-row">
          <span>{logPathLabel}</span>
          <code className="session-issue-panel__log-path">{logPathValue}</code>
        </div>
      </section>
    </div>
  );
}

function formatTimestamp(value: number | null, locale: string): string {
  if (value == null) {
    return "-";
  }

  return new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en-US", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(value);
}

function formatSessionStatus(
  status: AgentSessionListItem["status"] | undefined,
  messages: ReturnType<typeof useI18n>["messages"],
): string {
  switch (status) {
    case "running":
      return messages.agentsFeature.sessionRunning;
    case "closed":
      return messages.agentsFeature.sessionClosed;
    case "crashed":
      return messages.agentsFeature.sessionCrashed;
    case "stopped":
      return messages.agentsFeature.sessionStopped;
    default:
      return messages.agentsFeature.none;
  }
}
