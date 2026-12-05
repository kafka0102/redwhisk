import {
  saveAgentDisplayOrder,
  type AgentProfileRecord,
} from "./settings-commands";
import { isAgentProfileTypeVisible } from "../../shared/agents/agent-profile-visibility";

// 编辑已有行时保留原显示顺序；新出现的行接在当前 scope 列表最后。
export function placeSavedAgentProfile(
  currentProfiles: readonly AgentProfileRecord[],
  savedProfile: AgentProfileRecord,
): AgentProfileRecord[] {
  const remaining = currentProfiles.filter(
    (profile) => profile.id !== savedProfile.id,
  );
  const existing = currentProfiles.find(
    (profile) => profile.id === savedProfile.id,
  );
  if (existing) {
    return [
      ...remaining,
      { ...savedProfile, displayOrder: existing.displayOrder },
    ];
  }
  const nextOrder =
    remaining.reduce(
      (maxOrder, profile) => Math.max(maxOrder, profile.displayOrder),
      0,
    ) + 1;
  return [...remaining, { ...savedProfile, displayOrder: nextOrder }];
}

export async function persistAgentDisplayOrder(
  projectProfiles: readonly AgentProfileRecord[],
  globalProfiles: readonly AgentProfileRecord[],
  orderedIds: readonly number[],
  onChange: (next: {
    projectProfiles: AgentProfileRecord[];
    globalProfiles: AgentProfileRecord[];
  }) => void,
): Promise<void> {
  const previous = {
    projectProfiles: [...projectProfiles],
    globalProfiles: [...globalProfiles],
  };
  onChange({
    projectProfiles: applyAgentDisplayOrder(projectProfiles, orderedIds),
    globalProfiles: applyAgentDisplayOrder(globalProfiles, orderedIds),
  });
  try {
    await saveAgentDisplayOrder({ profileIds: [...orderedIds] });
  } catch (error) {
    onChange(previous);
    throw error;
  }
}

export function applyAgentDisplayOrder(
  profiles: readonly AgentProfileRecord[],
  orderedIds: readonly number[],
): AgentProfileRecord[] {
  const rank = new Map(orderedIds.map((id, index) => [id, index]));
  return profiles.map((profile) => {
    const nextOrder = rank.get(profile.id);
    return nextOrder === undefined
      ? profile
      : { ...profile, displayOrder: nextOrder };
  });
}

// 可见行只在原可见槽位间重排；隐藏行保留完整顺序中的相对位置。
export function mergeVisibleAgentOrderIntoAllProfiles(
  profiles: readonly AgentProfileRecord[],
  orderedVisibleIds: readonly number[],
): number[] {
  const visibleIds = new Set(
    profiles
      .filter((profile) => isAgentProfileTypeVisible(profile.agentType))
      .map((profile) => profile.id),
  );
  const nextVisibleIds = orderedVisibleIds.filter((id) => visibleIds.has(id));
  let visibleIndex = 0;

  return profiles.map((profile) => {
    if (!visibleIds.has(profile.id)) {
      return profile.id;
    }
    const nextId = nextVisibleIds[visibleIndex];
    visibleIndex += 1;
    return nextId ?? profile.id;
  });
}

// 过滤态下子集重排：仅在子集占用的槽位内替换顺序，其他 scope 与隐藏行保持原槽位不变。
export function mergeSubsetAgentOrderIntoAllProfiles(
  allProfiles: readonly AgentProfileRecord[],
  orderedSubsetIds: readonly number[],
): number[] {
  const subsetIdSet = new Set(orderedSubsetIds);
  let subsetIndex = 0;

  return allProfiles.map((profile) => {
    if (!subsetIdSet.has(profile.id)) {
      return profile.id;
    }
    const nextId = orderedSubsetIds[subsetIndex];
    subsetIndex += 1;
    return nextId ?? profile.id;
  });
}
