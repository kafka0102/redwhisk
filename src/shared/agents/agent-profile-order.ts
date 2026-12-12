import type { AgentProfileRecord } from "../commands/agent-profile-commands";
import { isAgentProfileTypeVisible } from "./agent-profile-visibility";

// ADR-0051：列表接口已按智能体显示顺序返回。项目级与全局级按该顺序穿插，
// 不再按启用状态或 id 重排。
export function mergeAgentProfilesByDisplayOrder(
  projectProfiles: readonly AgentProfileRecord[],
  globalProfiles: readonly AgentProfileRecord[],
): AgentProfileRecord[] {
  return [...projectProfiles, ...globalProfiles].sort(
    (left, right) => left.displayOrder - right.displayOrder,
  );
}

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
