import {
  useEffect,
  useState,
  type FormEvent,
  type JSX,
  type ReactNode,
} from "react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import { useI18n } from "../../../shared/i18n/i18n";
import {
  previewPublishIssueToRemote,
  publishIssueToRemote,
} from "./issue-link-commands";

export interface IssueLinkPublishTabProps {
  projectId: number;
  issueId: number;
  sourceId: number;
  busy: boolean;
  isMultica?: boolean;
  sourceSelector: ReactNode;
  errorMessage: string | null;
  onBusyChange: (busy: boolean) => void;
  onErrorChange: (message: string | null) => void;
  onLinked?: () => Promise<void> | void;
  onClose: () => void;
}

export function IssueLinkPublishTab({
  projectId,
  issueId,
  sourceId,
  busy,
  isMultica = false,
  sourceSelector,
  errorMessage,
  onBusyChange,
  onErrorChange,
  onLinked,
  onClose,
}: IssueLinkPublishTabProps): JSX.Element {
  const { t } = useI18n();
  const [previewLoading, setPreviewLoading] = useState(true);
  const [loadedSourceId, setLoadedSourceId] = useState<number | null>(null);
  const [previewTitle, setPreviewTitle] = useState("");
  const [previewBody, setPreviewBody] = useState("");
  const [previewLabels, setPreviewLabels] = useState<string[]>([]);
  const [assigneesInput, setAssigneesInput] = useState("");
  const [attachmentsNote, setAttachmentsNote] = useState<string | null>(null);
  const [backfillProgressCard, setBackfillProgressCard] = useState(false);

  const isLoadingPreview = previewLoading || loadedSourceId !== sourceId;

  useEffect(() => {
    let cancelled = false;
    void previewPublishIssueToRemote({
      projectId,
      issueId,
      sourceId,
    })
      .then((preview) => {
        if (cancelled) {
          return;
        }
        setPreviewTitle(preview.title);
        setPreviewBody(preview.body);
        setPreviewLabels(preview.labels);
        setAssigneesInput(preview.assignees.join(", "));
        setAttachmentsNote(preview.attachmentsNote);
        setLoadedSourceId(sourceId);
        setPreviewLoading(false);
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return;
        }
        onErrorChange(getCommandErrorMessage(error, t));
        setLoadedSourceId(sourceId);
        setPreviewLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, issueId, sourceId, onErrorChange, t]);

  async function handleSubmit(
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> {
    event.preventDefault();
    if (busy || isLoadingPreview || !previewTitle.trim()) {
      return;
    }
    onBusyChange(true);
    onErrorChange(null);
    try {
      const assignees = assigneesInput
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
      await publishIssueToRemote({
        projectId,
        issueId,
        sourceId,
        title: previewTitle.trim(),
        body: previewBody,
        assignees,
        labels: previewLabels,
        backfillProgressCard,
      });
      await onLinked?.();
      onClose();
    } catch (error: unknown) {
      onErrorChange(getCommandErrorMessage(error, t));
    } finally {
      onBusyChange(false);
    }
  }

  return (
    <form
      className="issue-link-dialog__form"
      onSubmit={(event) => void handleSubmit(event)}
    >
      {sourceSelector}
      {isLoadingPreview ? (
        <p className="issue-detail-side-card__hint">
          {t("issues.linkRemotePreviewLoading")}
        </p>
      ) : (
        <>
          <div className="issue-link-dialog__field">
            <Label
              className="text-xs font-normal text-muted-foreground"
              htmlFor="issue-link-publish-title"
            >
              {t("issues.linkRemotePublishTitleLabel")}
            </Label>
            <Input
              disabled={busy}
              id="issue-link-publish-title"
              value={previewTitle}
              onChange={(event) => setPreviewTitle(event.target.value)}
            />
          </div>
          <div className="issue-link-dialog__field">
            <Label
              className="text-xs font-normal text-muted-foreground"
              htmlFor="issue-link-publish-body"
            >
              {t("issues.linkRemotePublishBodyLabel")}
            </Label>
            <Textarea
              disabled={busy}
              id="issue-link-publish-body"
              rows={5}
              value={previewBody}
              onChange={(event) => setPreviewBody(event.target.value)}
            />
          </div>
          <div className="issue-link-dialog__field">
            <Label
              className="text-xs font-normal text-muted-foreground"
              htmlFor="issue-link-publish-assignees"
            >
              {t("issues.linkRemotePublishAssigneesLabel")}
            </Label>
            <Input
              disabled={busy}
              id="issue-link-publish-assignees"
              value={assigneesInput}
              onChange={(event) => setAssigneesInput(event.target.value)}
            />
          </div>
          {previewLabels.length > 0 ? (
            <div className="issue-link-dialog__field">
              <span className="issue-link-dialog__sublabel">
                {t("issues.linkRemotePublishLabelsLabel")}
              </span>
              <div className="issue-link-dialog__labels">
                {previewLabels.map((label) => (
                  <span className="issue-detail-side-card__badge" key={label}>
                    {label}
                  </span>
                ))}
              </div>
            </div>
          ) : null}
          {attachmentsNote ? (
            <p className="issue-detail-side-card__hint">{attachmentsNote}</p>
          ) : null}
          {isMultica ? (
            <p className="issue-detail-side-card__hint">
              {t("issues.linkRemoteMulticaNoAgentAssignHint")}
            </p>
          ) : null}
          <label className="issue-link-dialog__checkbox-row">
            <Checkbox
              checked={backfillProgressCard}
              disabled={busy}
              onCheckedChange={(checked) =>
                setBackfillProgressCard(checked === true)
              }
            />
            <span>{t("issues.linkRemoteBackfillProgress")}</span>
          </label>
        </>
      )}
      {errorMessage != null ? (
        <p className="issue-link-dialog__error" role="alert">
          {errorMessage}
        </p>
      ) : null}
      <DialogFooter>
        <Button
          disabled={busy}
          size="sm"
          type="button"
          variant="outline"
          onClick={onClose}
        >
          {t("issues.closeDialog")}
        </Button>
        <Button
          disabled={busy || isLoadingPreview || !previewTitle.trim()}
          size="sm"
          type="submit"
        >
          {t("issues.linkRemotePublishSubmit")}
        </Button>
      </DialogFooter>
    </form>
  );
}
