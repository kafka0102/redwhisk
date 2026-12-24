import { Plus } from "lucide-react";
import { useState, type JSX } from "react";

import { Button } from "@/components/ui/button";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import { useI18n } from "../../../shared/i18n/i18n";
import type {
  IssueDetailProjection,
  IssueLinkRecord,
  ProjectIssueSourceSummary,
} from "./issue-detail-commands";
import {
  refreshIssueLinkCapabilities,
  retryIssueLinkOutbox,
} from "./issue-link-commands";
import { IssueProjectLinkRow } from "./issue-project-link-row";

export interface IssueProjectLinksCardProps {
  projectId: number;
  issueId: number;
  projectName: string;
  links: IssueLinkRecord[];
  availableSources?: ProjectIssueSourceSummary[];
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
  availableSources = [],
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
    setActionError(null);
    try {
      await action();
      await onRefreshDetail?.();
    } catch (error: unknown) {
      setActionError({
        linkId,
        message: getCommandErrorMessage(error, t),
      });
    } finally {
      setBusyLinkId(null);
    }
  }

  if (displayItems.length === 0) {
    return (
      <section
        aria-label={t("issues.remoteIssueCardTitle")}
        className="issue-detail-side-card session-issue-panel__card"
      >
        <div className="session-issue-panel__header">
          <h3 className="issue-detail__title">
            {t("issues.remoteIssueCardTitle")}
          </h3>
          <Button
            className="session-issue-panel__action"
            size="xs"
            type="button"
            variant="outline"
            onClick={onOpenLinkRemote}
          >
            <Plus aria-hidden="true" size={12} strokeWidth={2} />
            <span>{t(resolveLinkRemoteActionKey(availableSources))}</span>
          </Button>
        </div>
        <div aria-hidden="true" className="issue-detail__divider" />
        <dl className="session-issue-panel__meta-list">
          <div className="session-issue-panel__meta-row">
            <dt>{t("issues.linkedProject")}</dt>
            <dd>{projectName}</dd>
          </div>
        </dl>
        <p className="issue-detail-side-card__hint">
          {t("issues.localTrackingOnly")}
        </p>
      </section>
    );
  }

  return (
    <>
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
          writebackError={writebackError}
          writebackPending={writebackPending}
          onRefreshCapabilities={(linkId) =>
            void runLinkAction(linkId, () =>
              refreshIssueLinkCapabilities({ projectId, issueId, linkId }),
            )
          }
          onRetryOutbox={(linkId) =>
            void runLinkAction(linkId, () =>
              retryIssueLinkOutbox({ projectId, issueId, linkId }),
            )
          }
          onRetryWriteback={onRetryWriteback}
        />
      ))}
    </>
  );
}

function resolveLinkRemoteActionKey(
  availableSources: ProjectIssueSourceSummary[],
): string {
  const enabledSources = availableSources.filter((source) => source.enabled);
  if (enabledSources.length !== 1) {
    return "issues.linkRemoteAction";
  }
  const trackerKind = enabledSources[0]?.trackerKind;
  if (trackerKind === "github") {
    return "issues.linkGithubAction";
  }
  if (trackerKind === "gitlab") {
    return "issues.linkGitlabAction";
  }
  if (trackerKind === "multica") {
    return "issues.linkMulticaAction";
  }
  return "issues.linkRemoteAction";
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
