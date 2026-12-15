import type { ReactElement } from "react";

import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { useI18n } from "../../shared/i18n/i18n";
import type {
  IssueProgressMode,
  IssueSyncScope,
} from "./issue-source-commands";
import type { MulticaWorkspaceOption } from "./issue-source-multi-commands";
import {
  MULTICA_SCOPE_OPTIONS,
  PROGRESS_MODE_OPTIONS,
  syncScopeLabel,
} from "./settings-multica-source-dialog-helpers";

interface MulticaScopeFieldsProps {
  busy: boolean;
  workspaceOptions: MulticaWorkspaceOption[];
  workspaceId: string;
  remoteProjectId: string;
  syncScope: IssueSyncScope;
  syncLabel: string;
  syncStatusFilter: string;
  progressMode: IssueProgressMode;
  onWorkspaceChange: (nextId: string | null) => void;
  onProjectChange: (nextId: string | null) => void;
  onSyncScopeChange: (nextScope: IssueSyncScope) => void;
  onSyncLabelChange: (nextLabel: string) => void;
  onSyncStatusFilterChange: (nextStatus: string) => void;
  onProgressModeChange: (nextMode: IssueProgressMode) => void;
}

export function MulticaScopeMappingFields({
  busy,
  workspaceOptions,
  workspaceId,
  remoteProjectId,
  syncScope,
  syncLabel,
  syncStatusFilter,
  progressMode,
  onWorkspaceChange,
  onProjectChange,
  onSyncScopeChange,
  onSyncLabelChange,
  onSyncStatusFilterChange,
  onProgressModeChange,
}: MulticaScopeFieldsProps): ReactElement {
  const { t } = useI18n();
  const selectedWorkspace =
    workspaceOptions.find((ws) => ws.id === workspaceId) ?? null;
  const projectOptions = selectedWorkspace?.projects ?? [];

  const workspaceItems = workspaceOptions.map((ws) => ({
    value: ws.id,
    label: ws.name,
  }));
  const projectItems = projectOptions.map((proj) => ({
    value: proj.id,
    label: proj.key ? `${proj.name} (${proj.key})` : proj.name,
  }));
  const scopeItems = MULTICA_SCOPE_OPTIONS.map((option) => ({
    value: option,
    label: syncScopeLabel(option, t),
  }));
  const progressItems = PROGRESS_MODE_OPTIONS.map((option) => ({
    value: option,
    label: t(`settings.issueSource.progressModeValue.${option}`),
  }));

  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor="multica-workspace">
            {t("settings.multicaDialog.workspaceLabel")}
          </Label>
          <Select
            disabled={busy || workspaceItems.length === 0}
            items={workspaceItems}
            value={workspaceId || null}
            onValueChange={onWorkspaceChange}
          >
            <SelectTrigger
              aria-label={t("settings.multicaDialog.workspaceLabel")}
              className="w-full"
              id="multica-workspace"
            >
              <SelectValue
                placeholder={t("settings.multicaDialog.workspacePlaceholder")}
              />
            </SelectTrigger>
            <SelectContent>
              {workspaceOptions.map((ws) => (
                <SelectItem key={ws.id} value={ws.id}>
                  {ws.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor="multica-project">
            {t("settings.multicaDialog.projectLabel")}
          </Label>
          <Select
            disabled={busy || projectItems.length === 0}
            items={projectItems}
            value={remoteProjectId || null}
            onValueChange={onProjectChange}
          >
            <SelectTrigger
              aria-label={t("settings.multicaDialog.projectLabel")}
              className="w-full"
              id="multica-project"
            >
              <SelectValue
                placeholder={t("settings.multicaDialog.projectPlaceholder")}
              />
            </SelectTrigger>
            <SelectContent>
              {projectOptions.map((proj) => (
                <SelectItem key={proj.id} value={proj.id}>
                  {proj.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor="multica-sync-scope">
            {t("settings.multicaDialog.syncScopeLabel")}
          </Label>
          <Select
            disabled={busy}
            items={scopeItems}
            value={syncScope}
            onValueChange={(next) => {
              if (next) onSyncScopeChange(next as IssueSyncScope);
            }}
          >
            <SelectTrigger
              aria-label={t("settings.multicaDialog.syncScopeLabel")}
              className="w-full"
              id="multica-sync-scope"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {MULTICA_SCOPE_OPTIONS.map((option) => (
                <SelectItem key={option} value={option}>
                  {syncScopeLabel(option, t)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor="multica-progress-mode">
            {t("settings.multicaDialog.progressModeLabel")}
          </Label>
          <Select
            disabled={busy}
            items={progressItems}
            value={progressMode}
            onValueChange={(next) => {
              if (next) onProgressModeChange(next as IssueProgressMode);
            }}
          >
            <SelectTrigger
              aria-label={t("settings.multicaDialog.progressModeLabel")}
              className="w-full"
              id="multica-progress-mode"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PROGRESS_MODE_OPTIONS.map((option) => (
                <SelectItem key={option} value={option}>
                  {t(`settings.issueSource.progressModeValue.${option}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {syncScope === "label" ? (
        <div className="grid gap-1.5">
          <Label htmlFor="multica-sync-label">
            {t("settings.multicaDialog.syncLabelInputLabel")}
          </Label>
          <Input
            disabled={busy}
            id="multica-sync-label"
            value={syncLabel}
            onChange={(event) => onSyncLabelChange(event.target.value)}
          />
        </div>
      ) : null}

      {syncScope === "status" ? (
        <div className="grid gap-1.5">
          <Label htmlFor="multica-sync-status">
            {t("settings.multicaDialog.syncStatusInputLabel")}
          </Label>
          <Input
            disabled={busy}
            id="multica-sync-status"
            value={syncStatusFilter}
            onChange={(event) => onSyncStatusFilterChange(event.target.value)}
          />
        </div>
      ) : null}
    </>
  );
}

export function MulticaGuardrailsNotice(): ReactElement {
  const { t } = useI18n();
  return (
    <div className="rounded-md border border-[var(--color-border)] bg-muted/40 p-2.5 text-xs text-muted-foreground">
      <p className="mb-1 font-medium text-foreground">
        {t("settings.multicaDialog.guardrailsTitle")}
      </p>
      <ul className="grid list-disc gap-0.5 pl-4">
        <li>{t("settings.multicaDialog.guardrail1")}</li>
        <li>{t("settings.multicaDialog.guardrail2")}</li>
        <li>{t("settings.multicaDialog.guardrail3")}</li>
        <li>{t("settings.multicaDialog.guardrail4")}</li>
      </ul>
    </div>
  );
}
