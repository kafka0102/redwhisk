import { Ellipsis, Pencil, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

import type {
  IssueAttachmentRecord,
  IssueRecord,
  IssueStatus,
} from "../issue-commands";
import type { IssueFormState } from "../issue-activity-types";
import type { IssueAttachmentDraft } from "../issue-form/issue-description-editor";
import { IssueStatusMenu } from "./issue-status-menu";
import { IssueSurfaceHeader } from "../issue-surface-header";
import { IssueTimeline } from "./issue-timeline";
import { IssueDescriptionMarkdown } from "./issue-detail-description";
import { useI18n } from "../../../shared/i18n/i18n";
import { useTauriEvent } from "../../../shared/tauri-event/use-tauri-event";
import type { ProjectLabelRecord } from "../../../shared/commands/label-commands";
import type { IssueBoardStageSettingsRecord } from "../../../shared/issues/issue-board-stage-commands";
import { DEFAULT_ISSUE_BOARD_STAGE_SETTINGS } from "../../../shared/issues/issue-stages";
import {
  applyIssueRecovery,
  getIssueDetail,
  refreshIssueRemoteAvailability,
  retryIssueCompletionWriteback,
  type IssueDetailRecord,
  type RecoveryAction,
} from "./issue-detail-commands";

const ISSUE_DETAIL_CHANGED_EVENT = "issue-detail-changed";
import { IssueUnavailableBanner } from "./issue-unavailable-banner";
import { IssueDetailHeading } from "./issue-detail-heading";
import {
  isPreExecutionIssueStage,
  issueDetailTitleParts,
} from "./issue-detail-mode";
import type { IssuePropertiesCardData } from "./issue-properties-card";
import {
  issueForgeBadgeKey,
  readIssueMirror,
  toBoardRecord,
} from "../issue-mirror-fields";
import { IssueDeleteConfirmDialog } from "./sync-delete-host-confirm";
import { readOnlyDetailLabels } from "./issue-readonly-labels";
import { useIssueLabelCatalog } from "../use-issue-label-catalog";
import {
  IssueDetailSideCards,
  IssueReadOnlyLabelRow,
} from "./issue-detail-side-cards";

interface IssueReadOnlyPageProps {
  form: IssueFormState;
  selectedIssue: IssueRecord | null;
  isSaving: boolean;
  errorMessage: string | null;
  hasLinkedSession: boolean;
  canOpenAgentsActivity: boolean;
  onBack: () => void;
  onPreviewAttachment: (
    attachment: IssueAttachmentRecord | IssueAttachmentDraft,
  ) => void;
  onDownloadAttachment: (
    attachment: IssueAttachmentRecord | IssueAttachmentDraft,
  ) => void;
  onAdvanceStatus: (targetStatus: IssueStatus) => void;
  onReopenIssue?: () => void;
  onDeleteIssue: (syncDeleteHost: boolean) => void;
  onEditIssue: () => void;
  onOpenLinkedSession: () => void;
  onRunIssue?: (trigger: HTMLElement | null) => void;
  onOpenChangeRequest?: (request: { provider: string; number: number }) => void;
  onOpenProjectSettings?: () => void;
  projectName?: string | null;
  stageSettings?: Pick<
    IssueBoardStageSettingsRecord,
    "enablePlanningStage" | "enableBlockedStage" | "enableCancelledStage"
  >;
  dragRegion?: boolean;
  availableLabels?: ProjectLabelRecord[];
}

export function IssueReadOnlyPage({
  form,
  selectedIssue,
  isSaving,
  errorMessage,
  hasLinkedSession,
  canOpenAgentsActivity,
  onBack,
  onPreviewAttachment,
  onDownloadAttachment,
  onAdvanceStatus,
  onReopenIssue,
  onDeleteIssue,
  onEditIssue,
  onOpenLinkedSession,
  onRunIssue,
  onOpenChangeRequest,
  onOpenProjectSettings,
  projectName,
  stageSettings = DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
  dragRegion = false,
  availableLabels: providedAvailableLabels,
}: IssueReadOnlyPageProps) {
  const { messages, t } = useI18n();
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [detail, setDetail] = useState<IssueDetailRecord | null>(null);
  const [detailIssueId, setDetailIssueId] = useState<number | null>(null);
  const detailEpochRef = useRef(0);
  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);
  let titleParts: ReturnType<typeof issueDetailTitleParts> | null = null;
  let sourceMirror: ReturnType<typeof readIssueMirror> | undefined;
  let issueProperties: IssuePropertiesCardData | null = null;
  if (selectedIssue != null) {
    titleParts = issueDetailTitleParts(selectedIssue);
    sourceMirror = readIssueMirror(toBoardRecord(selectedIssue));
    issueProperties = {
      createdAt: selectedIssue.createdAt,
      statusChangedAt: selectedIssue.statusChangedAt,
      sourceLabel: t(issueForgeBadgeKey(sourceMirror)),
    };
  }
  const showProminentEditButton = isPreExecutionIssueStage(
    selectedIssue?.status,
  );
  const rawDescription = selectedIssue?.description ?? form.description;
  const linkedSessionId = selectedIssue?.linkedSessionId ?? null;
  const selectedIssueId = selectedIssue?.id ?? null;
  const projectId = selectedIssue?.projectId ?? 0;
  const labelCatalogProjectIdRef = useRef(projectId);
  useEffect(() => {
    labelCatalogProjectIdRef.current = projectId;
  }, [projectId]);
  const { availableLabels: fetchedAvailableLabels } = useIssueLabelCatalog(
    projectId,
    labelCatalogProjectIdRef,
    t,
    providedAvailableLabels === undefined,
  );
  const availableLabels = providedAvailableLabels ?? fetchedAvailableLabels;
  const activeDetail =
    selectedIssue != null && detailIssueId === selectedIssue.id ? detail : null;
  const readonlyLabels = readOnlyDetailLabels({
    issueLabels: selectedIssue?.labels ?? [],
    hostLabels: activeDetail?.projection?.labels ?? [],
    catalog: availableLabels,
  });
  const unavailableBanner = activeDetail?.unavailableBanner ?? null;

  function runRecovery(action: RecoveryAction): void {
    if (selectedIssue == null) {
      return;
    }
    const issueId = selectedIssue.id;
    const requestProjectId = selectedIssue.projectId;
    const epoch = detailEpochRef.current;
    void applyIssueRecovery({
      action,
      issueId,
      projectId: requestProjectId,
    }).then((next) => {
      if (!isMountedRef.current || detailEpochRef.current !== epoch) {
        return;
      }
      commitDetail(issueId, next);
    });
  }

  function commitDetail(issueId: number, next: IssueDetailRecord | null): void {
    detailEpochRef.current += 1;
    setDetail(next);
    setDetailIssueId(issueId);
  }

  async function refreshCurrentDetail(
    issueId: number,
    requestProjectId: number,
  ): Promise<void> {
    const epoch = detailEpochRef.current;
    const next = await getIssueDetail({
      issueId,
      projectId: requestProjectId,
    });
    if (!isMountedRef.current || detailEpochRef.current !== epoch) {
      return;
    }
    commitDetail(issueId, next);
  }

  useTauriEvent<{ issueId?: number } | null | undefined>(
    ISSUE_DETAIL_CHANGED_EVENT,
    (payload) => {
      if (selectedIssue == null || payload?.issueId !== selectedIssue.id) {
        return;
      }
      void refreshCurrentDetail(
        selectedIssue.id,
        selectedIssue.projectId,
      ).catch(() => {
        // 后台刷新失败时保留当前已渲染详情。
      });
    },
  );

  useEffect(() => {
    if (selectedIssueId == null) {
      return;
    }
    const issueId = selectedIssueId;
    const requestProjectId = projectId;
    let cancelled = false;
    void getIssueDetail({ projectId: requestProjectId, issueId })
      .then((next) => {
        if (cancelled) {
          return;
        }
        detailEpochRef.current += 1;
        const epoch = detailEpochRef.current;
        setDetail(next);
        setDetailIssueId(issueId);
        if (next.projection == null) {
          return;
        }
        void refreshIssueRemoteAvailability({
          issueId,
          projectId: requestProjectId,
        })
          .then((refreshed) => {
            if (cancelled || detailEpochRef.current !== epoch) {
              return;
            }
            detailEpochRef.current += 1;
            setDetail(refreshed);
            setDetailIssueId(issueId);
          })
          .catch(() => {
            // 探测失败时保留已经画出的本地宿主卡片。
          });
      })
      .catch(() => {
        if (!cancelled) {
          detailEpochRef.current += 1;
          setDetail(null);
          setDetailIssueId(issueId);
        }
      });
    return () => {
      cancelled = true;
      detailEpochRef.current += 1;
    };
  }, [projectId, selectedIssueId]);

  return (
    <section
      aria-label={messages.issues.detailRegionLabel}
      className="issue-page issue-page--readonly issue-page--fullscreen"
    >
      <IssueSurfaceHeader
        title={
          <IssueDetailHeading
            backLabel={messages.issues.back}
            disabled={isSaving}
            numberLabel={titleParts?.numberLabel}
            sourceMirror={sourceMirror}
            status={selectedIssue?.status}
            title={titleParts?.title ?? messages.issues.detailFallbackTitle}
            onBack={onBack}
          />
        }
        titleAsChild
        variant="fullscreen"
        dragRegion={dragRegion}
        actions={
          <>
            {showProminentEditButton ? (
              <Button
                className="issues-button issue-page__edit-button"
                disabled={isSaving}
                size="sm"
                type="button"
                variant="secondary"
                onClick={onEditIssue}
              >
                <Pencil aria-hidden="true" size={14} strokeWidth={1.8} />
                <span>{t("issues.editAction")}</span>
              </Button>
            ) : null}
            <IssueStatusMenu
              isSaving={isSaving}
              selectedIssue={selectedIssue}
              stageSettings={stageSettings}
              onAdvanceStatus={onAdvanceStatus}
            />
            <IssueMoreMenu
              isSaving={isSaving}
              showEditAction={!showProminentEditButton}
              onDeleteIssue={() => setIsDeleteDialogOpen(true)}
              onEditIssue={onEditIssue}
            />
          </>
        }
      />

      <div className="issue-page__body issue-page__body--readonly-fullscreen">
        {unavailableBanner != null &&
        !unavailableBanner.showsDeleteConfirmation ? (
          <IssueUnavailableBanner
            actions={unavailableBanner.actions}
            onAction={runRecovery}
          />
        ) : null}
        <div className="issue-page__content-shell issue-page__content-shell--readonly">
          <IssueReadOnlyDetails
            attachments={form.attachments}
            description={rawDescription}
            issueId={selectedIssue?.id ?? null}
            labels={readonlyLabels}
            projectId={selectedIssue?.projectId ?? null}
            onDownloadAttachment={onDownloadAttachment}
            onPreviewAttachment={onPreviewAttachment}
          />
        </div>
        <IssueDetailSideCards
          key={`${projectId}:${selectedIssue?.id ?? "none"}`}
          availableSources={activeDetail?.availableSources ?? []}
          canOpenSession={hasLinkedSession && canOpenAgentsActivity}
          issueId={selectedIssue?.id}
          issueProperties={issueProperties}
          issueStatus={selectedIssue?.status ?? null}
          linkedChangeRequests={activeDetail?.linkedChangeRequests ?? []}
          linkedSessionId={linkedSessionId}
          links={activeDetail?.links ?? []}
          projectId={projectId}
          projectName={projectName}
          projection={activeDetail?.projection ?? null}
          writebackError={activeDetail?.writebackError ?? null}
          writebackPending={activeDetail?.writebackPending ?? false}
          onOpenSession={onOpenLinkedSession}
          onOpenChangeRequest={onOpenChangeRequest}
          onOpenProjectSettings={onOpenProjectSettings}
          onRefreshDetail={
            selectedIssue == null
              ? undefined
              : () =>
                  refreshCurrentDetail(
                    selectedIssue.id,
                    selectedIssue.projectId,
                  )
          }
          onReopenIssue={onReopenIssue}
          onRunIssue={onRunIssue}
          onRetryWriteback={() => {
            if (selectedIssue == null) {
              return;
            }
            const issueId = selectedIssue.id;
            const requestProjectId = selectedIssue.projectId;
            const epoch = detailEpochRef.current;
            void retryIssueCompletionWriteback({
              issueId,
              projectId: requestProjectId,
            }).then(() => {
              if (!isMountedRef.current || detailEpochRef.current !== epoch) {
                return;
              }
              return getIssueDetail({
                issueId,
                projectId: requestProjectId,
              }).then((next) => {
                if (!isMountedRef.current || detailEpochRef.current !== epoch) {
                  return;
                }
                commitDetail(issueId, next);
              });
            });
          }}
        />
      </div>

      <p
        className="issue-dialog__status issue-page__status issue-page__status--fullscreen"
        role="status"
        aria-label={messages.issues.statusLabel}
      >
        {errorMessage}
      </p>
      <IssueDeleteConfirmDialog
        cancelLabel={messages.issues.completionCancel}
        confirmLabel={messages.issues.deleteReadonly}
        issue={selectedIssue}
        message={messages.issues.deleteConfirmMessage}
        open={isDeleteDialogOpen}
        onConfirm={onDeleteIssue}
        onOpenChange={setIsDeleteDialogOpen}
      />
    </section>
  );
}

