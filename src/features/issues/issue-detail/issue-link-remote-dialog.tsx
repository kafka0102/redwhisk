import { useState, type FormEvent, type JSX } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import { useI18n } from "../../../shared/i18n/i18n";
import type { ProjectIssueSourceSummary } from "./issue-detail-commands";
import { linkExistingRemoteIssue } from "./issue-link-commands";
import { IssueLinkPublishTab } from "./issue-link-publish-tab";

export interface IssueLinkRemoteDialogProps {
  open: boolean;
  projectId: number;
  issueId: number;
  availableSources: ProjectIssueSourceSummary[];
  onOpenChange: (open: boolean) => void;
  onOpenProjectSettings?: () => void;
  onLinked?: () => Promise<void> | void;
}

type DialogTab = "publish" | "existing";
type ConflictStrategy = "pull" | "manual_push";

export function IssueLinkRemoteDialog({
  open,
  projectId,
  issueId,
  availableSources,
  onOpenChange,
  onOpenProjectSettings,
  onLinked,
}: IssueLinkRemoteDialogProps): JSX.Element {
  const enabledSources = availableSources.filter((source) => source.enabled);

  const [firstSource] = enabledSources;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        {open ? (
          firstSource == null ? (
            <EmptySourcesBody
              onClose={() => onOpenChange(false)}
              onOpenProjectSettings={onOpenProjectSettings}
            />
          ) : (
            <ActiveSourcesBody
              enabledSources={enabledSources}
              initialSourceId={String(firstSource.id)}
              issueId={issueId}
              projectId={projectId}
              onClose={() => onOpenChange(false)}
              onLinked={onLinked}
            />
          )
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function EmptySourcesBody({
  onClose,
  onOpenProjectSettings,
}: {
  onClose: () => void;
  onOpenProjectSettings?: () => void;
}): JSX.Element {
  const { t } = useI18n();

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("issues.linkRemoteDialogTitle")}</DialogTitle>
        <DialogDescription>
          {t("issues.linkRemoteNoSourcesHint")}
        </DialogDescription>
      </DialogHeader>
      <DialogFooter>
        {onOpenProjectSettings ? (
          <Button
            size="sm"
            type="button"
            variant="secondary"
            onClick={() => {
              onClose();
              onOpenProjectSettings();
            }}
          >
            {t("issues.openProjectIssueSettings")}
          </Button>
        ) : null}
        <Button size="sm" type="button" variant="outline" onClick={onClose}>
          {t("issues.closeDialog")}
        </Button>
      </DialogFooter>
    </>
  );
}

function ActiveSourcesBody({
  projectId,
  issueId,
  enabledSources,
  initialSourceId,
  onClose,
  onLinked,
}: {
  projectId: number;
  issueId: number;
  enabledSources: ProjectIssueSourceSummary[];
  initialSourceId: string;
  onClose: () => void;
  onLinked?: () => Promise<void> | void;
}): JSX.Element {
  const { t } = useI18n();
  const sourceItems = enabledSources.map((source) => ({
    value: String(source.id),
    label: formatSourceLabel(source),
  }));
  const [activeTab, setActiveTab] = useState<DialogTab>("publish");
  const [sourceIdValue, setSourceIdValue] = useState<string>(initialSourceId);
  const [remoteRefOrUrl, setRemoteRefOrUrl] = useState("");
  const [conflictStrategy, setConflictStrategy] =
    useState<ConflictStrategy>("pull");
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const numericSourceId = Number(sourceIdValue);
  const selectedSource = enabledSources.find(
    (source) => String(source.id) === sourceIdValue,
  );
  const isMultica = selectedSource?.trackerKind === "multica";

  function handleSourceChange(nextValue: string | null): void {
    if (nextValue != null) {
      setSourceIdValue(nextValue);
      setErrorMessage(null);
    }
  }

  async function handleExistingSubmit(
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> {
    event.preventDefault();
    const trimmedRef = remoteRefOrUrl.trim();
    if (!trimmedRef) {
      return;
    }
    setBusy(true);
    setErrorMessage(null);
    try {
      await linkExistingRemoteIssue({
        projectId,
        issueId,
        sourceId: numericSourceId,
        remoteRefOrUrl: trimmedRef,
        conflictStrategy,
      });
      await onLinked?.();
      onClose();
    } catch (error: unknown) {
      setErrorMessage(getCommandErrorMessage(error, t));
    } finally {
      setBusy(false);
    }
  }

  const sourceSelector = (selectId: string) => (
    <div className="issue-link-dialog__field">
      <Label
        className="text-xs font-normal text-muted-foreground"
        htmlFor={selectId}
      >
        {t("issues.linkRemoteSourceLabel")}
      </Label>
      <Select
        disabled={busy}
        items={sourceItems}
        value={sourceIdValue}
        onValueChange={handleSourceChange}
      >
        <SelectTrigger
          aria-label={t("issues.linkRemoteSourceLabel")}
          className="w-full"
          id={selectId}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {sourceItems.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              <span className="truncate">{item.label}</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );

  return (
    <div className="issue-link-dialog">
      <DialogHeader>
        <DialogTitle>{t("issues.linkRemoteDialogTitle")}</DialogTitle>
      </DialogHeader>

      <Tabs
        value={activeTab}
        onValueChange={(next) => {
          setErrorMessage(null);
          setActiveTab(next as DialogTab);
        }}
      >
        <TabsList className="w-full">
          <TabsTrigger disabled={busy} value="publish">
            {t("issues.linkRemotePublishTab")}
          </TabsTrigger>
          <TabsTrigger disabled={busy} value="existing">
            {t("issues.linkRemoteExistingTab")}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="publish">
          <IssueLinkPublishTab
            busy={busy}
            errorMessage={errorMessage}
            isMultica={isMultica}
            issueId={issueId}
            projectId={projectId}
            sourceId={numericSourceId}
            sourceSelector={sourceSelector("issue-link-publish-source")}
            onBusyChange={setBusy}
            onClose={onClose}
            onErrorChange={setErrorMessage}
            onLinked={onLinked}
          />
        </TabsContent>

        <TabsContent value="existing">
          <form
            className="issue-link-dialog__form"
            onSubmit={(event) => void handleExistingSubmit(event)}
          >
            {sourceSelector("issue-link-existing-source")}
            <div className="issue-link-dialog__field">
              <Label
                className="text-xs font-normal text-muted-foreground"
                htmlFor="issue-link-existing-ref"
              >
                {t("issues.linkRemoteExistingRefLabel")}
              </Label>
              <Input
                disabled={busy}
                id="issue-link-existing-ref"
                placeholder={t(
                  isMultica
                    ? "issues.linkRemoteExistingRefMulticaPlaceholder"
                    : "issues.linkRemoteExistingRefPlaceholder",
                )}
                value={remoteRefOrUrl}
                onChange={(event) => setRemoteRefOrUrl(event.target.value)}
              />
            </div>
            <fieldset className="issue-link-dialog__radio-group">
              <legend className="issue-link-dialog__sublabel">
                {t("issues.linkRemoteConflictStrategyLabel")}
              </legend>
              <label className="issue-link-dialog__radio-option">
                <input
                  checked={conflictStrategy === "pull"}
                  disabled={busy}
                  name="conflictStrategy"
                  type="radio"
                  value="pull"
                  onChange={() => setConflictStrategy("pull")}
                />
                <span>{t("issues.linkRemoteStrategyPull")}</span>
              </label>
              <label className="issue-link-dialog__radio-option">
                <input
                  checked={conflictStrategy === "manual_push"}
                  disabled={busy}
                  name="conflictStrategy"
                  type="radio"
                  value="manual_push"
                  onChange={() => setConflictStrategy("manual_push")}
                />
                <span>{t("issues.linkRemoteStrategyManualPush")}</span>
              </label>
            </fieldset>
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
                disabled={busy || !remoteRefOrUrl.trim()}
                size="sm"
                type="submit"
              >
                {t("issues.linkRemoteExistingSubmit")}
              </Button>
            </DialogFooter>
          </form>
        </TabsContent>
      </Tabs>
    </div>
  );
}

function formatSourceLabel(source: ProjectIssueSourceSummary): string {
  const provider =
    source.trackerKind === "gitlab"
      ? "GitLab"
      : source.trackerKind === "multica"
        ? "Multica"
        : "GitHub";
  return `${provider} · ${source.scope}`;
}
