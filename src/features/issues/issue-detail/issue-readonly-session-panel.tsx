import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { CenteredLoading } from "@/components/ui/centered-loading";
import {
  listAgentSessions,
  type AgentSessionListItem,
} from "../../agents/agent-session-commands";
import {
  buildRuntimeParameterItems,
  buildSessionTokenInfoItems,
  formatProcessingDuration,
  getSessionEndedAt,
} from "../../agents/agent-session-formatters";
import {
  AGENT_SESSION_LIST_CHANGED_EVENT,
  type AgentSessionListChangedEvent,
} from "../../agents/agent-session-events";
import {
  formatSessionStartupModel,
  getSessionStartupModelTooltip,
} from "../../../shared/agent-models/agent-model-label";
import { formatAgentTypeLabel } from "../../../shared/agents/agent-visuals";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import {
  WORKFLOW_RUN_UPDATED_EVENT,
  listWorkflowRuns,
  type WorkflowRunDetail,
  type WorkflowRunUpdatedEvent,
} from "../../../shared/commands/workflow-run-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import { subscribeTauriEvent } from "../../../shared/tauri-event/use-tauri-event";
import { IssueWorkflowRerunDialog } from "./issue-workflow-rerun-dialog";

interface IssueReadonlySessionPanelProps {
  linkedSessionId: number | null;
  projectId: number;
  issueId?: number | null;
  issueStatus?: string | null;
  canOpenSession: boolean;
  onOpenSession: () => void;
  onWorkflowRerun?: () => void;
}

async function fetchIssueWorkflowRuns(
  projectId: number,
  issueId: number,
): Promise<WorkflowRunDetail[]> {
  try {
    const response = await listWorkflowRuns({ projectId, issueId });
    return Array.isArray(response?.runs) ? response.runs : [];
  } catch {
    return [];
  }
}

