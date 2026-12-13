import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  listSavedAgentSkills,
  type SavedAgentSkillRecord,
} from "../../../shared/agent-skills/managed-skill-commands";
import { filterVisibleAgentProfiles } from "../../../shared/agents/agent-profile-visibility";
import type { AgentProfileRecord } from "../../../shared/commands/agent-profile-commands";
import {
  deleteAgentTeam,
  duplicateAgentTeam,
  listAgentTeams,
  saveAgentTeam,
  setDefaultAgentTeam,
  type AgentTeamRecord,
} from "../../../shared/commands/agent-team-commands";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import { listAgentProfiles } from "../../../shared/commands/standalone-agent-session-commands";
import {
  listWorkflowDefinitions,
  type WorkflowDefinitionRecord,
} from "../../../shared/commands/workflow-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import { toast } from "../../../shared/toast";
import type { StudioTeamTarget } from "../studio-types";
import {
  serializeTeamDraft,
  teamDraftToSaveInput,
  teamRecordToDraft,
  validateTeamDraftErrorKey,
  type TeamDraft,
} from "./team-draft-utils";
import { useTeamMemberDraft } from "./use-team-member-draft";
import { useTeamProfileModels } from "./use-team-profile-models";

export type TeamViewMode = "list" | "detail";
export type TeamDetailTab = "overview" | "members";

interface UseStudioTeamsOptions {
  pendingTarget?: StudioTeamTarget | null;
  onConsumePendingTarget?: () => void;
}

async function fetchTeamsCatalog() {
  const [teamsResult, profilesRes, skillsRes, workflowsRes] = await Promise.all(
    [
      listAgentTeams(),
      listAgentProfiles({ scope: "global", projectId: null }).catch(() => ({
        profiles: [],
      })),
      listSavedAgentSkills({ scope: "global", projectId: null }).catch(() => ({
        skills: [],
      })),
      listWorkflowDefinitions().catch(() => ({ workflows: [] })),
    ],
  );
  return {
    teams: teamsResult.teams,
    visibleProfiles: filterVisibleAgentProfiles(profilesRes.profiles),
    skills: skillsRes.skills,
    workflows: workflowsRes.workflows,
  };
}

