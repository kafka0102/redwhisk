import {
  useState,
  type FormEvent,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useI18n } from "../../../shared/i18n/i18n";
import type { IssueBoardStageSettingsRecord } from "../../../shared/issues/issue-board-stage-commands";
import { DEFAULT_ISSUE_BOARD_STAGE_SETTINGS } from "../../../shared/issues/issue-stages";
import {
  updateProjectIssueSourceSettings,
  type IssueCreateSource as IssueCreateSourceChoice,
} from "../../settings/issue-source-commands";

import type {
  IssueAttachmentRecord,
  IssueLabelRecord,
  IssueRecord,
  IssueStatus,
} from "../issue-commands";
import type { DialogMode, IssueFormState } from "../issue-activity-types";
import type { IssueAttachmentDraft } from "../issue-form/issue-description-editor";
import { IssueDescriptionEditor } from "../issue-form/issue-description-editor";
import { IssueSurfaceHeader } from "../issue-surface-header";
import { IssueDetailHeading } from "./issue-detail-heading";
import { issueDetailTitleParts } from "./issue-detail-mode";
import { IssueCreateSource } from "./issue-create-source";
import { IssueInitialStageField } from "./issue-initial-stage-field";
import { IssueLabelsPicker } from "./issue-labels-picker";
import { IssueStatusMenu } from "./issue-status-menu";
import { IssueDeleteConfirmDialog } from "./sync-delete-host-confirm";

interface IssueEditablePageProps {
  mode: DialogMode;
  form: IssueFormState;
  isSaving: boolean;
  errorMessage: string | null;
  titleError: string | null;
  availableLabels: IssueLabelRecord[];
  isLoadingLabels: boolean;
  labelsErrorMessage: string | null;
  titleInputRef: RefObject<HTMLInputElement | null>;
  selectedIssue: IssueRecord | null;
  onCancel: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onFormChange: (form: SetStateAction<IssueFormState>) => void;
  onSelectAttachment: () => Promise<IssueAttachmentDraft | null>;
  onPreviewAttachment: (
    attachment: IssueAttachmentRecord | IssueAttachmentDraft,
  ) => void;
  onDownloadAttachment: (
    attachment: IssueAttachmentRecord | IssueAttachmentDraft,
  ) => void;
  onRemoveAttachment: (
    attachment: IssueAttachmentRecord | IssueAttachmentDraft,
  ) => void;
  onDeleteIssue: (syncDeleteHost: boolean) => void;
  onOpenProjectLabelsSettings?: () => void;
  onOpenProjectSettings?: () => void;
  projectId: number;
  onRunIssue?: (trigger: HTMLElement | null) => void;
  onAdvanceStatus?: (targetStatus: IssueStatus) => void;
  stageSettings?: Pick<
    IssueBoardStageSettingsRecord,
    "enablePlanningStage" | "enableBlockedStage" | "enableCancelledStage"
  >;
  dragRegion?: boolean;
}

export function IssueEditablePage({
  mode,
  form,
  isSaving,
  errorMessage,
  titleError,
  availableLabels,
  isLoadingLabels,
  labelsErrorMessage,
  titleInputRef,
  selectedIssue,
  onCancel,
  onSubmit,
  onFormChange,
  onSelectAttachment,
  onPreviewAttachment,
  onDownloadAttachment,
  onRemoveAttachment,
  onDeleteIssue,
  onOpenProjectLabelsSettings = () => {},
  onOpenProjectSettings = () => {},
  projectId,
  onRunIssue,
  onAdvanceStatus,
  stageSettings = DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
  dragRegion = false,
}: IssueEditablePageProps) {
  const { messages } = useI18n();
  const [createBlocked, setCreateBlocked] = useState(false);
  const [createChoice, setCreateChoice] =
    useState<IssueCreateSourceChoice | null>(null);
  const pageTitle =
    mode === "create" ? messages.issues.newIssue : messages.issues.edit;
  const titleParts =
    mode === "edit" && selectedIssue != null
      ? issueDetailTitleParts(selectedIssue)
      : null;
  const canDelete =
    mode === "edit" &&
    (selectedIssue?.status === "backlog" ||
      selectedIssue?.status === "planning");
  const canShowPlanningStatusMenu =
    mode === "edit" &&
    selectedIssue?.status === "planning" &&
    onAdvanceStatus != null;
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);

  function submitForm(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const persist =
      mode === "create" && createChoice !== null
        ? updateProjectIssueSourceSettings({
            projectId,
            issueCreateSource: createChoice,
          })
        : Promise.resolve();
    void persist.then(
      () => onSubmit(event),
      () => onSubmit(event),
    );
  }

  return (
    <>
      <form
        aria-label={pageTitle}
        className="issue-page issue-page--editable issue-page--fullscreen"
        onSubmit={submitForm}
      >
        <IssueSurfaceHeader
          title={
            <IssueDetailHeading
              backLabel={messages.issues.backEditable}
              disabled={isSaving}
              numberLabel={titleParts?.numberLabel}
              title={titleParts?.title ?? pageTitle}
              onBack={onCancel}
            />
          }
          titleAsChild
          variant="fullscreen"
          dragRegion={dragRegion}
          actions={
            <>
              {mode === "create" && stageSettings.enablePlanningStage ? (
                <IssueInitialStageField
                  disabled={isSaving}
                  value={form.initialStatus ?? "backlog"}
                  onChange={(initialStatus) =>
                    onFormChange((current) => ({
                      ...current,
                      initialStatus,
                    }))
                  }
                />
              ) : null}
              {canShowPlanningStatusMenu ? (
                <IssueStatusMenu
                  isSaving={isSaving}
                  selectedIssue={selectedIssue}
                  stageSettings={stageSettings}
                  onAdvanceStatus={onAdvanceStatus}
                />
              ) : null}
              {mode === "edit" && onRunIssue ? (
                <Button
                  className="issues-button"
                  disabled={isSaving}
                  type="button"
                  variant="secondary"
                  onClick={(event) => onRunIssue(event.currentTarget)}
                >
                  {messages.issues.run}
                </Button>
              ) : null}
              <Button
                className="issues-button issues-button--primary"
                disabled={isSaving || createBlocked}
                type="submit"
              >
                {mode === "create"
                  ? messages.issues.create
                  : messages.issues.save}
              </Button>
              {canDelete ? (
                <Button
                  className="issues-button issue-page__delete-button"
                  disabled={isSaving}
                  type="button"
                  variant="destructive"
                  onClick={() => setIsDeleteDialogOpen(true)}
                >
                  {messages.issues.deleteEditable}
                </Button>
              ) : null}
            </>
          }
        />

        <div className="issue-page__body issue-page__body--fullscreen">
          <div className="issue-page__content-shell">
            <IssueCreateSource
              active={mode === "create"}
              onBlockedChange={setCreateBlocked}
              onChoiceChange={setCreateChoice}
              onOpenSettings={onOpenProjectSettings}
              projectId={projectId}
            >
              {(sourceControl) => (
                <IssueEditableFields
                  sourceControl={sourceControl}
                  availableLabels={availableLabels}
                  form={form}
                  titleError={titleError}
                  isLoadingLabels={isLoadingLabels}
                  labelsErrorMessage={labelsErrorMessage}
                  titleInputRef={titleInputRef}
                  onFormChange={onFormChange}
                  onOpenProjectLabelsSettings={onOpenProjectLabelsSettings}
                  onSelectAttachment={onSelectAttachment}
                  onDownloadAttachment={onDownloadAttachment}
                  onPreviewAttachment={onPreviewAttachment}
                  onRemoveAttachment={onRemoveAttachment}
                />
              )}
            </IssueCreateSource>
            <p
              className="issue-dialog__status issue-page__status issue-page__status--fullscreen"
              role="status"
              aria-label={messages.issues.dialogStatus}
            >
              {errorMessage}
            </p>
          </div>
        </div>
      </form>
      <IssueDeleteConfirmDialog
        cancelLabel={messages.issues.backEditable}
        confirmLabel={messages.issues.deleteEditable}
        issue={selectedIssue}
        message={messages.issues.deleteConfirmMessage}
        open={isDeleteDialogOpen}
        onConfirm={onDeleteIssue}
        onOpenChange={setIsDeleteDialogOpen}
      />
    </>
  );
}

