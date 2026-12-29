/**
 * 推理等级（Reasoning Effort）元数据映射纯函数。
 * 与 React 组件 `EffortSignalIcon` 分离以兼容 Vite React Fast Refresh。
 */

import type { AgentModel } from "../agent-stream-types";

export type EffortTone = "low" | "medium" | "high" | "xhigh";

export type EffortDescriptionKey =
  | "effortLowDesc"
  | "effortMediumDesc"
  | "effortHighDesc"
  | "effortXhighDesc";

export type EffortDescriptionI18nKey =
  | "agentsFeature.effortLowDesc"
  | "agentsFeature.effortMediumDesc"
  | "agentsFeature.effortHighDesc"
  | "agentsFeature.effortXhighDesc";

export interface EffortLevelMeta {
  bars: 1 | 2 | 3 | 4;
  tone: EffortTone;
  descriptionKey: EffortDescriptionKey;
  descriptionI18nKey: EffortDescriptionI18nKey;
}

const EFFORT_META_MAP: Record<EffortTone, EffortLevelMeta> = {
  low: {
    bars: 1,
    tone: "low",
    descriptionKey: "effortLowDesc",
    descriptionI18nKey: "agentsFeature.effortLowDesc",
  },
  medium: {
    bars: 2,
    tone: "medium",
    descriptionKey: "effortMediumDesc",
    descriptionI18nKey: "agentsFeature.effortMediumDesc",
  },
  high: {
    bars: 3,
    tone: "high",
    descriptionKey: "effortHighDesc",
    descriptionI18nKey: "agentsFeature.effortHighDesc",
  },
  xhigh: {
    bars: 4,
    tone: "xhigh",
    descriptionKey: "effortXhighDesc",
    descriptionI18nKey: "agentsFeature.effortXhighDesc",
  },
};

export function getEffortLevelMeta(
  level: string | null | undefined,
): EffortLevelMeta {
  const normalized =
    typeof level === "string" ? level.trim().toLowerCase() : "";
  switch (normalized) {
    case "low":
      return EFFORT_META_MAP.low;
    case "medium":
      return EFFORT_META_MAP.medium;
    case "high":
      return EFFORT_META_MAP.high;
    case "xhigh":
    case "max":
    case "ultra":
      return EFFORT_META_MAP.xhigh;
    default:
      return EFFORT_META_MAP.high;
  }
}

/**
 * 解析未显式覆写时的默认推理等级展示值：
 * 优先保留模型自带 defaultReasoningEffort；缺失时按 medium -> high -> 首项 -> null 回退，
 * 避免直接落到升序列表首项 "low"。
 */
export function resolveDefaultReasoningEffort(
  defaultReasoningEffort: string | null | undefined,
  thinkOptions: readonly string[],
): string | null {
  const trimmed = defaultReasoningEffort?.trim() ?? "";
  if (trimmed !== "") return trimmed;
  if (thinkOptions.includes("medium")) return "medium";
  if (thinkOptions.includes("high")) return "high";
  return thinkOptions[0] ?? null;
}

export interface ModelEffortSupport {
  showThinkSelect: boolean;
  thinkOptions: readonly string[];
  defaultEffort: string | null;
}

/**
 * 结合 provider 能力与模型自身 supportsReasoningEffort 解析思考级别展示状态。
 * 保持 supportsReasoningEffort === undefined 且支持列表为空时的 fallbackOptions 回退语义（如 Codex）。
 */
export function resolveModelEffortSupport(
  model: AgentModel | undefined,
  providerSupportsEffort: boolean,
  fallbackOptions: readonly string[],
): ModelEffortSupport {
  if (!providerSupportsEffort || model?.supportsReasoningEffort === false) {
    return {
      showThinkSelect: false,
      thinkOptions: [],
      defaultEffort: null,
    };
  }
  const thinkOptions =
    model && model.supportedReasoningEfforts.length > 0
      ? model.supportedReasoningEfforts
      : fallbackOptions;
  return {
    showThinkSelect: true,
    thinkOptions,
    defaultEffort: resolveDefaultReasoningEffort(
      model?.defaultReasoningEffort,
      thinkOptions,
    ),
  };
}

/**
 * 校验并规范化当前 effort 覆盖值是否适用于目标模型；
 * 不支持或不在目标选项集合内（忽略大小写）时返回 null，否则返回规范选项原值。
 */
export function reconcileEffortOverrideForModel(
  overrideEffort: string | null,
  model: AgentModel | undefined,
  providerSupportsEffort: boolean,
  fallbackOptions: readonly string[],
): string | null {
  const trimmed = overrideEffort?.trim() ?? "";
  if (trimmed === "") return null;
  const support = resolveModelEffortSupport(
    model,
    providerSupportsEffort,
    fallbackOptions,
  );
  if (!support.showThinkSelect) return null;
  const lower = trimmed.toLowerCase();
  return (
    support.thinkOptions.find((option) => option.toLowerCase() === lower) ??
    null
  );
}
