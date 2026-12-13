import { openUrl } from "@tauri-apps/plugin-opener";
import { Play, Plus } from "lucide-react";
import { useState, type JSX } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useI18n } from "../../../shared/i18n/i18n";
import type {
  IssueDetailProjection,
  LinkedChangeRequestSummary,
} from "./issue-detail-commands";
import { IssueLinkedChangeRequestCard } from "./issue-linked-change-request-card";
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
  linkedChangeRequests,
  linkedSessionId,
  projectId,
  projectName,
  canOpenSession,
  onOpenSession,
  onRunIssue,
  onOpenProjectSettings,
  issueStatus,
  writebackPending,
  writebackError,
  onRetryWriteback,
  onOpenChangeRequest,
  onReopenIssue,
}: {
  projection: IssueDetailProjection | null;
  linkedChangeRequests: LinkedChangeRequestSummary[];
  linkedSessionId: number | null;
  projectId: number;
  projectName?: string | null;
  canOpenSession: boolean;
  onOpenSession: () => void;
  onRunIssue?: (trigger: HTMLElement | null) => void;
  onOpenProjectSettings?: () => void;
  issueStatus: string | null;
  writebackPending: boolean;
  writebackError: string | null;
  onRetryWriteback: () => void;
  onOpenChangeRequest?: (request: { provider: string; number: number }) => void;
  onReopenIssue?: () => void;
}): JSX.Element {
  const { messages, t } = useI18n();
  const [isLinkRemoteOpen, setIsLinkRemoteOpen] = useState(false);
  const hasSession = linkedSessionId != null;
  const canLaunch =
    !hasSession &&
    (issueStatus === "backlog" || issueStatus === "planning") &&
    onRunIssue != null;
  const pendingMerge =
    issueStatus === "completed" &&
    projection != null &&
    projection.remoteState !== "closed" &&
    linkedChangeRequests.some(
      (request) =>
        request.state == null || request.state.toLowerCase() === "open",
    );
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
          aria-label={t("issues.executionStatusTitle")}
          className="issue-detail-side-card session-issue-panel__card"
        >
          <div className="session-issue-panel__header">
            <h3 className="issue-detail__title">
              {t("issues.executionStatusTitle")}
            </h3>
          </div>
          <div aria-hidden="true" className="issue-detail__divider" />
          <p className="issue-detail-side-card__hint">
            {t("issues.noExecutionStarted")}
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

      <IssueProjectAndLinksCard
        projectName={resolvedProjectName}
        projection={projection}
        onOpenLinkRemote={() => setIsLinkRemoteOpen(true)}
      />

      {projection != null ? (
        <IssueHostCard
          pendingMerge={pendingMerge}
          projection={projection}
          writebackError={writebackError}
          writebackPending={writebackPending}
          onRetryWriteback={onRetryWriteback}
        />
      ) : null}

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
        open={isLinkRemoteOpen}
        projection={projection}
        onOpenChange={setIsLinkRemoteOpen}
        onOpenProjectSettings={onOpenProjectSettings}
      />
    </div>
  );
}

function IssueProjectAndLinksCard({
  projectName,
  projection,
  onOpenLinkRemote,
}: {
  projectName: string;
  projection: IssueDetailProjection | null;
  onOpenLinkRemote: () => void;
}): JSX.Element {
  const { t } = useI18n();

  return (
    <section
      aria-label={t("issues.projectAndLinksTitle")}
      className="issue-detail-side-card session-issue-panel__card"
    >
      <div className="session-issue-panel__header">
        <h3 className="issue-detail__title">
          {t("issues.projectAndLinksTitle")}
        </h3>
        <Button
          className="session-issue-panel__action"
          size="xs"
          type="button"
          variant="outline"
          onClick={onOpenLinkRemote}
        >
          <Plus aria-hidden="true" size={12} strokeWidth={2} />
          <span>{t("issues.linkRemoteAction")}</span>
        </Button>
      </div>
      <div aria-hidden="true" className="issue-detail__divider" />
      <dl className="session-issue-panel__meta-list">
        <div className="session-issue-panel__meta-row">
          <dt>{t("issues.linkedProject")}</dt>
          <dd>{projectName}</dd>
        </div>
      </dl>
      {projection == null ? (
        <p className="issue-detail-side-card__hint">
          {t("issues.localTrackingOnly")}
        </p>
      ) : null}
    </section>
  );
}

