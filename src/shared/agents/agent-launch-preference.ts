import type { LastUsedAgentLaunchPreference } from "../commands/agent-launch-preference-commands";

export interface AgentLaunchModelCandidate {
  modelId: string;
  isDefault?: boolean | null;
}

export interface ResolveInitialAgentModelSelectionArgs<
  TModel extends AgentLaunchModelCandidate,
> {
  agentProfileId: number | null;
  models: readonly TModel[];
  remembered: LastUsedAgentLaunchPreference | null | undefined;
}

export interface ResolveRefreshedAgentModelSelectionArgs<
  TModel extends AgentLaunchModelCandidate,
> {
  models: readonly TModel[];
  currentModelId: string | null;
  isRememberedHit: boolean;
}

export interface ResolveAgentModelCatalogSelectionArgs<
  TModel extends AgentLaunchModelCandidate,
> {
  agentProfileId: number | null;
  models: readonly TModel[];
  forceRefresh: boolean;
  currentModelId: string | null;
  isRememberedHit: boolean;
  remembered: LastUsedAgentLaunchPreference | null | undefined;
}

export interface InitialAgentModelSelectionResult {
  selectedModelId: string | null;
  isRememberedHit: boolean;
}

/** 从模型列表派生默认 modelId（isDefault 优先，否则取首个）；列表为空返回 null。 */
export function deriveDefaultModelId(
  models: readonly AgentLaunchModelCandidate[],
): string | null {
  const defaultModel = models.find((model) => model.isDefault === true);
  return defaultModel?.modelId ?? models[0]?.modelId ?? null;
}

/** 按「全局记住 Agent → 回退偏好 Agent → 列表首项」解析默认选中 Profile。 */
export function resolveRememberedInitialProfileId(
  profiles: readonly { id: number }[],
  rememberedProfileId: number | null | undefined,
  fallbackProfileId?: number | null,
): number | null {
  if (
    rememberedProfileId != null &&
    profiles.some((profile) => profile.id === rememberedProfileId)
  ) {
    return rememberedProfileId;
  }
  if (
    fallbackProfileId != null &&
    profiles.some((profile) => profile.id === fallbackProfileId)
  ) {
    return fallbackProfileId;
  }
  return profiles[0]?.id ?? null;
}

/**
 * 解析启动期默认模型：仅当选定 Agent 与全局记住匹配且模型仍存在于当前目录时命中，
 * 否则静默回退到该 Agent 的默认模型（不保留过期模型覆写标记）。
 */
export function resolveInitialAgentModelSelection<
  TModel extends AgentLaunchModelCandidate,
>({
  agentProfileId,
  models,
  remembered,
}: ResolveInitialAgentModelSelectionArgs<TModel>): InitialAgentModelSelectionResult {
  const trimmedModelId = remembered?.modelId?.trim() ?? "";
  if (
    agentProfileId != null &&
    remembered?.agentProfileId === agentProfileId &&
    trimmedModelId.length > 0 &&
    models.some((model) => model.modelId === trimmedModelId)
  ) {
    return {
      selectedModelId: trimmedModelId,
      isRememberedHit: true,
    };
  }
  return {
    selectedModelId: deriveDefaultModelId(models),
    isRememberedHit: false,
  };
}

/**
 * 解析刷新模型目录后的选中结果：仅当此前命中全局记住模型且该模型仍存在于
 * 最新目录时保留该模型与命中标记，否则静默回退到当前目录默认模型。
 */
export function resolveRefreshedAgentModelSelection<
  TModel extends AgentLaunchModelCandidate,
>({
  models,
  currentModelId,
  isRememberedHit,
}: ResolveRefreshedAgentModelSelectionArgs<TModel>): InitialAgentModelSelectionResult {
  const trimmedCurrentModelId = currentModelId?.trim() ?? "";
  if (
    isRememberedHit &&
    trimmedCurrentModelId.length > 0 &&
    models.some((model) => model.modelId === trimmedCurrentModelId)
  ) {
    return {
      selectedModelId: trimmedCurrentModelId,
      isRememberedHit: true,
    };
  }
  return {
    selectedModelId: deriveDefaultModelId(models),
    isRememberedHit: false,
  };
}

/**
 * 统一解析模型目录加载（初次加载或手动刷新）后的选中模型与记住命中状态。
 */
export function resolveAgentModelCatalogSelection<
  TModel extends AgentLaunchModelCandidate,
>({
  agentProfileId,
  models,
  forceRefresh,
  currentModelId,
  isRememberedHit,
  remembered,
}: ResolveAgentModelCatalogSelectionArgs<TModel>): InitialAgentModelSelectionResult {
  if (forceRefresh) {
    return resolveRefreshedAgentModelSelection({
      models,
      currentModelId,
      isRememberedHit,
    });
  }
  return resolveInitialAgentModelSelection({
    agentProfileId,
    models,
    remembered,
  });
}
