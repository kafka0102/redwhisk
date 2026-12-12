import { Plus, RefreshCw } from "lucide-react";
import { useState, type ReactElement } from "react";

import { Button, Empty, EmptyTitle } from "@/components/ui";
import type { AgentProfileRecord } from "../../../shared/commands/agent-profile-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import { StudioAgentCreateDialog } from "./studio-agent-create-dialog";
import { StudioAgentDeleteDialog } from "./studio-agent-delete-dialog";
import { StudioAgentDetail } from "./studio-agent-detail";
import { StudioAgentList } from "./studio-agent-list";
import { useStudioAgents } from "./use-studio-agents";

export function StudioAgentsPanel(): ReactElement {
  const { t } = useI18n();
  const state = useStudioAgents();
  const [createOpen, setCreateOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<AgentProfileRecord | null>(
    null,
  );

  const heading = t("studio.agents.title");

  return (
    <section
      className="studio-section studio-section--agents"
      aria-label={heading}
    >
      <div className="studio-section__header">
        <h3>{heading}</h3>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={state.isRefreshingProbe}
            onClick={() => void state.refreshDiscovery(true)}
          >
            <RefreshCw className="mr-1.5 size-3.5" aria-hidden="true" />
            {t("studio.agents.refreshProbe")}
          </Button>
          <Button type="button" onClick={() => setCreateOpen(true)}>
            <Plus className="mr-1.5 size-3.5" aria-hidden="true" />
            {t("studio.agents.newAgent")}
          </Button>
        </div>
      </div>

      <div className="studio-section__body">
        {state.loadErrorMessage ? (
          <p role="alert" className="text-xs text-destructive">
            {state.loadErrorMessage}
          </p>
        ) : null}

        {state.loadState === "loading" ? (
          <p className="grid min-h-24 place-items-center text-xs text-muted-foreground">
            {t("studio.agents.loading")}
          </p>
        ) : !state.selectedProfile ? (
          <div className="studio-master-detail">
            <StudioAgentList
              profiles={state.visibleProfiles}
              selectedProfileId={state.selectedProfileId}
              probeStatusesById={state.probeStatusesById}
              probeLoaded={state.probeLoaded}
              unconfiguredClis={state.unconfiguredClis}
              onSelect={state.setSelectedProfileId}
              onMove={(id, dir) => void state.moveProfile(id, dir)}
              onToggleEnabled={(profile) =>
                void state.toggleProfileEnabled(profile)
              }
              onAddDiscoveredCli={(cli) => void state.addDiscoveredCli(cli)}
            />
            <Empty className="min-h-40 border border-border">
              <EmptyTitle>{t("studio.agents.emptyTitle")}</EmptyTitle>
            </Empty>
          </div>
        ) : (
          <div className="studio-master-detail">
            <StudioAgentList
              profiles={state.visibleProfiles}
              selectedProfileId={state.selectedProfileId}
              probeStatusesById={state.probeStatusesById}
              probeLoaded={state.probeLoaded}
              unconfiguredClis={state.unconfiguredClis}
              onSelect={state.setSelectedProfileId}
              onMove={(id, dir) => void state.moveProfile(id, dir)}
              onToggleEnabled={(profile) =>
                void state.toggleProfileEnabled(profile)
              }
              onAddDiscoveredCli={(cli) => void state.addDiscoveredCli(cli)}
            />

            <StudioAgentDetail
              key={state.selectedProfile.id}
              profile={state.selectedProfile}
              probeStatus={state.probeStatusesById.get(
                state.selectedProfile.id,
              )}
              probeLoaded={state.probeLoaded}
              launchArgs={
                state.argsByProfileId.get(state.selectedProfile.id) ?? []
              }
              modelsState={state.modelsState}
              tuiHookStatus={state.tuiHookStatus}
              onSaveDetails={state.saveProfileDetails}
              onChangeDisplayMode={(profile, mode) =>
                void state.changeDisplayMode(profile, mode)
              }
              onRequestDelete={setDeleteTarget}
              onReprobeModels={(profileId) =>
                void state.reprobeModels(profileId)
              }
              onInstallHook={(agent) => void state.installHook(agent)}
              onUninstallHook={(agent) => void state.uninstallHook(agent)}
              onEnableCodexHooks={() => void state.enableCodexHooks()}
              onRecheckHooks={() => void state.recheckHooks()}
            />
          </div>
        )}
      </div>

      <StudioAgentCreateDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreate={state.createProfile}
      />

      <StudioAgentDeleteDialog
        profile={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirmDelete={state.deleteProfile}
      />
    </section>
  );
}
