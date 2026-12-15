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
  showUnlinkConfirm: boolean;
  showConflictConfirm: boolean;
  linkError: string | null;
  onRetryWriteback?: () => void;
  onRefreshCapabilities: (linkId: number) => void;
  onRetryOutbox: (linkId: number) => void;
  onPushText: (link: IssueLinkRecord, forceOverwrite: boolean) => void;
  onRequestUnlink: (linkId: number) => void;
  onConfirmUnlink: (linkId: number) => void;
  onCancelUnlink: () => void;
  onDismissConflict: () => void;
}

export function IssueProjectLinkRow({
  link,
  isProjectionFallback,
  isBusy,
  pendingMerge,
  writebackPending,
  writebackError,
  showUnlinkConfirm,
  showConflictConfirm,
  linkError,
  onRetryWriteback,
  onRefreshCapabilities,
  onRetryOutbox,
  onPushText,
  onRequestUnlink,
  onConfirmUnlink,
  onCancelUnlink,
  onDismissConflict,
}: IssueProjectLinkRowProps): JSX.Element {
  const { t } = useI18n();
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
    <div className="issue-project-links__item">
      <div className="issue-project-links__item-head">
        <div className="issue-project-links__item-title">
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
        </div>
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

      <dl className="session-issue-panel__meta-list">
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

      {!isProjectionFallback && link.textSync === "pull" ? (
        <p className="issue-detail-side-card__hint">
          {t("issues.linkTextSyncPullHint")}
        </p>
      ) : null}

      {!isProjectionFallback ? (
        <div className="issue-project-links__footer-actions">
          {link.textSync === "manual_push" ? (
            <Button
              disabled={isBusy}
              size="xs"
              type="button"
              variant="outline"
              onClick={() => onPushText(link, false)}
            >
              {t("issues.linkPushText")}
            </Button>
          ) : null}
          <Button
            disabled={isBusy}
            size="xs"
            type="button"
            variant="ghost"
            onClick={() => onRequestUnlink(link.id)}
          >
            {t("issues.linkUnlink")}
          </Button>
        </div>
      ) : null}

      {showUnlinkConfirm ? (
        <div className="issue-project-links__confirm">
          <p className="issue-detail-side-card__hint">
            {t("issues.linkUnlinkConfirmQuestion")}
          </p>
          <div className="issue-project-links__confirm-actions">
            <Button
              disabled={isBusy}
              size="xs"
              type="button"
              variant="destructive"
              onClick={() => onConfirmUnlink(link.id)}
            >
              {t("issues.linkUnlinkConfirmAction")}
            </Button>
            <Button
              disabled={isBusy}
              size="xs"
              type="button"
              variant="outline"
              onClick={onCancelUnlink}
            >
              {t("issues.completionCancel")}
            </Button>
          </div>
        </div>
      ) : null}

      {linkError != null ? (
        <div className="issue-project-links__error" role="alert">
          <p className="issue-project-links__error-text">{linkError}</p>
          {showConflictConfirm ? (
            <div className="issue-project-links__confirm-actions">
              <Button
                disabled={isBusy}
                size="xs"
                type="button"
                variant="destructive"
                onClick={() => onPushText(link, true)}
              >
                {t("issues.linkForceOverwrite")}
              </Button>
              <Button
                disabled={isBusy}
                size="xs"
                type="button"
                variant="outline"
                onClick={onDismissConflict}
              >
                {t("issues.completionCancel")}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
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