function IssueLinkRemoteDialog({
  open,
  projection,
  onOpenChange,
  onOpenProjectSettings,
}: {
  open: boolean;
  projection: IssueDetailProjection | null;
  onOpenChange: (open: boolean) => void;
  onOpenProjectSettings?: () => void;
}): JSX.Element {
  const { t } = useI18n();
  const hostName =
    projection == null
      ? null
      : projection.provider === "gitlab"
        ? "GitLab"
        : "GitHub";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("issues.linkRemoteDialogTitle")}</DialogTitle>
          <DialogDescription>
            {t("issues.linkRemoteDialogDescription")}
          </DialogDescription>
        </DialogHeader>
        {projection != null && hostName != null ? (
          <p className="issue-detail-side-card__hint">
            {t("issues.linkRemoteCurrentHost", {
              host: hostName,
              repo: projection.repo,
            })}
          </p>
        ) : null}
        <DialogFooter>
          {onOpenProjectSettings ? (
            <Button
              size="sm"
              type="button"
              variant="secondary"
              onClick={() => {
                onOpenChange(false);
                onOpenProjectSettings();
              }}
            >
              {t("issues.openProjectIssueSettings")}
            </Button>
          ) : null}
          <Button
            size="sm"
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            {t("issues.closeDialog")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function IssueHostCard({
  projection,
  pendingMerge,
  writebackPending,
  writebackError,
  onRetryWriteback,
}: {
  projection: IssueDetailProjection;
  pendingMerge: boolean;
  writebackPending: boolean;
  writebackError: string | null;
  onRetryWriteback: () => void;
}): JSX.Element {
  const { t } = useI18n();
  const hostName = projection.provider === "gitlab" ? "GitLab" : "GitHub";
  const openLabel =
    projection.provider === "gitlab"
      ? t("issues.openGitlab")
      : t("issues.openGithub");
  return (
    <section
      aria-label={hostName}
      className="issue-detail-side-card session-issue-panel__card"
    >
      <div className="session-issue-panel__header">
        <h3 className="issue-detail__title">{hostName}</h3>
        <Button
          className="session-issue-panel__action"
          size="sm"
          type="button"
          variant="secondary"
          onClick={() => {
            void openUrl(projection.externalUrl);
          }}
        >
          {openLabel}
        </Button>
      </div>
      <div aria-hidden="true" className="issue-detail__divider" />
      <dl className="session-issue-panel__meta-list">
        <div className="session-issue-panel__meta-row">
          <dt>{t("issues.detailRepo")}</dt>
          <dd>{projection.repo}</dd>
        </div>
        <div className="session-issue-panel__meta-row">
          <dt>{t("issues.detailRemoteState")}</dt>
          <dd>
            {pendingMerge
              ? t("issues.pullRequestPendingMerge")
              : remoteStateLabel(
                  projection.remoteState,
                  t("issues.remoteStateUnavailable"),
                )}
          </dd>
        </div>
        {writebackPending ? (
          <div className="session-issue-panel__meta-row">
            <dt>{t("issues.writebackPending")}</dt>
            <dd>
              <span>
                {writebackError == null
                  ? t("issues.writebackPending")
                  : t(`errors.FORGE_UNAVAILABLE.${writebackError}`)}
              </span>
              <div>
                <Button
                  size="sm"
                  type="button"
                  variant="secondary"
                  onClick={onRetryWriteback}
                >
                  {t("issues.retryWriteback")}
                </Button>
              </div>
            </dd>
          </div>
        ) : null}
        <div className="session-issue-panel__meta-row">
          <dt>{t("issues.detailAuthor")}</dt>
          <dd>{projection.authorLogin ?? t("issues.assigneeEmpty")}</dd>
        </div>
        <div className="session-issue-panel__meta-row">
          <dt>{t("issues.detailAssignees")}</dt>
          <dd>
            {projection.assignees.length === 0
              ? t("issues.assigneeEmpty")
              : projection.assignees.join(", ")}
          </dd>
        </div>
      </dl>
    </section>
  );
}

function remoteStateLabel(state: string, unavailable: string): string {
  if (state === "open" || state === "closed") {
    return state;
  }
  return unavailable;
}

function isClosedWithoutMerge(state: string | null): boolean {
  return state?.toLowerCase() === "closed";
}