function IssueEditableFields({
  availableLabels,
  form,
  titleError,
  isLoadingLabels,
  labelsErrorMessage,
  titleInputRef,
  sourceControl,
  onFormChange,
  onOpenProjectLabelsSettings,
  onSelectAttachment,
  onDownloadAttachment,
  onPreviewAttachment,
  onRemoveAttachment,
}: {
  availableLabels: IssueLabelRecord[];
  form: IssueFormState;
  titleError: string | null;
  isLoadingLabels: boolean;
  labelsErrorMessage: string | null;
  titleInputRef: RefObject<HTMLInputElement | null>;
  sourceControl: ReactNode;
  onFormChange: (form: SetStateAction<IssueFormState>) => void;
  onOpenProjectLabelsSettings: () => void;
  onSelectAttachment: () => Promise<IssueAttachmentDraft | null>;
  onPreviewAttachment: (
    attachment: IssueAttachmentRecord | IssueAttachmentDraft,
  ) => void;
  onDownloadAttachment: (
    attachment: IssueAttachmentRecord | IssueAttachmentDraft,
  ) => void;
  onRemoveAttachment: (
    attachment: IssueAttachmentRecord | IssueAttachmentDraft,
  ) => void;
}) {
  const { messages } = useI18n();
  return (
    <div className="issue-page__main issue-page__main--fullscreen">
      <div className="issue-field issue-field--title">
        <div className="issue-create-title-row">
          {sourceControl}
          <Input
            ref={titleInputRef}
            id="issue-title"
            aria-label={messages.issues.titleField}
            autoCapitalize="none"
            autoCorrect="off"
            name="title"
            placeholder={messages.issues.titlePlaceholder}
            spellCheck={false}
            value={form.title}
            onChange={(event) =>
              onFormChange((current) => ({
                ...current,
                title: event.target.value,
              }))
            }
          />
        </div>
        {titleError ? (
          <p className="issue-field__error" role="alert">
            {titleError}
          </p>
        ) : null}
      </div>
      <div className="issue-field issue-field--grow issue-field--editor">
        <IssueDescriptionEditor
          ariaLabel={messages.issues.description}
          placeholder={messages.issues.describeTask}
          value={form.description}
          attachments={form.attachments}
          onSelectAttachment={onSelectAttachment}
          onDownloadAttachment={onDownloadAttachment}
          onChange={(description) =>
            onFormChange((current) => ({
              ...current,
              description,
            }))
          }
          onPreviewAttachment={onPreviewAttachment}
          onRemoveAttachment={onRemoveAttachment}
        />
        <div className="issue-editor-toolbar-shell">
          <div className="issue-editor-toolbar">
            <IssueLabelsPicker
              availableLabels={availableLabels}
              isLoading={isLoadingLabels}
              labelIds={form.labelIds}
              labelsErrorMessage={labelsErrorMessage}
              onChange={(labelIds) =>
                onFormChange((current) => ({
                  ...current,
                  labelIds,
                }))
              }
              onOpenProjectLabelsSettings={onOpenProjectLabelsSettings}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
