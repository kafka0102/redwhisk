import { Play } from "lucide-react";
import { useState, type JSX } from "react";

import { Button } from "@/components/ui/button";
import { useI18n } from "../../../shared/i18n/i18n";
import type {
  IssueDetailProjection,
  IssueLinkRecord,
  LinkedChangeRequestSummary,
  ProjectIssueSourceSummary,
} from "./issue-detail-commands";
import { isPreExecutionIssueStage } from "./issue-detail-mode";
import { IssueLinkRemoteDialog } from "./issue-link-remote-dialog";
import { IssueLinkedChangeRequestCard } from "./issue-linked-change-request-card";
import { IssueProjectLinksCard } from "./issue-project-links-card";
import {
  IssuePropertiesCard,
  type IssuePropertiesCardData,
} from "./issue-properties-card";
import type { ReadOnlyDetailLabel } from "./issue-readonly-labels";
import { IssueReadonlySessionPanel } from "./issue-readonly-session-panel";

export function IssueReadOnlyLabelRow({
  labels,
}: {
  labels: readonly ReadOnlyDetailLabel[];
}): JSX.Element | null {
  const { messages } = useI18n();
  if (labels.length === 0) {
    return null;
  }
  return (
    <div
      aria-label={messages.issues.labels}
      className="issue-detail__readonly-labels"
      role="group"
    >
      {labels.map((label) => (
        <span
          className={
            label.color == null
              ? "issue-detail__readonly-label"
              : "issue-detail__readonly-label issue-detail__readonly-label--colored"
          }
          key={label.name.toLowerCase()}
          style={
            label.color == null ? undefined : { backgroundColor: label.color }
          }
        >
          {label.name}
        </span>
      ))}
    </div>
  );
}

export function IssueDetailSideCards({
  projection,
  links = [],
  availableSources = [],
  linkedChangeRequests,
  linkedSessionId,
  projectId,
  issueId = 0,
  projectName,
  canOpenSession,
  onOpenSession,
  onRunIssue,
  onOpenProjectSettings,
  onRefreshDetail,
  issueStatus,
  issueProperties = null,
  writebackPending,
  writebackError,
  onRetryWriteback,
  onOpenChangeRequest,
  onReopenIssue,
}: {
  projection: IssueDetailProjection | null;
  links?: IssueLinkRecord[];
  availableSources?: ProjectIssueSourceSummary[];
  linkedChangeRequests: LinkedChangeRequestSummary[];
  linkedSessionId: number | null;
  projectId: number;
  issueId?: number;
  projectName?: string | null;
  canOpenSession: boolean;
  onOpenSession: () => void;
  onRunIssue?: (trigger: HTMLElement | null) => void;
  onOpenProjectSettings?: () => void;
  onRefreshDetail?: () => Promise<void> | void;
  issueStatus: string | null;
  issueProperties?: IssuePropertiesCardData | null;
  writebackPending: boolean;
  writebackError: string | null;
  onRetryWriteback: () => void;
  onOpenChangeRequest?: (request: { provider: string; number: number }) => void;
  onReopenIssue?: () => void;
}): JSX.Element {
  const { messages, t } = useI18n();
  const [isLinkRemoteOpen, setIsLinkRemoteOpen] = useState(false);
  const hasSession = linkedSessionId != null;
  const isPreExecution = isPreExecutionIssueStage(issueStatus);
  const canLaunch = isPreExecution && onRunIssue != null;
  const hasOpenChangeRequest = linkedChangeRequests.some(
    (request) =>
      request.state == null || request.state.toLowerCase() === "open",
  );
  const pendingMerge =
    issueStatus === "completed" &&
    hasOpenChangeRequest &&
    (links.some((link) => link.remoteLifecycle !== "closed") ||
      (projection != null && projection.remoteState !== "closed"));
  const resolvedProjectName = projectName?.trim() || `#${projectId}`;

  return (
    <div className="issue-page__side issue-page__side--readonly">
      {hasSession ? (
        <aside
          aria-label={messages.agentsFeature.sessionInfo}
          className="issue-detail-side-card"
        >
          <IssueReadonlySessionPanel
            canOpenSession={canOpenSession}
            linkedSessionId={linkedSessionId}
            projectId={projectId}
            onOpenSession={onOpenSession}
          />
        </aside>
      ) : (
        <section
          aria-label={t(
            isPreExecution
              ? "issues.readyToExecuteTitle"
              : "issues.executionStatusTitle",
          )}
          className="issue-detail-side-card session-issue-panel__card"
        >
          <div className="session-issue-panel__header">
            <h3 className="issue-detail__title">
              {t(
                isPreExecution
                  ? "issues.readyToExecuteTitle"
                  : "issues.executionStatusTitle",
              )}
            </h3>
            {isPreExecution ? (
              <span className="issue-detail-side-card__badge">
                {t("issues.notStartedBadge")}
              </span>
            ) : null}
          </div>
          <div aria-hidden="true" className="issue-detail__divider" />
          <p className="issue-detail-side-card__hint">
            {t(
              isPreExecution
                ? "issues.readyToExecuteHint"
                : "issues.noExecutionStarted",
            )}
          </p>
          {canLaunch ? (
            <Button
              className="w-full"
              size="sm"
              type="button"
              onClick={(event) => onRunIssue(event.currentTarget)}
            >
              <Play aria-hidden="true" size={13} strokeWidth={2} />
              <span>{t("issues.launchExecution")}</span>
            </Button>
          ) : null}
        </section>
      )}

      {issueProperties != null ? (
        <IssuePropertiesCard properties={issueProperties} />
      ) : null}

      <IssueProjectLinksCard
        issueId={issueId}
        links={links}
        pendingMerge={pendingMerge}
        projectId={projectId}
        projectName={resolvedProjectName}
        projection={projection}
        writebackError={writebackError}
        writebackPending={writebackPending}
        onOpenLinkRemote={() => setIsLinkRemoteOpen(true)}
        onRefreshDetail={onRefreshDetail}
        onRetryWriteback={onRetryWriteback}
      />

      {linkedChangeRequests.map((request) => (
        <IssueLinkedChangeRequestCard
          key={`${request.provider}:${request.number ?? request.url}`}
          closedUnmerged={
            issueStatus === "completed" && isClosedWithoutMerge(request.state)
          }
          request={request}
          onOpenChangeRequest={onOpenChangeRequest}
          onReopenIssue={onReopenIssue}
        />
      ))}

      <IssueLinkRemoteDialog
        availableSources={availableSources}
        issueId={issueId}
        open={isLinkRemoteOpen}
        projectId={projectId}
        onLinked={onRefreshDetail}
        onOpenChange={setIsLinkRemoteOpen}
        onOpenProjectSettings={onOpenProjectSettings}
      />
    </div>
  );
}

function isClosedWithoutMerge(state: string | null): boolean {
  return state?.toLowerCase() === "closed";
}
