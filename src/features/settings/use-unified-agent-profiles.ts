import { useEffect, useMemo, useState } from "react";

import { getCommandErrorMessage } from "../../shared/commands/command-error";
import { useI18n } from "../../shared/i18n/i18n";
import { toast } from "../../shared/toast";
import {
  mergeSubsetAgentOrderIntoAllProfiles,
  persistAgentDisplayOrder,
  placeSavedAgentProfile,
} from "./agent-profile-order";
import { mergeAgentProfilesByDisplayOrder } from "./merge-agent-profiles-by-display-order";
import { removeProfile } from "./project-settings-list-helpers";
import {
  AGENT_PROFILE_LIMIT_PER_SCOPE,
  deleteAgentProfile,
  listAgentProfiles,
  type AgentProfileRecord,
  type AgentScope,
} from "./settings-commands";
import type { SettingsScopeFilter } from "./unified-settings-types";

export interface UnifiedConfirmFn {
  (options: {
    message: string;
    confirmVariant?: "default" | "destructive";
  }): Promise<boolean>;
}

export function useUnifiedAgentProfiles({
  selectedProjectId,
  effectiveScopeFilter,
  confirm,
}: {
  selectedProjectId: number | null;
  effectiveScopeFilter: SettingsScopeFilter;
  confirm: UnifiedConfirmFn;
}) {
  const { messages, t } = useI18n();
  const [projectProfiles, setProjectProfiles] = useState<AgentProfileRecord[]>(
    [],
  );
  const [globalProfiles, setGlobalProfiles] = useState<AgentProfileRecord[]>(
    [],
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [loadedProjectId, setLoadedProjectId] = useState<number | null>(
    selectedProjectId,
  );
  const [addForm, setAddForm] = useState<{ projectId: number | null } | null>(
    null,
  );
  const [editingProfile, setEditingProfile] = useState<{
    contextProjectId: number | null;
    profile: AgentProfileRecord;
  } | null>(null);
  const [deletingProfileId, setDeletingProfileId] = useState<number | null>(
    null,
  );

  useEffect(() => {
    let isMounted = true;
    const projectRequest =
      selectedProjectId === null
        ? Promise.resolve({ profiles: [] as AgentProfileRecord[] })
        : listAgentProfiles({ scope: "project", projectId: selectedProjectId });

    void Promise.all([
      projectRequest,
      listAgentProfiles({ scope: "global", projectId: null }),
    ])
      .then(([projectResponse, globalResponse]) => {
        if (!isMounted) return;
        setProjectProfiles(projectResponse.profiles);
        setGlobalProfiles(globalResponse.profiles);
        setErrorMessage(null);
        setLoadedProjectId(selectedProjectId);
        setLoadState("ready");
      })
      .catch((error: unknown) => {
        if (!isMounted) return;
        setProjectProfiles([]);
        setGlobalProfiles([]);
        setErrorMessage(getCommandErrorMessage(error, t));
        setLoadedProjectId(selectedProjectId);
        setLoadState("error");
      });

    return () => {
      isMounted = false;
    };
  }, [selectedProjectId, t]);

  const isCurrent = loadedProjectId === selectedProjectId;
  const currentProjectProfiles = useMemo(
    () => (isCurrent ? projectProfiles : []),
    [isCurrent, projectProfiles],
  );
  const currentGlobalProfiles = useMemo(
    () => (isCurrent ? globalProfiles : []),
    [isCurrent, globalProfiles],
  );
  const allMergedProfiles = useMemo(
    () =>
      mergeAgentProfilesByDisplayOrder(
        currentProjectProfiles,
        currentGlobalProfiles,
      ),
    [currentProjectProfiles, currentGlobalProfiles],
  );
  const filteredProfiles = useMemo(
    () =>
      effectiveScopeFilter === "all"
        ? allMergedProfiles
        : allMergedProfiles.filter(
            (item) => item.scope === effectiveScopeFilter,
          ),
    [allMergedProfiles, effectiveScopeFilter],
  );

  const hasAgentProfileCapacity =
    !isCurrent ||
    loadState !== "ready" ||
    globalProfiles.length < AGENT_PROFILE_LIMIT_PER_SCOPE ||
    (selectedProjectId !== null &&
      projectProfiles.length < AGENT_PROFILE_LIMIT_PER_SCOPE);

  const scopeProfileCounts: Record<AgentScope, number> = {
    global: currentGlobalProfiles.length,
    project: currentProjectProfiles.length,
  };

  async function handleReorderProfiles(orderedSubsetIds: number[]) {
    setErrorMessage(null);
    const fullOrderedIds = mergeSubsetAgentOrderIntoAllProfiles(
      allMergedProfiles,
      orderedSubsetIds,
    );
    try {
      await persistAgentDisplayOrder(
        currentProjectProfiles,
        currentGlobalProfiles,
        fullOrderedIds,
        ({ projectProfiles: nextProject, globalProfiles: nextGlobal }) => {
          setProjectProfiles(nextProject);
          setGlobalProfiles(nextGlobal);
        },
      );
    } catch {
      setErrorMessage(t("settings.agentOrderSaveFailed"));
    }
  }

  function handleProfileSaved(savedProfile: AgentProfileRecord) {
    setProjectProfiles((current) => {
      const remaining = removeProfile(current, savedProfile.id);
      if (savedProfile.scope !== "project") return remaining;
      return placeSavedAgentProfile(current, savedProfile);
    });
    setGlobalProfiles((current) => {
      const remaining = removeProfile(current, savedProfile.id);
      if (savedProfile.scope !== "global") return remaining;
      return placeSavedAgentProfile(current, savedProfile);
    });
    setAddForm(null);
    setEditingProfile(null);
  }

  async function handleDeleteProfile(profile: AgentProfileRecord) {
    const isConfirmed = await confirm({
      message: messages.settings.deleteConfirm(profile.name),
      confirmVariant: "destructive",
    });
    if (!isConfirmed) return;

    setErrorMessage(null);
    setDeletingProfileId(profile.id);
    try {
      await deleteAgentProfile({ id: profile.id });
      setProjectProfiles((current) => removeProfile(current, profile.id));
      setGlobalProfiles((current) => removeProfile(current, profile.id));
      setEditingProfile((current) =>
        current?.profile.id === profile.id ? null : current,
      );
      toast.success(messages.toast.deleteSuccess);
    } catch (error: unknown) {
      setErrorMessage(getCommandErrorMessage(error, t));
    } finally {
      setDeletingProfileId(null);
    }
  }

  return {
    filteredProfiles,
    profilesLoadState: isCurrent ? loadState : "loading",
    profilesErrorMessage: isCurrent ? errorMessage : null,
    hasAgentProfileCapacity,
    scopeProfileCounts,
    currentAddForm: addForm?.projectId === selectedProjectId ? addForm : null,
    currentEditingProfile:
      editingProfile?.contextProjectId === selectedProjectId
        ? editingProfile
        : null,
    deletingProfileId,
    setAddForm,
    setEditingProfile,
    handleProfileSaved,
    handleDeleteProfile,
    handleReorderProfiles,
  };
}