function IssueReadOnlyDetails({
  attachments,
  description,
  issueId,
  labels,
  projectId,
  onDownloadAttachment,
  onPreviewAttachment,
}: {
  attachments: Array<IssueAttachmentRecord | IssueAttachmentDraft>;
  description: string;
  issueId: number | null;
  labels: ReturnType<typeof readOnlyDetailLabels>;
  projectId: number | null;
  onPreviewAttachment: (
    attachment: IssueAttachmentRecord | IssueAttachmentDraft,
  ) => void;
  onDownloadAttachment: (
    attachment: IssueAttachmentRecord | IssueAttachmentDraft,
  ) => void;
}) {
  return (
    <article className="issue-dialog__editor issue-dialog__editor--readonly issue-page__main issue-page__main--fullscreen issue-page__main--readonly">
      <IssueReadOnlyLabelRow labels={labels} />
      <div className="issue-detail__description">
        <IssueDescriptionMarkdown
          description={description}
          attachments={attachments}
          onDownloadAttachment={onDownloadAttachment}
          onPreviewAttachment={onPreviewAttachment}
        />
      </div>
      {projectId !== null && issueId !== null ? (
        <IssueTimeline
          key={`${projectId}:${issueId}`}
          projectId={projectId}
          issueId={issueId}
        />
      ) : null}
    </article>
  );
}

function IssueMoreMenu({
  isSaving,
  showEditAction,
  onDeleteIssue,
  onEditIssue,
}: {
  isSaving: boolean;
  showEditAction: boolean;
  onDeleteIssue: () => void;
  onEditIssue: () => void;
}) {
  const { messages } = useI18n();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={messages.issues.moreActions}
        className="issues-button issue-page__more-button"
        disabled={isSaving}
      >
        <Ellipsis aria-hidden="true" size={16} strokeWidth={2} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="issue-page__more-menu">
        {showEditAction ? (
          <DropdownMenuItem disabled={isSaving} onClick={onEditIssue}>
            <Pencil aria-hidden="true" size={14} strokeWidth={1.8} />
            {messages.issues.edit}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem
          disabled={isSaving}
          variant="destructive"
          onClick={onDeleteIssue}
        >
          <Trash2 aria-hidden="true" size={14} strokeWidth={1.8} />
          {messages.issues.deleteReadonly}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
