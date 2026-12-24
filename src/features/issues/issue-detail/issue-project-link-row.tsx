import { openUrl } from "@tauri-apps/plugin-opener";
import type { JSX } from "react";

import { Button } from "@/components/ui/button";
import { useI18n } from "../../../shared/i18n/i18n";
import type { IssueLinkRecord } from "./issue-detail-commands";

export interface IssueProjectLinkRowProps {
  link: IssueLinkRecord;
  isProjectionFallback: boolean;
  isBusy: boolean;
  pendingMerge: boolean;
  writebackPending: boolean;
  writebackError: string | null;
  linkError: string | null;
  onRetryWriteback?: () => void;
  onRefreshCapabilities: (linkId: number) => void;
  onRetryOutbox: (linkId: number) => void;
}

export function IssueProjectLinkRow({
  link,
  isProjectionFallback,
  isBusy,
  pendingMerge,
  writebackPending,
  writebackError,
  linkError,
  onRetryWriteback,
  onRefreshCapabilities,
  onRetryOutbox,
}: IssueProjectLinkRowProps): JSX.Element {
  const { t } = useI18n();
  const cardTitle =
    link.trackerKind === "gitlab"
      ? t("issues.gitlabIssueCardTitle")
      : link.trackerKind === "multica"
        ? t("issues.multicaIssueCardTitle")
        : t("issues.githubIssueCardTitle");
  const openLabel =
    link.trackerKind === "gitlab"
      ? t("issues.openGitlab")
      : link.trackerKind === "multica"
        ? t("issues.openMultica")
        : t("issues.openGithub");
  const unsyncedCount = link.pendingOutboxCount + link.failedOutboxCount;
  const hasOutboxIssue = unsyncedCount > 0 || link.lastOutboxError != null;
  const outboxErrorText = formatOutboxError(link.lastOutboxError, t);
  const showLegacyWriteback = isProjectionFallback && writebackPending;

  return (
    <section
      aria-label={cardTitle}
      className="issue-detail-side-card session-issue-panel__card"
    >
      <div className="session-issue-panel__header">
        <h3 className="issue-detail__title">{cardTitle}</h3>
        <div className="issue-project-links__item-actions">
          {!isProjectionFallback && link.syncStatus === "read_only" ? (
            <Button
              disabled={isBusy}
              size="xs"
              type="button"
              variant="destructive"
              onClick={() => onRefreshCapabilities(link.id)}
            >
              {t("issues.linkReadOnlyRefresh")}
            </Button>
          ) : null}
          <Button
            size="xs"
            type="button"
            variant="secondary"
            onClick={() => {
              void openUrl(link.externalUrl);
            }}
          >
            {openLabel}
          </Button>
        </div>
      </div>
      <div aria-hidden="true" className="issue-detail__divider" />

      <dl className="session-issue-panel__meta-list">
        <div className="session-issue-panel__meta-row">
          <dt>{t("issues.detailRemoteKey")}</dt>
          <dd className="issue-project-links__item-title">
            <strong className="issue-project-links__key">
              {link.externalKey}
            </strong>
            {link.trackerKind === "multica" ? (
              <span className="issue-detail-side-card__badge">MUL</span>
            ) : null}
            {!isProjectionFallback ? (
              <span className="issue-detail-side-card__badge">
                {roleLabel(link.role, t)}
              </span>
            ) : null}
          </dd>
        </div>
        <div className="session-issue-panel__meta-row">
          <dt>{t("issues.detailRepo")}</dt>
          <dd>{link.scope}</dd>
        </div>
        <div className="session-issue-panel__meta-row">
          <dt>{t("issues.detailRemoteState")}</dt>
          <dd>
            {pendingMerge &&
            link.remoteLifecycle !== "closed" &&
            link.remoteStatusRaw !== "closed"
              ? t("issues.pullRequestPendingMerge")
              : remoteStateLabel(
                  link.remoteLifecycle,
                  link.remoteStatusRaw,
                  t("issues.remoteStateUnavailable"),
                )}
          </dd>
        </div>
        {showLegacyWriteback ? (
          <div className="session-issue-panel__meta-row">
            <dt>{t("issues.writebackPending")}</dt>
            <dd>
              <span>
                {writebackError == null
                  ? t("issues.writebackPending")
                  : t(`errors.FORGE_UNAVAILABLE.${writebackError}`)}
              </span>
              {onRetryWriteback ? (
                <div>
                  <Button
                    size="xs"
                    type="button"
                    variant="secondary"
                    onClick={onRetryWriteback}
                  >
                    {t("issues.retryWriteback")}
                  </Button>
                </div>
              ) : null}
            </dd>
          </div>
        ) : null}
        <div className="session-issue-panel__meta-row">
          <dt>{t("issues.detailAuthor")}</dt>
          <dd>{link.authorLogin ?? t("issues.assigneeEmpty")}</dd>
        </div>
        <div className="session-issue-panel__meta-row">
          <dt>{t("issues.detailAssignees")}</dt>
          <dd>
            {link.assignees.length === 0
              ? t("issues.assigneeEmpty")
              : link.assignees.join(", ")}
          </dd>
        </div>
      </dl>

      {!isProjectionFallback && hasOutboxIssue ? (
        <div className="issue-project-links__notice">
          <span className="issue-project-links__notice-text">
            {unsyncedCount > 0
              ? t("issues.linkOutboxPendingCount", {
                  count: unsyncedCount,
                })
              : outboxErrorText}
            {unsyncedCount > 0 && outboxErrorText
              ? ` · ${outboxErrorText}`
              : ""}
          </span>
          <Button
            disabled={isBusy}
            size="xs"
            type="button"
            variant="secondary"
            onClick={() => onRetryOutbox(link.id)}
          >
            {t("issues.linkOutboxRetry")}
          </Button>
        </div>
      ) : null}

      {linkError != null ? (
        <div className="issue-project-links__error" role="alert">
          <p className="issue-project-links__error-text">{linkError}</p>
        </div>
      ) : null}
    </section>
  );
}

function roleLabel(role: string, t: (key: string) => string): string {
  if (role === "origin") {
    return t("issues.linkRoleOrigin");
  }
  if (role === "published") {
    return t("issues.linkRolePublished");
  }
  return t("issues.linkRoleMirror");
}

function remoteStateLabel(
  lifecycle: string,
  rawState: string,
  unavailable: string,
): string {
  if (
    lifecycle === "unavailable" ||
    rawState === "unavailable" ||
    rawState === "" ||
    rawState === "bogus"
  ) {
    return unavailable;
  }
  return rawState;
}

function formatOutboxError(
  lastOutboxError: string | null,
  t: (key: string) => string,
): string {
  if (!lastOutboxError) {
    return "";
  }
  const key = `errors.FORGE_UNAVAILABLE.${lastOutboxError}`;
  const localized = t(key);
  return localized && localized !== key ? localized : lastOutboxError;
}
