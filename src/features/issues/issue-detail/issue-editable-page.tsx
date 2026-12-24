import {
  useState,
  type FormEvent,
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
} from "../issue-commands";
import type { DialogMode, IssueFormState } from "../issue-activity-types";
import type { IssueAttachmentDraft } from "../issue-form/issue-description-editor";
import { IssueDescriptionEditor } from "../issue-form/issue-description-editor";
import { readIssueMirror, toBoardRecord } from "../issue-mirror-fields";
import { IssueSurfaceHeader } from "../issue-surface-header";
import { IssueCreateSource } from "./issue-create-source";
import { IssueDetailHeading } from "./issue-detail-heading";
import { issueDetailTitleParts } from "./issue-detail-mode";
import { IssueEditableInfoCard } from "./issue-editable-info-card";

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
  onOpenProjectLabelsSettings?: () => void;
  onOpenProjectSettings?: () => void;
  projectId: number;
  projectName?: string | null;
  projectColor?: string | null;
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
  onOpenProjectLabelsSettings = () => {},
  onOpenProjectSettings = () => {},
  projectId,
  projectName,
  projectColor,
  stageSettings = DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
  dragRegion = false,
}: IssueEditablePageProps) {
  const { messages } = useI18n();
  const [createBlocked, setCreateBlocked] = useState(false);
  const [createChoice, setCreateChoice] =
    useState<IssueCreateSourceChoice | null>(null);
  const pageTitle =
    mode === "create" ? messages.issues.newIssue : messages.issues.edit;
  const editIssue = mode === "edit" ? selectedIssue : null;
  const sourceMirror =
    editIssue != null ? readIssueMirror(toBoardRecord(editIssue)) : undefined;
  const titleParts =
    editIssue != null ? issueDetailTitleParts(editIssue) : null;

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
    <form
      aria-label={pageTitle}
      className="issue-page issue-page--editable issue-page--fullscreen"
      onSubmit={submitForm}
    >
      <IssueSurfaceHeader
        title={
          <IssueDetailHeading
            backLabel={messages.issues.back}
            disabled={isSaving}
            numberLabel={titleParts?.numberLabel}
            sourceMirror={sourceMirror}
            title={titleParts?.title ?? pageTitle}
            onBack={onCancel}
          />
        }
        titleAsChild
        variant="fullscreen"
        dragRegion={dragRegion}
        actions={
          <Button
            className="issues-button issues-button--primary"
            disabled={isSaving || createBlocked}
            type="submit"
          >
            {mode === "create" ? messages.issues.create : messages.issues.save}
          </Button>
        }
      />

      <div className="issue-page__body issue-page__body--editable-fullscreen">
        <IssueCreateSource
          active={mode === "create"}
          onBlockedChange={setCreateBlocked}
          onChoiceChange={setCreateChoice}
          onOpenSettings={onOpenProjectSettings}
          projectId={projectId}
        >
          {(sourceControl) => (
            <>
              <div className="issue-page__content-shell issue-page__content-shell--editable">
                <IssueEditableFields
                  form={form}
                  titleError={titleError}
                  titleInputRef={titleInputRef}
                  onFormChange={onFormChange}
                  onSelectAttachment={onSelectAttachment}
                  onDownloadAttachment={onDownloadAttachment}
                  onPreviewAttachment={onPreviewAttachment}
                  onRemoveAttachment={onRemoveAttachment}
                />
                <p
                  className="issue-dialog__status issue-page__status issue-page__status--fullscreen"
                  role="status"
                  aria-label={messages.issues.dialogStatus}
                >
                  {errorMessage}
                </p>
              </div>
              <aside className="issue-page__side issue-page__side--editable">
                <IssueEditableInfoCard
                  availableLabels={availableLabels}
                  enablePlanningStage={stageSettings.enablePlanningStage}
                  initialStatus={form.initialStatus ?? "backlog"}
                  isLoadingLabels={isLoadingLabels}
                  isSaving={isSaving}
                  labelIds={form.labelIds}
                  labelsErrorMessage={labelsErrorMessage}
                  mode={mode}
                  projectColor={projectColor}
                  projectId={projectId}
                  projectName={projectName}
                  selectedIssue={editIssue}
                  sourceControl={sourceControl}
                  onInitialStatusChange={(initialStatus) =>
                    onFormChange((current) => ({
                      ...current,
                      initialStatus,
                    }))
                  }
                  onLabelsChange={(labelIds) =>
                    onFormChange((current) => ({
                      ...current,
                      labelIds,
                    }))
                  }
                  onOpenProjectLabelsSettings={onOpenProjectLabelsSettings}
                />
              </aside>
            </>
          )}
        </IssueCreateSource>
      </div>
    </form>
  );
}

function IssueEditableFields({
  form,
  titleError,
  titleInputRef,
  onFormChange,
  onSelectAttachment,
  onDownloadAttachment,
  onPreviewAttachment,
  onRemoveAttachment,
}: {
  form: IssueFormState;
  titleError: string | null;
  titleInputRef: RefObject<HTMLInputElement | null>;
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
}) {
  const { messages } = useI18n();
  return (
    <div className="issue-page__main issue-page__main--editable">
      <div className="issue-field issue-field--title">
        <Input
          ref={titleInputRef}
          id="issue-title"
          aria-label={messages.issues.titleField}
          autoCapitalize="none"
          autoCorrect="off"
          autoFocus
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
      </div>
    </div>
  );
}
