import {
  useCallback,
  useMemo,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";

import type { AgentProfileRecord } from "../../../shared/commands/agent-profile-commands";
import type { ToolPermission } from "../../../shared/commands/agent-team-commands";
import type { ListAgentModelsResult } from "../../../shared/commands/standalone-agent-session-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import {
  cloneDraftMember,
  createNewDraftMember,
  cycleMemberSkillLists,
  pickDefaultAgentModelId,
  reorderMembersList,
  type TeamDraft,
  type TeamDraftMember,
} from "./team-draft-utils";
import type { ProfileModelsCacheEntry } from "../../../shared/agent-models/use-agent-profile-models-cache";

interface UseTeamMemberDraftOptions {
  draft: TeamDraft | null;
  setDraft: Dispatch<SetStateAction<TeamDraft | null>>;
  visibleProfiles: readonly AgentProfileRecord[];
  getCachedEntry: (
    profileId: number | null,
  ) => ProfileModelsCacheEntry | undefined;
  ensureProfileModels: (
    profileId: number,
    forceRefresh?: boolean,
  ) => Promise<ListAgentModelsResult | null>;
  detailSessionEpochRef: RefObject<number>;
  isMountedRef: RefObject<boolean>;
}

export function useTeamMemberDraft({
  draft,
  setDraft,
  visibleProfiles,
  getCachedEntry,
  ensureProfileModels,
  detailSessionEpochRef,
  isMountedRef,
}: UseTeamMemberDraftOptions) {
  const { t } = useI18n();
  const [selectedMemberKey, setSelectedMemberKey] = useState<string | null>(
    null,
  );

  const selectedMember = useMemo(() => {
    if (!draft || draft.members.length === 0) return null;
    return draft.members.find((m) => m.clientKey === selectedMemberKey)!;
  }, [draft, selectedMemberKey]);

  const updateMember = useCallback(
    (
      memberKey: string,
      updater: (member: TeamDraftMember) => TeamDraftMember,
    ) => {
      setDraft((prev) =>
        prev
          ? {
              ...prev,
              members: prev.members.map((m) =>
                m.clientKey === memberKey ? updater(m) : m,
              ),
            }
          : null,
      );
    },
    [setDraft],
  );

  const addMember = useCallback(() => {
    const defaultProfile = visibleProfiles[0];
    const cached = defaultProfile
      ? getCachedEntry(defaultProfile.id)
      : undefined;
    const prefilledModel =
      cached?.status === "ready" && cached.result
        ? pickDefaultAgentModelId(cached.result.models)
        : null;
    const newMember = createNewDraftMember(
      t("studio.teams.defaultMemberName"),
      defaultProfile ? defaultProfile.id : null,
      prefilledModel,
    );
    setDraft((prev) => ({
      ...prev!,
      members: [...prev!.members, newMember],
    }));
    setSelectedMemberKey(newMember.clientKey);
  }, [getCachedEntry, setDraft, t, visibleProfiles]);

  const cloneMember = useCallback(
    (memberKey: string) => {
      const source = draft!.members.find((m) => m.clientKey === memberKey)!;
      const cloned = cloneDraftMember(source, t("studio.teams.copySuffix"));
      setDraft((prev) => ({
        ...prev!,
        members: [...prev!.members, cloned],
      }));
      setSelectedMemberKey(cloned.clientKey);
    },
    [draft, setDraft, t],
  );

  const moveMember = useCallback(
    (index: number, direction: -1 | 1) => {
      setDraft((prev) => ({
        ...prev!,
        members: reorderMembersList(prev!.members, index, direction),
      }));
    },
    [setDraft],
  );

  const removeMemberFromDraft = useCallback(
    (memberKey: string) => {
      setDraft((prev) => {
        const current = prev!;
        const nextMembers = current.members.filter(
          (m) => m.clientKey !== memberKey,
        );
        setSelectedMemberKey(nextMembers[0] ? nextMembers[0].clientKey : null);
        return {
          ...current,
          leaderClientKey:
            current.leaderClientKey === memberKey
              ? null
              : current.leaderClientKey,
          members: nextMembers,
        };
      });
    },
    [setDraft],
  );

  const changeMemberAgentProfile = useCallback(
    (memberKey: string, nextProfileId: number | null) => {
      const cached = getCachedEntry(nextProfileId);
      const immediateModel =
        cached?.status === "ready" && cached.result
          ? pickDefaultAgentModelId(cached.result.models)
          : null;

      updateMember(memberKey, (member) => ({
        ...member,
        agentProfileId: nextProfileId,
        defaultModel: immediateModel,
      }));

      if (nextProfileId !== null && cached?.status !== "ready") {
        const requestEpoch = detailSessionEpochRef.current;
        void ensureProfileModels(nextProfileId, false).then((result) => {
          if (
            !isMountedRef.current ||
            detailSessionEpochRef.current !== requestEpoch
          ) {
            return;
          }
          if (!result) return;
          const autoModel = pickDefaultAgentModelId(result.models);
          if (!autoModel) return;
          updateMember(memberKey, (member) =>
            member.agentProfileId === nextProfileId &&
            member.defaultModel === null
              ? { ...member, defaultModel: autoModel }
              : member,
          );
        });
      }
    },
    [
      detailSessionEpochRef,
      ensureProfileModels,
      getCachedEntry,
      isMountedRef,
      updateMember,
    ],
  );

  const setMemberPermission = useCallback(
    (memberKey: string, toolPermission: ToolPermission) => {
      updateMember(memberKey, (member) => ({ ...member, toolPermission }));
    },
    [updateMember],
  );

  const cycleMemberSkill = useCallback(
    (memberKey: string, skillId: number) => {
      updateMember(memberKey, (member) => ({
        ...member,
        ...cycleMemberSkillLists(
          member.requiredSkillIds,
          member.availableSkillIds,
          skillId,
        ),
      }));
    },
    [updateMember],
  );

  return {
    selectedMemberKey,
    setSelectedMemberKey,
    selectedMember,
    updateMember,
    addMember,
    cloneMember,
    moveMember,
    removeMemberFromDraft,
    changeMemberAgentProfile,
    setMemberPermission,
    cycleMemberSkill,
  };
}