export function IssueReadonlySessionPanel({
  linkedSessionId,
  projectId,
  issueId = null,
  issueStatus = null,
  canOpenSession,
  onOpenSession,
  onWorkflowRerun,
}: IssueReadonlySessionPanelProps) {
  const { locale, messages, t } = useI18n();
  const [session, setSession] = useState<AgentSessionListItem | null>(null);
  const [isLoading, setIsLoading] = useState(linkedSessionId != null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [workflowRuns, setWorkflowRuns] = useState<WorkflowRunDetail[]>([]);
  const [isRerunDialogOpen, setIsRerunDialogOpen] = useState(false);

  const resolvedIssueId = issueId ?? session?.issueId ?? null;
  const resolvedIssueStatus = issueStatus ?? session?.issueStatus ?? null;

  useEffect(() => {
    if (resolvedIssueId == null) {
      return;
    }
    let isMounted = true;
    const targetIssueId = resolvedIssueId;
    const syncRuns = () => {
      void fetchIssueWorkflowRuns(projectId, targetIssueId).then((runs) => {
        if (isMounted) setWorkflowRuns(runs);
      });
    };
    syncRuns();
    const unsubscribe = subscribeTauriEvent<WorkflowRunUpdatedEvent>(
      WORKFLOW_RUN_UPDATED_EVENT,
      (event) => {
        if (event.projectId === projectId && event.issueId === targetIssueId) {
          syncRuns();
        }
      },
    );
    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, [projectId, resolvedIssueId]);

  const sortedRuns = useMemo(
    () =>
      resolvedIssueId == null
        ? []
        : [...workflowRuns].sort(
            (a, b) => b.run.updatedAt - a.run.updatedAt || b.run.id - a.run.id,
          ),
    [resolvedIssueId, workflowRuns],
  );
  const latestRun = sortedRuns[0] ?? null;
  const latestCompletedRun =
    sortedRuns.find((item) => item.run.status === "completed") ?? null;
  const canRerunReviewWorkflow =
    resolvedIssueStatus === "review" && latestCompletedRun !== null;

  useEffect(() => {
    let isMounted = true;

    async function loadSession(showLoading: boolean) {
      if (linkedSessionId == null) {
        setSession(null);
        setErrorMessage(null);
        setIsLoading(false);
        return;
      }

      if (showLoading) {
        setIsLoading(true);
      }
      setErrorMessage(null);

      try {
        const response = await listAgentSessions(projectId);
        if (!isMounted) {
          return;
        }

        const nextSession =
          response.sessions.find(
            (candidate) => candidate.sessionId === linkedSessionId,
          ) ?? null;
        setSession(nextSession);
        if (!nextSession) {
          setErrorMessage(messages.agentsFeature.issueNotFound);
        }
      } catch (error) {
        if (!isMounted) {
          return;
        }

        setSession(null);
        setErrorMessage(getCommandErrorMessage(error, t));
      } finally {
        if (isMounted) {
          setIsLoading(false);
        }
      }
    }

    void loadSession(true);
    const unsubscribe = subscribeTauriEvent<AgentSessionListChangedEvent>(
      AGENT_SESSION_LIST_CHANGED_EVENT,
      (event) => {
        if (event.projectId !== projectId) {
          return;
        }
        void loadSession(false);
      },
    );

    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, [linkedSessionId, messages.agentsFeature.issueNotFound, projectId, t]);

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

  if (linkedSessionId == null) {
    return (
      <div className="session-issue-panel issue-readonly-session-panel">
        <p className="session-side-panel__empty" role="status">
          {messages.agentsFeature.none}
        </p>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="session-issue-panel issue-readonly-session-panel">
        <CenteredLoading
          label={messages.agentsFeature.loadingSessions}
          variant="compact"
        />
      </div>
    );
  }

  if (errorMessage || !session) {
    return (
      <div className="session-issue-panel issue-readonly-session-panel">
        <p className="session-side-panel__empty" role="status">
          {errorMessage ?? messages.agentsFeature.issueNotFound}
        </p>
      </div>
    );
  }

  const skillSummary = session.workflowSkillName?.trim() || null;
  const agentLabel = formatAgentTypeLabel(session.agentType);
  const modelLabel = formatSessionStartupModel(session, "-");
  const modelTooltip = getSessionStartupModelTooltip(session);

  return (
    <div className="session-issue-panel issue-readonly-session-panel">
      <section
        aria-label={t("issues.executionStatusTitle")}
        className="session-issue-panel__card"
      >
        <div className="session-issue-panel__header">
          <h3 className="issue-detail__title">
            {t("issues.executionStatusTitle")}
          </h3>
          <span className="issue-detail-side-card__badge">
            {latestRun
              ? t("issues.executionModeWorkflow", {
                  team: latestRun.run.teamNameSnapshot,
                })
              : t("issues.executionModeSingleAgent")}
          </span>
        </div>
        <div className="issue-detail__divider" aria-hidden="true" />
        <dl className="session-issue-panel__meta-list">
          {latestRun ? (
            <div className="session-issue-panel__meta-row">
              <dt>{t("issues.workflowNameLabel")}</dt>
              <dd>{latestRun.run.workflowNameSnapshot}</dd>
            </div>
          ) : null}
          <div className="session-issue-panel__meta-row">
            <dt>{t("issues.status")}</dt>
            <dd>{formatSessionStatus(session.status, messages)}</dd>
          </div>
          <div className="session-issue-panel__meta-row">
            <dt>{t("issues.executionAgentModel")}</dt>
            <dd title={modelTooltip}>{`${agentLabel} · ${modelLabel}`}</dd>
          </div>
          <div className="session-issue-panel__meta-row">
            <dt>{t("issues.executionWorktree")}</dt>
            <dd className="issue-detail-side-card__mono">
              {formatWorktreeSummary(session)}
            </dd>
          </div>
          {skillSummary ? (
            <div className="session-issue-panel__meta-row">
              <dt>{t("issues.executionSkill")}</dt>
              <dd>{skillSummary}</dd>
            </div>
          ) : null}
        </dl>
        <Button
          className="h-auto min-h-[33px] w-full py-[4px]"
          disabled={!canOpenSession}
          size="sm"
          type="button"
          onClick={onOpenSession}
        >
          {t("issues.goToExecutionPage")}
        </Button>
        {canRerunReviewWorkflow ? (
          <Button
            className="w-full"
            size="sm"
            type="button"
            variant="outline"
            onClick={() => setIsRerunDialogOpen(true)}
          >
            {t("issues.rerunReviewWorkflowAction")}
          </Button>
        ) : null}
      </section>

      <section className="session-issue-panel__card">
        <div className="session-issue-panel__header">
          <h3 className="issue-detail__title">
            {messages.agentsFeature.sessionInfo}
          </h3>
        </div>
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
      <IssueWorkflowRerunDialog
        open={isRerunDialogOpen}
        runDetail={latestCompletedRun}
        onConfirmed={(confirmedIssueId) => {
          void fetchIssueWorkflowRuns(projectId, confirmedIssueId).then(
            setWorkflowRuns,
          );
          onWorkflowRerun?.();
        }}
        onOpenChange={setIsRerunDialogOpen}
      />
    </div>
  );
}

function formatWorktreeSummary(session: AgentSessionListItem): string {
  const branch =
    session.workspaceBranch?.trim() || session.originBranch?.trim();
  if (branch) {
    return branch;
  }
  const path = session.workspacePath?.trim() || session.workingDir?.trim();
  return path || "-";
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
