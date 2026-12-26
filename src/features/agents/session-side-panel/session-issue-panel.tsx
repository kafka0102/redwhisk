import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";

import { Button } from "@/components/ui/button";
import { CenteredLoading } from "@/components/ui/centered-loading";
import {
  buildRuntimeParameterItems,
  buildSessionTokenInfoItems,
  formatProcessingDuration,
  getSessionEndedAt,
} from "../agent-session-formatters";
import { isSessionCompleted } from "../agent-session-completed";
import { ExpandableText } from "../expandable-text";
import { SessionSkillReceiptsSection } from "./session-skill-receipts-section";
import type {
  AgentSessionListItem,
  OriginalSessionUnavailableReason,
} from "../agent-session-commands";
import {
  ISSUE_DETAIL_CHANGED_EVENT,
  ISSUE_SYNC_CHANGED_EVENT,
  fetchIssueByIdCached,
  invalidateIssueQueryCacheEntry,
  invalidateIssueQueryCacheForProject,
} from "../../../shared/issues/issue-query-commands";
import type { IssueRecord } from "../../../shared/issues/issue-record-types";
import { useTauriEvent } from "../../../shared/tauri-event/use-tauri-event";
import { writeClipboardText } from "../../../shared/commands/clipboard-commands";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import { useI18n } from "../../../shared/i18n/i18n";
import { toast } from "../../../shared/toast";

const COPY_FEEDBACK_DURATION_MS = 2_000;

const ORIGINAL_SESSION_UNAVAILABLE_REASON_KEYS: Record<
  OriginalSessionUnavailableReason,
  string
> = {
  tui_resume_not_supported:
    "agentsFeature.originalSessionUnavailableTuiResumeNotSupported",
  missing_session_id:
    "agentsFeature.originalSessionUnavailableMissingSessionId",
  workspace_missing_unsupported_agent:
    "agentsFeature.originalSessionUnavailableWorkspaceMissingUnsupported",
  project_dir_missing:
    "agentsFeature.originalSessionUnavailableProjectDirMissing",
};

interface SessionIssuePanelProps {
  issueId: number | null;
  issueTitle: string | null;
  projectId: number;
  session: AgentSessionListItem | null;
  isOpeningOriginalSession?: boolean;
  onOpenIssue: (issueId: number) => void;
  onOpenOriginalSession?: (session: AgentSessionListItem) => void;
  onPromoteToWorkflow?: () => void;
}

