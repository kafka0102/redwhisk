import { useCallback, useEffect, useMemo, useState } from "react";

import { getDisplayModeDefaults } from "../../../shared/agents/agent-display-mode";
import {
  applyAgentDisplayOrder,
  mergeVisibleAgentOrderIntoAllProfiles,
  placeSavedAgentProfile,
} from "../../../shared/agents/agent-profile-order";
import { filterVisibleAgentProfiles } from "../../../shared/agents/agent-profile-visibility";
import type { AgentType } from "../../../shared/agents/agent-type";
import {
  deleteAgentProfile,
  listAgentProfiles,
  previewAgentCommandArgs,
  saveAgentDisplayOrder,
  saveAgentProfile,
  type AgentDisplayMode,
  type AgentProfileRecord,
  type SaveAgentProfileInput,
} from "../../../shared/commands/agent-profile-commands";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import {
  discoverLocalAgentClis,
  type AgentProfileProbeStatus,
  type DiscoveredLocalAgentCli,
} from "../../../shared/commands/studio-agent-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import { toast } from "../../../shared/toast";
import { useStudioAgentModels } from "./use-studio-agent-models";
import { useStudioAgentTuiHooks } from "./use-studio-agent-tui-hooks";

const EMPTY_ARGS_MAP = new Map<number, string[]>();

function buildUpdatePayload(
  profile: AgentProfileRecord,
  patch: Partial<
    Pick<
      SaveAgentProfileInput,
      "name" | "agentType" | "command" | "displayMode" | "enabled"
    >
  >,
): SaveAgentProfileInput {
  return {
    id: profile.id,
    name: patch.name ?? profile.name,
    agentType: patch.agentType ?? profile.agentType,
    command: patch.command ?? profile.command,
    scope: "global",
    projectId: null,
    mode: profile.mode,
    dangerous: profile.dangerous,
    defaultSkill: profile.defaultSkill,
    promptTemplate: profile.promptTemplate,
    displayMode: patch.displayMode ?? profile.displayMode,
    enabled: patch.enabled ?? profile.enabled,
  };
}

function sortByDisplayOrder(
  profiles: readonly AgentProfileRecord[],
): AgentProfileRecord[] {
  return [...profiles].sort((a, b) => a.displayOrder - b.displayOrder);
}