export function useStudioTeams({
  pendingTarget = null,
  onConsumePendingTarget,
}: UseStudioTeamsOptions = {}) {
  const { t } = useI18n();
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [loadErrorMessage, setLoadErrorMessage] = useState<string | null>(null);
  const [actionErrorMessage, setActionErrorMessage] = useState<string | null>(
    null,
  );
  const [teams, setTeams] = useState<AgentTeamRecord[]>([]);
  const [visibleProfiles, setVisibleProfiles] = useState<AgentProfileRecord[]>(
    [],
  );
  const [skills, setSkills] = useState<SavedAgentSkillRecord[]>([]);
  const [workflows, setWorkflows] = useState<WorkflowDefinitionRecord[]>([]);
  const [viewMode, setViewMode] = useState<TeamViewMode>("list");
  const [detailTab, setDetailTab] = useState<TeamDetailTab>("overview");
  const [selectedTeamId, setSelectedTeamId] = useState<number | null>(null);
  const [draft, setDraft] = useState<TeamDraft | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isMutating, setIsMutating] = useState(false);

  const lastConsumedNonceRef = useRef<number | null>(null);
  const detailSessionEpochRef = useRef(0);
  const isMountedRef = useRef(true);
  const { modelsByProfileId, ensureProfileModels, getCachedEntry } =
    useTeamProfileModels();

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      detailSessionEpochRef.current += 1;
    };
  }, []);

  const memberDraft = useTeamMemberDraft({
    draft,
    setDraft,
    visibleProfiles,
    getCachedEntry,
    ensureProfileModels,
    detailSessionEpochRef,
    isMountedRef,
  });

  const { setSelectedMemberKey, selectedMember } = memberDraft;

  const enterTeamDetail = useCallback(
    (team: AgentTeamRecord, targetTab: TeamDetailTab, memberId?: number) => {
      detailSessionEpochRef.current += 1;
      const nextDraft = teamRecordToDraft(team);
      setSelectedTeamId(team.id);
      setDraft(nextDraft);
      setViewMode("detail");
      setDetailTab(targetTab);
      setActionErrorMessage(null);
      const targetMember =
        (memberId !== undefined
          ? nextDraft.members.find((m) => m.id === memberId)
          : undefined) ?? nextDraft.members[0];
      setSelectedMemberKey(targetMember ? targetMember.clientKey : null);
    },
    [setSelectedMemberKey],
  );

  const applyLoadedCatalog = useCallback(
    (catalog: Awaited<ReturnType<typeof fetchTeamsCatalog>>) => {
      setTeams(catalog.teams);
      setVisibleProfiles(catalog.visibleProfiles);
      setSkills(catalog.skills);
      setWorkflows(catalog.workflows);
      setLoadErrorMessage(null);
      setLoadState("ready");
    },
    [],
  );

  const loadData = useCallback(async () => {
    setLoadState("loading");
    setLoadErrorMessage(null);
    try {
      const catalog = await fetchTeamsCatalog();
      applyLoadedCatalog(catalog);
    } catch (error: unknown) {
      setLoadErrorMessage(getCommandErrorMessage(error, t));
      setLoadState("error");
    }
  }, [applyLoadedCatalog, t]);

  useEffect(() => {
    let cancelled = false;
    void fetchTeamsCatalog()
      .then((catalog) => {
        if (cancelled) return;
        applyLoadedCatalog(catalog);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoadErrorMessage(getCommandErrorMessage(error, t));
        setLoadState("error");
      });
    return () => {
      cancelled = true;
    };
  }, [applyLoadedCatalog, t]);

  useEffect(() => {
    if (loadState !== "ready" || !pendingTarget) return;
    if (lastConsumedNonceRef.current === pendingTarget.nonce) return;
    const timer = window.setTimeout(() => {
      lastConsumedNonceRef.current = pendingTarget.nonce;
      const targetTeam = teams.find((team) => team.id === pendingTarget.teamId);
      if (targetTeam) {
        const nextTab: TeamDetailTab =
          pendingTarget.memberId !== undefined ? "members" : "overview";
        enterTeamDetail(targetTeam, nextTab, pendingTarget.memberId);
      }
      onConsumePendingTarget?.();
    }, 0);
    return () => {
      window.clearTimeout(timer);
    };
  }, [
    enterTeamDetail,
    loadState,
    onConsumePendingTarget,
    pendingTarget,
    teams,
  ]);

  useEffect(() => {
    if (
      viewMode !== "detail" ||
      detailTab !== "members" ||
      selectedMember?.agentProfileId == null
    ) {
      return;
    }
    void ensureProfileModels(selectedMember.agentProfileId, false);
  }, [
    detailTab,
    ensureProfileModels,
    selectedMember?.agentProfileId,
    viewMode,
  ]);

  const savedTeam = useMemo(
    () => teams.find((team) => team.id === selectedTeamId) ?? null,
    [selectedTeamId, teams],
  );

  const isDirty = useMemo(() => {
    if (!draft || !savedTeam) return false;
    return (
      serializeTeamDraft(draft) !==
      serializeTeamDraft(teamRecordToDraft(savedTeam))
    );
  }, [draft, savedTeam]);

  const openTeamDetail = useCallback(
    (teamId: number) => {
      const target = teams.find((team) => team.id === teamId);
      if (target) enterTeamDetail(target, "overview");
    },
    [enterTeamDetail, teams],
  );

  const backToList = useCallback(() => {
    detailSessionEpochRef.current += 1;
    setViewMode("list");
    setDraft(null);
    setActionErrorMessage(null);
  }, []);

  const createTeam = useCallback(
    async (name: string, description: string): Promise<AgentTeamRecord> => {
      const saved = await saveAgentTeam({
        name: name.trim(),
        description,
        enableLeader: false,
        maxDispatchRounds: 6,
        members: [],
      });
      setTeams((prev) => [...prev, saved]);
      enterTeamDetail(saved, "overview");
      toast.success(t("studio.teams.createSuccess"));
      return saved;
    },
    [enterTeamDetail, t],
  );

  const runGuardedAction = useCallback(
    async (
      setPending: (pending: boolean) => void,
      action: (requestEpoch: number) => Promise<void>,
    ) => {
      const requestEpoch = detailSessionEpochRef.current;
      setPending(true);
      setActionErrorMessage(null);
      try {
        await action(requestEpoch);
      } catch (error: unknown) {
        if (
          isMountedRef.current &&
          detailSessionEpochRef.current === requestEpoch
        ) {
          setActionErrorMessage(getCommandErrorMessage(error, t));
        }
      } finally {
        if (isMountedRef.current) {
          setPending(false);
        }
      }
    },
    [t],
  );

  const saveCurrentTeam = useCallback(async () => {
    const activeDraft = draft!;
    setActionErrorMessage(null);
    const validationKey = validateTeamDraftErrorKey(activeDraft);
    if (validationKey) {
      setActionErrorMessage(t(validationKey));
      return;
    }

    const activeMemberIndex = selectedMember
      ? activeDraft.members.findIndex(
          (m) => m.clientKey === selectedMember.clientKey,
        )
      : -1;
    await runGuardedAction(setIsSaving, async (requestEpoch) => {
      const saved = await saveAgentTeam(teamDraftToSaveInput(activeDraft));
      if (!isMountedRef.current) return;
      setTeams((prev) =>
        prev.map((team) => (team.id === saved.id ? saved : team)),
      );
      if (detailSessionEpochRef.current !== requestEpoch) return;
      const nextDraft = teamRecordToDraft(saved);
      setDraft(nextDraft);
      const preserved =
        activeMemberIndex >= 0
          ? nextDraft.members[activeMemberIndex]
          : nextDraft.members[0];
      setSelectedMemberKey(preserved ? preserved.clientKey : null);
      toast.success(t("studio.teams.saveSuccess"));
    });
  }, [draft, runGuardedAction, selectedMember, setSelectedMemberKey, t]);

  const duplicateTeam = useCallback(
    (teamId: number) =>
      runGuardedAction(setIsMutating, async (requestEpoch) => {
        const duplicated = await duplicateAgentTeam({ id: teamId });
        if (!isMountedRef.current) return;
        setTeams((prev) => [...prev, duplicated]);
        if (detailSessionEpochRef.current !== requestEpoch) return;
        enterTeamDetail(duplicated, "overview");
        toast.success(t("studio.teams.duplicateSuccess"));
      }),
    [enterTeamDetail, runGuardedAction, t],
  );

  const setDefaultTeam = useCallback(
    (teamId: number) =>
      runGuardedAction(setIsMutating, async (requestEpoch) => {
        const updated = await setDefaultAgentTeam({ id: teamId });
        if (!isMountedRef.current) return;
        setTeams((prev) =>
          prev.map((team) =>
            team.id === updated.id ? updated : { ...team, isDefault: false },
          ),
        );
        if (detailSessionEpochRef.current !== requestEpoch) return;
        setDraft((prev) => (prev ? { ...prev, isDefault: true } : null));
        toast.success(t("studio.teams.setDefaultSuccess"));
      }),
    [runGuardedAction, t],
  );

  const confirmDeleteTeam = useCallback(
    async (teamId: number) => {
      await deleteAgentTeam({ id: teamId });
      toast.success(t("studio.teams.deleteSuccess"));
      if (selectedTeamId === teamId) {
        detailSessionEpochRef.current += 1;
        setViewMode("list");
        setDraft(null);
        setSelectedTeamId(null);
      }
      await loadData();
    },
    [loadData, selectedTeamId, t],
  );

  const updateDraftField = useCallback(
    (updater: (current: TeamDraft) => TeamDraft) => {
      setDraft((prev) => (prev ? updater(prev) : null));
    },
    [],
  );

  return {
    loadState,
    loadErrorMessage,
    actionErrorMessage,
    teams,
    visibleProfiles,
    skills,
    workflows,
    viewMode,
    detailTab,
    setDetailTab,
    draft,
    isDirty,
    isSaving,
    isMutating,
    modelsByProfileId,
    reload: loadData,
    openTeamDetail,
    backToList,
    createTeam,
    saveCurrentTeam,
    duplicateTeam,
    setDefaultTeam,
    confirmDeleteTeam,
    updateDraftField,
    refreshProfileModels: (profileId: number) =>
      ensureProfileModels(profileId, true),
    ...memberDraft,
  };
}