export function SessionIssuePanel({
  issueId,
  issueTitle,
  projectId,
  session,
  isOpeningOriginalSession = false,
  onOpenIssue,
  onOpenOriginalSession,
  onPromoteToWorkflow,
}: SessionIssuePanelProps) {
  const { locale, messages, t } = useI18n();
  const issueRequestKey = issueId != null ? `${projectId}:${issueId}` : null;
  const [issueState, setIssueState] = useState<{
    requestKey: string;
    issue: IssueRecord | null;
    errorMessage: string | null;
  } | null>(null);
  const [reloadVersion, setReloadVersion] = useState(0);

  useTauriEvent<{ projectId?: number; outcome?: string }>(
    ISSUE_SYNC_CHANGED_EVENT,
    (payload) => {
      if (payload?.projectId !== projectId) {
        return;
      }
      invalidateIssueQueryCacheForProject(projectId);
      if (issueId != null) {
        setReloadVersion((current) => current + 1);
      }
    },
  );
  useTauriEvent<{ issueId?: number }>(ISSUE_DETAIL_CHANGED_EVENT, (payload) => {
    if (issueId == null || payload?.issueId !== issueId) {
      return;
    }
    invalidateIssueQueryCacheEntry({ projectId, issueId });
    setReloadVersion((current) => current + 1);
  });

  useEffect(() => {
    if (issueId == null || issueRequestKey == null) {
      return;
    }

    let isMounted = true;
    const targetIssueId = issueId;
    const targetRequestKey = issueRequestKey;

    async function loadIssue() {
      try {
        const nextIssue = await fetchIssueByIdCached({
          projectId,
          issueId: targetIssueId,
        });
        if (!isMounted) {
          return;
        }

        setIssueState({
          requestKey: targetRequestKey,
          issue: nextIssue,
          errorMessage: null,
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
  }, [issueId, issueRequestKey, projectId, reloadVersion, t]);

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
  const trimmedProviderSessionId = session?.providerSessionId?.trim() || null;
  const copyScopeKey =
    session != null && trimmedProviderSessionId != null
      ? `${session.sessionId}:${trimmedProviderSessionId}`
      : null;
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [prevCopyScopeKey, setPrevCopyScopeKey] = useState<string | null>(
    copyScopeKey,
  );
  if (copyScopeKey !== prevCopyScopeKey) {
    setPrevCopyScopeKey(copyScopeKey);
    setCopiedKey(null);
  }
  const copyTimerRef = useRef<number | null>(null);
  const copyScopeKeyRef = useRef(copyScopeKey);
  const isMountedRef = useRef(true);

  useEffect(() => {
    copyScopeKeyRef.current = copyScopeKey;
  }, [copyScopeKey]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, [copyScopeKey]);

  const isCopied = copyScopeKey !== null && copiedKey === copyScopeKey;
  const handleCopyProviderSessionId = useCallback(async () => {
    if (!trimmedProviderSessionId || !copyScopeKey) {
      return;
    }

    const targetKey = copyScopeKey;
    try {
      await writeClipboardText(trimmedProviderSessionId);
      if (!isMountedRef.current || copyScopeKeyRef.current !== targetKey) {
        return;
      }
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      setCopiedKey(targetKey);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        if (!isMountedRef.current) {
          return;
        }
        setCopiedKey((current) => (current === targetKey ? null : current));
      }, COPY_FEEDBACK_DURATION_MS);
    } catch (error) {
      if (isMountedRef.current) {
        toast.error(getCommandErrorMessage(error, t));
      }
    }
  }, [copyScopeKey, t, trimmedProviderSessionId]);

  const isCompletedSession = isSessionCompleted(session);
  const unavailableReason =
    isCompletedSession && session != null
      ? (session.originalSessionUnavailableReason ?? null)
      : null;
  const unavailableHint = unavailableReason
    ? t(ORIGINAL_SESSION_UNAVAILABLE_REASON_KEYS[unavailableReason])
    : null;

  if (issueId != null && isLoading) {
    return (
      <div className="session-issue-panel session-issue-panel--loading">
        <CenteredLoading label={messages.agentsFeature.loadingIssue} />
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
              <dd title={item.title}>{item.value}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="session-issue-panel__card">
        <div className="session-issue-panel__header">
          <h3 className="issue-detail__title">
            {messages.agentsFeature.sessionInfo}
          </h3>
          {isCompletedSession && session ? (
            <Button
              className="session-issue-panel__action"
              disabled={
                session.originalSessionUnavailableReason != null ||
                isOpeningOriginalSession
              }
              size="sm"
              type="button"
              variant="secondary"
              onClick={() => onOpenOriginalSession?.(session)}
            >
              {t("agentsFeature.openOriginalSession")}
            </Button>
          ) : null}
        </div>
        <div className="issue-detail__divider" aria-hidden="true" />
        <dl className="session-issue-panel__meta-list">
          <div className="session-issue-panel__meta-row">
            <dt>{t("agentsFeature.providerSessionId")}</dt>
            <dd>
              {trimmedProviderSessionId ? (
                <div className="session-issue-panel__id-value">
                  <code className="session-issue-panel__id-code">
                    {trimmedProviderSessionId}
                  </code>
                  <Button
                    aria-label={
                      isCopied
                        ? t("agentsFeature.copied")
                        : t("agentsFeature.copyProviderSessionId")
                    }
                    className="session-issue-panel__copy-button"
                    size="xs"
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      void handleCopyProviderSessionId();
                    }}
                  >
                    {isCopied ? (
                      <>
                        <Check aria-hidden="true" size={12} strokeWidth={1.8} />
                        {t("agentsFeature.copied")}
                      </>
                    ) : (
                      <Copy aria-hidden="true" size={12} strokeWidth={1.8} />
                    )}
                  </Button>
                </div>
              ) : (
                messages.agentsFeature.dash
              )}
            </dd>
          </div>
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
        {unavailableHint ? (
          <p className="session-issue-panel__resume-hint">{unavailableHint}</p>
        ) : null}
      </section>

      <SessionSkillReceiptsSection
        projectId={projectId}
        sessionId={session?.sessionId ?? null}
      />

      {issueId == null && onPromoteToWorkflow ? (
        <Button
          className="session-issue-panel__promote-button"
          size="sm"
          type="button"
          variant="default"
          onClick={onPromoteToWorkflow}
        >
          {t("agentsFeature.promoteToWorkflowAndCreateIssue")}
        </Button>
      ) : null}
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