export function useStudioAgents() {
  const { t } = useI18n();
  const [allProfiles, setAllProfiles] = useState<AgentProfileRecord[]>([]);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [loadErrorMessage, setLoadErrorMessage] = useState<string | null>(null);
  const [selectedProfileId, setSelectedProfileId] = useState<number | null>(
    null,
  );
  const [probeStatusesById, setProbeStatusesById] = useState<
    Map<number, AgentProfileProbeStatus>
  >(() => new Map());
  const [probeLoaded, setProbeLoaded] = useState(false);
  const [isRefreshingProbe, setIsRefreshingProbe] = useState(false);
  const [unconfiguredClis, setUnconfiguredClis] = useState<
    DiscoveredLocalAgentCli[]
  >([]);
  const [rawArgsByProfileId, setRawArgsByProfileId] = useState<
    Map<number, string[]>
  >(() => new Map());

  const visibleProfiles = useMemo(
    () => filterVisibleAgentProfiles(allProfiles),
    [allProfiles],
  );

  const selectedProfile = useMemo(
    () =>
      visibleProfiles.find((profile) => profile.id === selectedProfileId) ??
      visibleProfiles[0] ??
      null,
    [selectedProfileId, visibleProfiles],
  );

  const { modelsState, reprobeModels } = useStudioAgentModels(
    selectedProfile?.id ?? null,
  );
  const tuiHooks = useStudioAgentTuiHooks();

  const applyDiscoveryResponse = useCallback(
    (response: Awaited<ReturnType<typeof discoverLocalAgentClis>>) => {
      setProbeStatusesById(
        new Map(
          response.profileStatuses.map((status) => [status.profileId, status]),
        ),
      );
      setUnconfiguredClis(response.unconfiguredClis);
      setProbeLoaded(true);
    },
    [],
  );

  const refreshDiscovery = useCallback(
    async (notifyUser = false) => {
      setIsRefreshingProbe(true);
      try {
        const response = await discoverLocalAgentClis();
        applyDiscoveryResponse(response);
        if (notifyUser) {
          toast.success(t("studio.agents.refreshProbeSuccess"));
        }
      } catch (error: unknown) {
        if (notifyUser) {
          toast.error(getCommandErrorMessage(error, t));
        }
      } finally {
        setIsRefreshingProbe(false);
      }
    },
    [applyDiscoveryResponse, t],
  );

  useEffect(() => {
    let cancelled = false;
    void listAgentProfiles({ scope: "global", projectId: null })
      .then((response) => {
        if (cancelled) return;
        setAllProfiles(response.profiles);
        const firstVisible = filterVisibleAgentProfiles(response.profiles)[0];
        setSelectedProfileId((current) => current ?? firstVisible?.id ?? null);
        setLoadErrorMessage(null);
        setLoadState("ready");
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setAllProfiles([]);
        setLoadErrorMessage(getCommandErrorMessage(error, t));
        setLoadState("error");
      });

    void discoverLocalAgentClis()
      .then((response) => {
        if (cancelled) return;
        applyDiscoveryResponse(response);
      })
      .catch(() => {
        if (cancelled) return;
        setProbeLoaded(false);
      });

    return () => {
      cancelled = true;
    };
  }, [applyDiscoveryResponse, t]);

  useEffect(() => {
    if (visibleProfiles.length === 0) {
      return;
    }
    let cancelled = false;
    void Promise.all(
      visibleProfiles.map((profile) =>
        previewAgentCommandArgs({
          agentType: profile.agentType,
          command: profile.command,
          mode: profile.mode,
          dangerous: profile.dangerous,
        }).then((args) => [profile.id, args] as const),
      ),
    )
      .then((entries) => {
        if (cancelled) return;
        setRawArgsByProfileId(new Map(entries));
      })
      .catch(() => {
        if (cancelled) return;
        setRawArgsByProfileId(new Map());
      });

    return () => {
      cancelled = true;
    };
  }, [visibleProfiles]);

  const argsByProfileId =
    visibleProfiles.length === 0 ? EMPTY_ARGS_MAP : rawArgsByProfileId;

  const moveProfile = useCallback(
    async (profileId: number, direction: -1 | 1) => {
      const index = visibleProfiles.findIndex((p) => p.id === profileId);
      const targetIndex = index + direction;
      if (
        index < 0 ||
        targetIndex < 0 ||
        targetIndex >= visibleProfiles.length
      ) {
        return;
      }
      const nextVisibleIds = visibleProfiles.map((p) => p.id);
      const [moved] = nextVisibleIds.splice(index, 1);
      nextVisibleIds.splice(targetIndex, 0, moved);

      const fullOrderedIds = mergeVisibleAgentOrderIntoAllProfiles(
        allProfiles,
        nextVisibleIds,
      );
      const previous = allProfiles;
      setAllProfiles(
        sortByDisplayOrder(applyAgentDisplayOrder(allProfiles, fullOrderedIds)),
      );

      try {
        await saveAgentDisplayOrder({ profileIds: fullOrderedIds });
      } catch {
        setAllProfiles(previous);
        toast.error(t("studio.agents.orderSaveFailed"));
      }
    },
    [allProfiles, t, visibleProfiles],
  );

  const toggleProfileEnabled = useCallback(
    async (profile: AgentProfileRecord) => {
      try {
        const saved = await saveAgentProfile(
          buildUpdatePayload(profile, { enabled: !profile.enabled }),
        );
        setAllProfiles((current) =>
          sortByDisplayOrder(placeSavedAgentProfile(current, saved)),
        );
      } catch (error: unknown) {
        toast.error(getCommandErrorMessage(error, t));
      }
    },
    [t],
  );

  const changeDisplayMode = useCallback(
    async (profile: AgentProfileRecord, displayMode: AgentDisplayMode) => {
      if (profile.displayMode === displayMode) return;
      try {
        const saved = await saveAgentProfile(
          buildUpdatePayload(profile, { displayMode }),
        );
        setAllProfiles((current) =>
          sortByDisplayOrder(placeSavedAgentProfile(current, saved)),
        );
      } catch (error: unknown) {
        toast.error(getCommandErrorMessage(error, t));
      }
    },
    [t],
  );

  const saveProfileDetails = useCallback(
    async (
      profile: AgentProfileRecord,
      draft: { name: string; agentType: AgentType; command: string },
    ): Promise<AgentProfileRecord> => {
      const saved = await saveAgentProfile(
        buildUpdatePayload(profile, {
          name: draft.name.trim(),
          agentType: draft.agentType,
          command: draft.command.trim(),
        }),
      );
      setAllProfiles((current) =>
        sortByDisplayOrder(placeSavedAgentProfile(current, saved)),
      );
      void refreshDiscovery(false);
      void reprobeModels(saved.id);
      return saved;
    },
    [refreshDiscovery, reprobeModels],
  );

  const createGlobalProfile = useCallback(
    async (input: {
      agentType: AgentType;
      name: string;
      command: string;
      displayMode: AgentDisplayMode;
    }): Promise<AgentProfileRecord> => {
      const saved = await saveAgentProfile({
        name: input.name.trim(),
        agentType: input.agentType,
        command: input.command.trim(),
        scope: "global",
        projectId: null,
        mode: "full-access",
        dangerous: true,
        defaultSkill: "",
        promptTemplate: "",
        displayMode: input.displayMode,
        enabled: true,
      });
      setAllProfiles((current) =>
        sortByDisplayOrder(placeSavedAgentProfile(current, saved)),
      );
      setSelectedProfileId(saved.id);
      await refreshDiscovery(false);
      return saved;
    },
    [refreshDiscovery],
  );

  const addDiscoveredCli = useCallback(
    async (cli: DiscoveredLocalAgentCli) => {
      try {
        await createGlobalProfile({
          name: cli.displayName,
          agentType: cli.agentType,
          command: cli.command,
          displayMode: getDisplayModeDefaults(cli.agentType).defaultMode,
        });
      } catch (error: unknown) {
        toast.error(getCommandErrorMessage(error, t));
      }
    },
    [createGlobalProfile, t],
  );

  const deleteProfile = useCallback(
    async (profileId: number) => {
      await deleteAgentProfile({ id: profileId });
      setAllProfiles((current) => {
        const next = current.filter((item) => item.id !== profileId);
        const nextFirst = filterVisibleAgentProfiles(next)[0];
        setSelectedProfileId((currSelected) =>
          currSelected === profileId ? (nextFirst?.id ?? null) : currSelected,
        );
        return next;
      });
      toast.success(t("toast.deleteSuccess"));
      void refreshDiscovery(false);
    },
    [refreshDiscovery, t],
  );

  return {
    visibleProfiles,
    selectedProfile,
    selectedProfileId: selectedProfile?.id ?? null,
    loadState,
    loadErrorMessage,
    probeStatusesById,
    probeLoaded,
    isRefreshingProbe,
    unconfiguredClis,
    argsByProfileId,
    modelsState,
    tuiHookStatus: tuiHooks.tuiHookStatus,
    setSelectedProfileId,
    refreshDiscovery,
    moveProfile,
    toggleProfileEnabled,
    changeDisplayMode,
    saveProfileDetails,
    addDiscoveredCli,
    createProfile: createGlobalProfile,
    deleteProfile,
    reprobeModels,
    installHook: tuiHooks.installHook,
    uninstallHook: tuiHooks.uninstallHook,
    enableCodexHooks: tuiHooks.enableCodexHooks,
    recheckHooks: tuiHooks.recheckHooks,
  };
}
