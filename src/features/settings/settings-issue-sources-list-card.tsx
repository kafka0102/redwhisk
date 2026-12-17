import {
  useCallback,
  useEffect,
  useId,
  useState,
  type ReactElement,
} from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { ConfirmContent } from "../../components/ui/confirm-dialog";
import { Dialog } from "../../components/ui/dialog";
import { getCommandErrorMessage } from "../../shared/commands/command-error";
import { useI18n } from "../../shared/i18n/i18n";
import {
  deleteProjectIssueSource,
  listProjectIssueSources,
  syncProjectIssueSource,
  updateMulticaIssueSource,
  type ProjectIssueSourceRecord,
} from "./issue-source-multi-commands";
import { SettingsMulticaSourceDialog } from "./settings-multica-source-dialog";

export interface SettingsIssueSourcesListCardProps {
  projectId: number;
}

export function SettingsIssueSourcesListCard({
  projectId,
}: SettingsIssueSourcesListCardProps): ReactElement {
  const { t } = useI18n();
  const titleId = useId();
  const [sources, setSources] = useState<ProjectIssueSourceRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [syncingSourceId, setSyncingSourceId] = useState<number | null>(null);
  const [togglingSourceId, setTogglingSourceId] = useState<number | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingSource, setEditingSource] =
    useState<ProjectIssueSourceRecord | null>(null);
  const [pendingDelete, setPendingDelete] =
    useState<ProjectIssueSourceRecord | null>(null);

  const reloadSources = useCallback(async (): Promise<void> => {
    try {
      const next = await listProjectIssueSources(projectId);
      setSources(next);
      setErrorMessage(null);
    } catch (error: unknown) {
      setErrorMessage(getCommandErrorMessage(error, t));
    } finally {
      setIsLoading(false);
    }
  }, [projectId, t]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const next = await listProjectIssueSources(projectId);
        if (!cancelled) {
          setSources(next);
          setErrorMessage(null);
        }
      } catch (error: unknown) {
        if (!cancelled) {
          setErrorMessage(getCommandErrorMessage(error, t));
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, t]);

  async function handleSync(source: ProjectIssueSourceRecord): Promise<void> {
    setSyncingSourceId(source.id);
    setErrorMessage(null);
    try {
      await syncProjectIssueSource(projectId, source.id);
      await reloadSources();
    } catch (error: unknown) {
      setErrorMessage(getCommandErrorMessage(error, t));
    } finally {
      setSyncingSourceId(null);
    }
  }

  async function handleToggleEnabled(
    source: ProjectIssueSourceRecord,
  ): Promise<void> {
    setTogglingSourceId(source.id);
    setErrorMessage(null);
    try {
      const updated = await updateMulticaIssueSource({
        projectId,
        sourceId: source.id,
        enabled: !source.enabled,
      });
      setSources((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
    } catch (error: unknown) {
      setErrorMessage(getCommandErrorMessage(error, t));
    } finally {
      setTogglingSourceId(null);
    }
  }

  async function handleConfirmDelete(
    target: ProjectIssueSourceRecord,
  ): Promise<void> {
    setErrorMessage(null);
    try {
      await deleteProjectIssueSource(projectId, target.id);
      setPendingDelete(null);
      await reloadSources();
    } catch (error: unknown) {
      setPendingDelete(null);
      setErrorMessage(getCommandErrorMessage(error, t));
    }
  }

  function handleSaved(saved: ProjectIssueSourceRecord): void {
    setSources((prev) => {
      const exists = prev.some((item) => item.id === saved.id);
      return exists
        ? prev.map((item) => (item.id === saved.id ? saved : item))
        : [...prev, saved];
    });
  }

  return (
    <section aria-labelledby={titleId} className="settings-card">
      <div className="settings-card__header flex items-center justify-between gap-2">
        <h4 id={titleId}>{t("settings.issueSources.title")}</h4>
        <Button
          size="sm"
          type="button"
          variant="outline"
          onClick={() => {
            setEditingSource(null);
            setDialogOpen(true);
          }}
        >
          {t("settings.issueSources.addMultica")}
        </Button>
      </div>

      {isLoading ? (
        <p className="text-sm text-muted-foreground">
          {t("settings.issueSources.loading")}
        </p>
      ) : sources.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t("settings.issueSources.empty")}
        </p>
      ) : (
        <ul className="grid min-w-0 grid-cols-1 gap-2">
          {sources.map((source) => {
            const scopeLabel = formatSourceScope(source);
            const isSyncing = syncingSourceId === source.id;
            const isToggling = togglingSourceId === source.id;
            const isMultica = source.trackerKind === "multica";

            return (
              <li
                key={source.id}
                className="grid min-w-0 grid-cols-1 gap-2 rounded-md border border-[var(--color-border)] p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <Badge variant="secondary">
                      {providerBadge(source.trackerKind, t)}
                    </Badge>
                    <span className="text-xs text-muted-foreground">
                      {providerName(source.trackerKind, t)}
                    </span>
                    <strong className="truncate text-sm">{scopeLabel}</strong>
                    <Badge variant="outline">
                      {authStatusLabel(source.authStatus, t)}
                    </Badge>
                    <Badge variant="outline">
                      {source.enabled
                        ? t("settings.issueSources.enabledBadge")
                        : t("settings.issueSources.disabledBadge")}
                    </Badge>
                    {isMultica ? (
                      <Badge variant="outline">
                        {source.hasPat
                          ? t("settings.issueSources.patConfigured")
                          : t("settings.issueSources.patMissing")}
                      </Badge>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      disabled={isSyncing}
                      size="xs"
                      type="button"
                      variant="outline"
                      onClick={() => void handleSync(source)}
                    >
                      {isSyncing
                        ? t("settings.issueSources.syncing")
                        : t("settings.issueSources.syncNow")}
                    </Button>
                    {isMultica ? (
                      <>
                        <Button
                          disabled={isToggling}
                          size="xs"
                          type="button"
                          variant="outline"
                          onClick={() => void handleToggleEnabled(source)}
                        >
                          {source.enabled
                            ? t("settings.issueSources.disable")
                            : t("settings.issueSources.enable")}
                        </Button>
                        <Button
                          size="xs"
                          type="button"
                          variant="outline"
                          onClick={() => {
                            setEditingSource(source);
                            setDialogOpen(true);
                          }}
                        >
                          {t("settings.issueSources.edit")}
                        </Button>
                      </>
                    ) : null}
                    <Button
                      size="xs"
                      type="button"
                      variant="ghost"
                      onClick={() => setPendingDelete(source)}
                    >
                      {t("settings.issueSources.delete")}
                    </Button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  {source.baseUrl ? <span>{source.baseUrl}</span> : null}
                  <span>
                    {source.lastSyncedAt != null
                      ? t("settings.issueSources.lastSyncedLabel", {
                          time: new Date(source.lastSyncedAt).toLocaleString(),
                        })
                      : t("settings.issueSources.neverSynced")}
                  </span>
                </div>

                {source.lastSyncError ? (
                  <p className="text-xs text-destructive">
                    {t("settings.issueSources.syncErrorLabel", {
                      error: source.lastSyncError,
                    })}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      {errorMessage ? (
        <p className="settings-status text-xs text-destructive" role="alert">
          {errorMessage}
        </p>
      ) : null}

      <SettingsMulticaSourceDialog
        open={dialogOpen}
        projectId={projectId}
        source={editingSource}
        onOpenChange={setDialogOpen}
        onSaved={handleSaved}
      />

      <Dialog
        open={pendingDelete !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setPendingDelete(null);
          }
        }}
      >
        {pendingDelete ? (
          <ConfirmContent
            cancelLabel={t("settings.issueSources.deleteConfirmCancel")}
            confirmLabel={t("settings.issueSources.deleteConfirmSubmit")}
            confirmVariant="destructive"
            message={t("settings.issueSources.deleteConfirmMessage", {
              scope: formatSourceScope(pendingDelete),
            })}
            title={t("settings.issueSources.deleteConfirmTitle")}
            onCancel={() => setPendingDelete(null)}
            onConfirm={() => void handleConfirmDelete(pendingDelete)}
          />
        ) : null}
      </Dialog>
    </section>
  );
}

function formatSourceScope(source: ProjectIssueSourceRecord): string {
  if (source.trackerKind === "multica") {
    const ws = source.workspaceName || source.workspaceId;
    const proj = source.remoteProjectName || source.remoteProjectId;
    if (ws && proj) return `${ws} / ${proj}`;
  }
  return source.scope || source.trackerInstance;
}

function providerBadge(
  trackerKind: string,
  t: (key: string) => string,
): string {
  if (trackerKind === "gitlab") {
    return t("settings.issueSources.providerBadge.gitlab");
  }
  if (trackerKind === "multica") {
    return t("settings.issueSources.providerBadge.multica");
  }
  return t("settings.issueSources.providerBadge.github");
}

function providerName(trackerKind: string, t: (key: string) => string): string {
  if (trackerKind === "gitlab") {
    return t("settings.issueSources.providerName.gitlab");
  }
  if (trackerKind === "multica") {
    return t("settings.issueSources.providerName.multica");
  }
  return t("settings.issueSources.providerName.github");
}

function authStatusLabel(status: string, t: (key: string) => string): string {
  switch (status) {
    case "ready":
      return t("settings.issueSources.authStatus.ready");
    case "invalid":
      return t("settings.issueSources.authStatus.invalid");
    case "expired":
      return t("settings.issueSources.authStatus.expired");
    case "unreachable":
      return t("settings.issueSources.authStatus.unreachable");
    default:
      return t("settings.issueSources.authStatus.unconfigured");
  }
}
