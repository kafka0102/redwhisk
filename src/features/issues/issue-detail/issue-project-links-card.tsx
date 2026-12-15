import { Plus } from "lucide-react";
import { useState, type JSX } from "react";

import { Button } from "@/components/ui/button";
import {
  getCommandErrorMessage,
  toCommandError,
} from "../../../shared/commands/command-error";
import { useI18n } from "../../../shared/i18n/i18n";
import type {
  IssueDetailProjection,
  IssueLinkRecord,
} from "./issue-detail-commands";
import {
  pushIssueTextToRemote,
  refreshIssueLinkCapabilities,
  retryIssueLinkOutbox,
  unlinkIssueLink,
} from "./issue-link-commands";
import { IssueProjectLinkRow } from "./issue-project-link-row";

export interface IssueProjectLinksCardProps {
  projectId: number;
  issueId: number;
  projectName: string;
  links: IssueLinkRecord[];
  projection?: IssueDetailProjection | null;
  pendingMerge?: boolean;
  writebackPending?: boolean;
  writebackError?: string | null;
  onRetryWriteback?: () => void;
  onOpenLinkRemote: () => void;
  onRefreshDetail?: () => Promise<void> | void;
}

interface DisplayLinkItem {
  link: IssueLinkRecord;
  isProjectionFallback: boolean;
}

export function IssueProjectLinksCard({
  projectId,
  issueId,
  projectName,
  links,
  projection = null,
  pendingMerge = false,
  writebackPending = false,
  writebackError = null,
  onRetryWriteback,
  onOpenLinkRemote,
  onRefreshDetail,
}: IssueProjectLinksCardProps): JSX.Element {
  const { t } = useI18n();
  const [busyLinkId, setBusyLinkId] = useState<number | null>(null);
  const [confirmUnlinkId, setConfirmUnlinkId] = useState<number | null>(null);
  const [revisionConflictLinkId, setRevisionConflictLinkId] = useState<
    number | null
  >(null);
  const [actionError, setActionError] = useState<{
    linkId: number;
    message: string;
  } | null>(null);

  const displayItems = buildDisplayItems(links, projection);

  async function runLinkAction(
    linkId: number,
    action: () => Promise<unknown>,
  ): Promise<void> {
    setBusyLinkId(linkId);
    setRevisionConflictLinkId(null);
    setActionError(null);
    try {
      await action();
      await onRefreshDetail?.();
    } catch (error: unknown) {
      const commandError = toCommandError(error);
      if (commandError.reason === "issueLinkRevisionConflict") {
        setRevisionConflictLinkId(linkId);
      }
      setActionError({
        linkId,
        message: getCommandErrorMessage(error, t),
      });
    } finally {
      setBusyLinkId(null);
    }
  }

  function handlePushText(
    link: IssueLinkRecord,
    forceOverwrite: boolean,
  ): void {
    void runLinkAction(link.id, () =>
      pushIssueTextToRemote({
        projectId,
        issueId,
        linkId: link.id,
        expectedRev: link.remoteRevision,
        forceOverwrite,
      }),
    );
  }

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

      {displayItems.length === 0 ? (
        <p className="issue-detail-side-card__hint">
          {t("issues.localTrackingOnly")}
        </p>
      ) : (
        <div className="issue-project-links__list">
          {displayItems.map(({ link, isProjectionFallback }) => (
            <IssueProjectLinkRow
              isBusy={busyLinkId === link.id}
              isProjectionFallback={isProjectionFallback}
              key={link.id}
              link={link}
              linkError={
                actionError?.linkId === link.id ? actionError.message : null
              }
              pendingMerge={pendingMerge}
              showConflictConfirm={revisionConflictLinkId === link.id}
              showUnlinkConfirm={confirmUnlinkId === link.id}
              writebackError={writebackError}
              writebackPending={writebackPending}
              onCancelUnlink={() => setConfirmUnlinkId(null)}
              onConfirmUnlink={(linkId) =>
                void runLinkAction(linkId, async () => {
                  await unlinkIssueLink({ projectId, issueId, linkId });
                  setConfirmUnlinkId(null);
                })
              }
              onDismissConflict={() => {
                setRevisionConflictLinkId(null);
                setActionError(null);
              }}
              onPushText={handlePushText}
              onRefreshCapabilities={(linkId) =>
                void runLinkAction(linkId, () =>
                  refreshIssueLinkCapabilities({ projectId, issueId, linkId }),
                )
              }
              onRequestUnlink={(linkId) => setConfirmUnlinkId(linkId)}
              onRetryOutbox={(linkId) =>
                void runLinkAction(linkId, () =>
                  retryIssueLinkOutbox({ projectId, issueId, linkId }),
                )
              }
              onRetryWriteback={onRetryWriteback}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function buildDisplayItems(
  links: IssueLinkRecord[],
  projection: IssueDetailProjection | null,
): DisplayLinkItem[] {
  if (links.length > 0) {
    return links.map((link) => ({ link, isProjectionFallback: false }));
  }
  if (projection == null) {
    return [];
  }
  return [
    {
      isProjectionFallback: true,
      link: {
        id: -1,
        trackerKind: projection.provider,
        trackerInstance: projection.provider,
        scope: projection.repo,
        externalId: projection.externalUrl,
        externalNumber: null,
        externalKey:
          projection.provider === "gitlab"
            ? "GitLab"
            : projection.provider === "multica"
              ? "Multica"
              : "GitHub",
        externalUrl: projection.externalUrl,
        role: "origin",
        remoteLifecycle:
          projection.remoteState === "unavailable" ? "unavailable" : "started",
        remoteStatusRaw: projection.remoteState,
        remoteRevision: null,
        authorLogin: projection.authorLogin,
        assignees: projection.assignees,
        labels: projection.labels,
        textSync: "pull",
        progressMode: "off",
        syncStatus:
          projection.remoteState === "unavailable" ? "unavailable" : "healthy",
        canWrite: false,
        canEditComment: false,
        pendingOutboxCount: 0,
        failedOutboxCount: 0,
        lastOutboxError: null,
        syncedAt: 0,
      },
    },
  ];
}
