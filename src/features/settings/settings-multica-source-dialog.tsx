import { useState, type FormEvent, type ReactElement } from "react";

import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { getCommandErrorMessage } from "../../shared/commands/command-error";
import { useI18n } from "../../shared/i18n/i18n";
import type {
  IssueProgressMode,
  IssueSyncScope,
} from "./issue-source-commands";
import {
  clearMulticaPat,
  createMulticaIssueSource,
  testMulticaConnection,
  updateMulticaIssueSource,
  type MulticaWorkspaceOption,
  type ProjectIssueSourceRecord,
} from "./issue-source-multi-commands";
import {
  buildFilterJson,
  buildWorkspaceOptions,
  parseFilterJson,
  reconcileSelectedWorkspace,
} from "./settings-multica-source-dialog-helpers";
import {
  MulticaGuardrailsNotice,
  MulticaScopeMappingFields,
} from "./settings-multica-source-fields";

export interface SettingsMulticaSourceDialogProps {
  open: boolean;
  projectId: number;
  source: ProjectIssueSourceRecord | null;
  onOpenChange: (open: boolean) => void;
  onSaved: (record: ProjectIssueSourceRecord) => void;
}

export function SettingsMulticaSourceDialog({
  open,
  projectId,
  source,
  onOpenChange,
  onSaved,
}: SettingsMulticaSourceDialogProps): ReactElement {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        {open ? (
          <MulticaSourceDialogBody
            key={source ? `edit-${source.id}` : "create"}
            projectId={projectId}
            source={source}
            onClose={() => onOpenChange(false)}
            onSaved={onSaved}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function MulticaSourceDialogBody({
  projectId,
  source,
  onClose,
  onSaved,
}: {
  projectId: number;
  source: ProjectIssueSourceRecord | null;
  onClose: () => void;
  onSaved: (record: ProjectIssueSourceRecord) => void;
}): ReactElement {
  const { t } = useI18n();
  const isEdit = source !== null;
  const initialFilter = parseFilterJson(source?.syncFilterJson ?? "{}");

  const [baseUrl, setBaseUrl] = useState(source?.baseUrl ?? "");
  const [pat, setPat] = useState("");
  const [hasPat, setHasPat] = useState(source?.hasPat ?? false);
  const [workspaces, setWorkspaces] = useState<MulticaWorkspaceOption[]>([]);
  const [workspaceId, setWorkspaceId] = useState(source?.workspaceId ?? "");
  const [workspaceName, setWorkspaceName] = useState(
    source?.workspaceName ?? "",
  );
  const [remoteProjectId, setRemoteProjectId] = useState(
    source?.remoteProjectId ?? "",
  );
  const [remoteProjectName, setRemoteProjectName] = useState(
    source?.remoteProjectName ?? "",
  );
  const [syncScope, setSyncScope] = useState<IssueSyncScope>(
    source?.syncScope ?? "project",
  );
  const [syncLabel, setSyncLabel] = useState(initialFilter.label);
  const [syncStatusFilter, setSyncStatusFilter] = useState(
    initialFilter.status,
  );
  const [progressMode, setProgressMode] = useState<IssueProgressMode>(
    source?.defaultProgressMode ?? "card_plus_milestones",
  );
  const [accountLogin, setAccountLogin] = useState<string | null>(
    source?.accountLogin ?? null,
  );
  const [verifiedViewer, setVerifiedViewer] = useState<string | null>(null);
  const [isTesting, setIsTesting] = useState(false);
  const [isClearingPat, setIsClearingPat] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const busy = isTesting || isClearingPat || isSaving;
  const workspaceOptions = buildWorkspaceOptions(workspaces, source);
  const selectedWorkspace =
    workspaceOptions.find((ws) => ws.id === workspaceId) ?? null;
  const projectOptions = selectedWorkspace?.projects ?? [];

  async function handleTestConnection(): Promise<void> {
    const trimmedUrl = baseUrl.trim();
    if (!trimmedUrl) {
      setErrorMessage(t("settings.multicaDialog.validationMissingBaseUrl"));
      return;
    }
    setErrorMessage(null);
    setVerifiedViewer(null);
    setIsTesting(true);
    try {
      const trimmedPat = pat.trim();
      const response = await testMulticaConnection({
        projectId,
        ...(source ? { sourceId: source.id } : {}),
        baseUrl: trimmedUrl,
        ...(trimmedPat ? { pat: trimmedPat } : {}),
      });
      setWorkspaces(response.workspaces);
      setAccountLogin(response.accountLogin);
      setVerifiedViewer(response.viewerName ?? response.accountLogin ?? "OK");
      reconcileSelectedWorkspace(
        response.workspaces,
        workspaceId,
        remoteProjectId,
        (nextWsId, nextWsName, nextProjId, nextProjName) => {
          setWorkspaceId(nextWsId);
          setWorkspaceName(nextWsName);
          setRemoteProjectId(nextProjId);
          setRemoteProjectName(nextProjName);
        },
      );
    } catch (error: unknown) {
      setErrorMessage(getCommandErrorMessage(error, t));
    } finally {
      setIsTesting(false);
    }
  }

  async function handleClearPat(sourceId: number): Promise<void> {
    setErrorMessage(null);
    setIsClearingPat(true);
    try {
      const updated = await clearMulticaPat(projectId, sourceId);
      setHasPat(updated.hasPat);
      setPat("");
      onSaved(updated);
    } catch (error: unknown) {
      setErrorMessage(getCommandErrorMessage(error, t));
    } finally {
      setIsClearingPat(false);
    }
  }

  function handleWorkspaceChange(nextId: string | null): void {
    for (const chosen of workspaceOptions) {
      if (chosen.id === nextId) {
        setWorkspaceId(chosen.id);
        setWorkspaceName(chosen.name);
        const firstProj = chosen.projects[0];
        setRemoteProjectId(firstProj ? firstProj.id : "");
        setRemoteProjectName(firstProj ? firstProj.name : "");
        break;
      }
    }
  }

  function handleProjectChange(nextId: string | null): void {
    for (const chosen of projectOptions) {
      if (chosen.id === nextId) {
        setRemoteProjectId(chosen.id);
        setRemoteProjectName(chosen.name);
        break;
      }
    }
  }

  async function handleSubmit(
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> {
    event.preventDefault();
    const trimmedUrl = baseUrl.trim();
    const trimmedPat = pat.trim();
    if (!trimmedUrl) {
      setErrorMessage(t("settings.multicaDialog.validationMissingBaseUrl"));
      return;
    }
    if (!isEdit && !trimmedPat) {
      setErrorMessage(t("settings.multicaDialog.validationMissingPat"));
      return;
    }
    if (!workspaceId.trim() || !remoteProjectId.trim()) {
      setErrorMessage(t("settings.multicaDialog.validationMissingScope"));
      return;
    }
    if (syncScope === "label" && !syncLabel.trim()) {
      setErrorMessage(t("settings.multicaDialog.validationMissingLabel"));
      return;
    }

    const syncFilterJson = buildFilterJson(
      syncScope,
      syncLabel,
      syncStatusFilter,
    );
    setErrorMessage(null);
    setIsSaving(true);
    try {
      const common = {
        projectId,
        baseUrl: trimmedUrl,
        workspaceId: workspaceId.trim(),
        workspaceName: workspaceName.trim() || workspaceId.trim(),
        remoteProjectId: remoteProjectId.trim(),
        remoteProjectName: remoteProjectName.trim() || remoteProjectId.trim(),
        syncScope,
        syncFilterJson,
        defaultProgressMode: progressMode,
        ...(trimmedPat ? { pat: trimmedPat } : {}),
        ...(accountLogin ? { accountLogin } : {}),
      };
      const saved = isEdit
        ? await updateMulticaIssueSource({ ...common, sourceId: source.id })
        : await createMulticaIssueSource(common);
      onSaved(saved);
      onClose();
    } catch (error: unknown) {
      setErrorMessage(getCommandErrorMessage(error, t));
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <form className="grid gap-3" onSubmit={(event) => void handleSubmit(event)}>
      <DialogHeader>
        <DialogTitle>
          {isEdit
            ? t("settings.multicaDialog.editTitle")
            : t("settings.multicaDialog.createTitle")}
        </DialogTitle>
        <DialogDescription>
          {t("settings.multicaDialog.description")}
        </DialogDescription>
      </DialogHeader>

      <div className="grid gap-1.5">
        <Label htmlFor="multica-base-url">
          {t("settings.multicaDialog.baseUrlLabel")}
        </Label>
        <Input
          disabled={busy}
          id="multica-base-url"
          placeholder={t("settings.multicaDialog.baseUrlPlaceholder")}
          value={baseUrl}
          onChange={(event) => setBaseUrl(event.target.value)}
        />
      </div>

      <div className="grid gap-1.5">
        <Label htmlFor="multica-pat">
          {t("settings.multicaDialog.patLabel")}
        </Label>
        <div className="flex items-center gap-2">
          <Input
            className="min-w-0 flex-1"
            disabled={busy}
            id="multica-pat"
            placeholder={
              isEdit && hasPat
                ? t("settings.multicaDialog.patEditKeepPlaceholder")
                : t("settings.multicaDialog.patCreatePlaceholder")
            }
            type="password"
            value={pat}
            onChange={(event) => setPat(event.target.value)}
          />
          <Button
            disabled={busy}
            type="button"
            variant="outline"
            onClick={() => void handleTestConnection()}
          >
            {isTesting
              ? t("settings.multicaDialog.testingConnection")
              : t("settings.multicaDialog.testConnection")}
          </Button>
          {isEdit && hasPat ? (
            <Button
              disabled={busy}
              type="button"
              variant="outline"
              onClick={() => void handleClearPat(source.id)}
            >
              {isClearingPat
                ? t("settings.multicaDialog.clearingPat")
                : t("settings.multicaDialog.clearPat")}
            </Button>
          ) : null}
        </div>
        {verifiedViewer ? (
          <p className="text-xs text-[var(--color-lane-review-marker)]">
            {t("settings.multicaDialog.connectionVerified", {
              viewer: verifiedViewer,
            })}
          </p>
        ) : null}
      </div>

      <MulticaScopeMappingFields
        busy={busy}
        progressMode={progressMode}
        remoteProjectId={remoteProjectId}
        syncLabel={syncLabel}
        syncScope={syncScope}
        syncStatusFilter={syncStatusFilter}
        workspaceId={workspaceId}
        workspaceOptions={workspaceOptions}
        onProgressModeChange={setProgressMode}
        onProjectChange={handleProjectChange}
        onSyncLabelChange={setSyncLabel}
        onSyncScopeChange={setSyncScope}
        onSyncStatusFilterChange={setSyncStatusFilter}
        onWorkspaceChange={handleWorkspaceChange}
      />

      <MulticaGuardrailsNotice />

      {errorMessage ? (
        <p className="settings-status text-xs text-destructive" role="alert">
          {errorMessage}
        </p>
      ) : null}

      <DialogFooter>
        <Button
          disabled={busy}
          type="button"
          variant="outline"
          onClick={onClose}
        >
          {t("settings.multicaDialog.cancel")}
        </Button>
        <Button disabled={busy} type="submit">
          {isSaving
            ? t("settings.multicaDialog.saving")
            : isEdit
              ? t("settings.multicaDialog.saveUpdate")
              : t("settings.multicaDialog.saveCreate")}
        </Button>
      </DialogFooter>
    </form>
  );
}
