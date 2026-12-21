// Composer 双栏「Agent + 模型」联合下拉选择器的类型与纯函数。
//
// 供 Draft 态（跨 Agent + Model 选择）与已有会话态（当前 Agent 切模型、
// 其余 Agent 锁定待跨 Agent Handoff）共用。

import { getAgentModelDisplayLabel } from "../../../shared/agent-models/agent-model-label";
import type { AgentType } from "../../../shared/agents/agent-type";
import { formatAgentTypeLabel } from "../agent-visuals";
import type { ModelCostTier } from "../agent-stream-types";

export type AgentModelPickerMode = "draft" | "session";
export type AgentModelCostFilter = "all" | ModelCostTier;

export interface AgentModelPickerAgentOption {
  id: number;
  name: string;
  agentType: AgentType;
  displayOrder: number;
}

export interface AgentModelPickerModelOption {
  modelId: string;
  wireModel?: string | null;
  displayName?: string | null;
  isDefault?: boolean | null;
  costTier?: ModelCostTier | null;
}

export const FALLBACK_AGENT_PROFILE_ID = -1;

const LABEL_TO_AGENT_TYPE: Record<string, AgentType> = {
  codex: "codex",
  claude: "claude",
  claude_code: "claude",
  "claude code": "claude",
  opencode: "opencode",
  grok: "grok",
  deepseek: "deepseek",
  "deepseek harness": "deepseek",
  antigravity: "antigravity",
};

/** 按全局 displayOrder 升序排序已启用 Agent；同序按 id 稳定排序。 */
export function sortPickerAgents(
  agents: readonly AgentModelPickerAgentOption[],
): AgentModelPickerAgentOption[] {
  return [...agents].sort((left, right) => {
    if (left.displayOrder !== right.displayOrder) {
      return left.displayOrder - right.displayOrder;
    }
    return left.id - right.id;
  });
}

/** 遵循 ADR-0076：优先展示 displayName，其次 wireModel，缺省回退 modelId。 */
export function getPickerModelLabel(
  model:
    | Pick<AgentModelPickerModelOption, "modelId" | "wireModel" | "displayName">
    | null
    | undefined,
  fallbackId?: string | null,
): string {
  return getAgentModelDisplayLabel(model, fallbackId);
}

/** 判断当前模型目录是否存在 costTier 字段，决定是否渲染 全部/免费/收费 筛选胶囊。 */
export function hasPickerCostTier(
  models: readonly AgentModelPickerModelOption[],
): boolean {
  return models.some((model) => model.costTier != null);
}

/** 按成本档位与关键词（匹配 modelId / wireModel / displayName）过滤模型列表。 */
export function filterPickerModels(
  models: readonly AgentModelPickerModelOption[],
  searchQuery: string,
  costFilter: AgentModelCostFilter,
): AgentModelPickerModelOption[] {
  const normalizedQuery = searchQuery.trim().toLowerCase();
  return models.filter((model) => {
    if (costFilter !== "all" && model.costTier !== costFilter) {
      return false;
    }
    if (!normalizedQuery) {
      return true;
    }
    const candidates = [model.modelId, model.wireModel, model.displayName]
      .filter(
        (item): item is string => typeof item === "string" && item.length > 0,
      )
      .map((item) => item.toLowerCase());
    return candidates.some((candidate) => candidate.includes(normalizedQuery));
  });
}

/**
 * 判定当前搜索输入是否应渲染「自定义」模型行：
 * 仅在允许自定义输入、输入非空且列表内无精确匹配（忽略大小写）时返回裁剪后的模型 ID。
 */
export function resolveCustomModelCandidate(
  models: readonly AgentModelPickerModelOption[],
  searchQuery: string,
  allowCustomInput: boolean,
): string | null {
  if (!allowCustomInput) {
    return null;
  }
  const trimmed = searchQuery.trim();
  if (!trimmed) {
    return null;
  }
  const lower = trimmed.toLowerCase();
  const hasExactMatch = models.some((model) => {
    const idMatch = model.modelId.trim().toLowerCase() === lower;
    const wireMatch =
      typeof model.wireModel === "string" &&
      model.wireModel.trim().toLowerCase() === lower;
    const displayMatch =
      typeof model.displayName === "string" &&
      model.displayName.trim().toLowerCase() === lower;
    return idMatch || wireMatch || displayMatch;
  });
  return hasExactMatch ? null : trimmed;
}

/** 省略 agentType 时从 capabilities.modelTypeLabel 兜底推断图标类型。 */
export function inferAgentTypeFromLabel(label?: string | null): AgentType {
  const normalized = label?.trim().toLowerCase();
  if (normalized && normalized in LABEL_TO_AGENT_TYPE) {
    return LABEL_TO_AGENT_TYPE[normalized];
  }
  return "codex";
}

interface BuildSessionPickerAgentsInput {
  agentProfiles?: readonly AgentModelPickerAgentOption[];
  agentProfileId?: number | null;
  agentProfileName?: string | null;
  agentType?: AgentType | null;
  fallbackLabel?: string | null;
}

export interface SessionPickerAgentsResult {
  agents: AgentModelPickerAgentOption[];
  currentAgentId: number;
}

/**
 * 为已有会话态（`mode="session"`）解析左栏 Agent 列表与当前选中 Agent ID：
 * - 若调用方传入或加载到 `agentProfiles`，按 `displayOrder` 排序并定位当前会话 Agent；
 * - 若当前会话对应的 Profile 已停用/不在列表，或调用方省略了可选 props，
 *   均安全合成当前 Agent 单项以保证模型切换不阻塞。
 */
export function buildSessionPickerAgents({
  agentProfiles,
  agentProfileId,
  agentProfileName,
  agentType,
  fallbackLabel,
}: BuildSessionPickerAgentsInput): SessionPickerAgentsResult {
  const resolvedType: AgentType =
    agentType ?? inferAgentTypeFromLabel(fallbackLabel);
  const resolvedName =
    agentProfileName?.trim() ||
    (agentType ? formatAgentTypeLabel(agentType) : "") ||
    fallbackLabel?.trim() ||
    formatAgentTypeLabel(resolvedType);

  const sorted = agentProfiles ? sortPickerAgents(agentProfiles) : [];

  if (sorted.length > 0) {
    if (agentProfileId != null) {
      const matched = sorted.find((profile) => profile.id === agentProfileId);
      if (matched) {
        return { agents: sorted, currentAgentId: matched.id };
      }
      return {
        agents: [
          {
            id: agentProfileId,
            name: resolvedName,
            agentType: resolvedType,
            displayOrder: -1,
          },
          ...sorted,
        ],
        currentAgentId: agentProfileId,
      };
    }

    const matchedByType = sorted.find(
      (profile) => profile.agentType === resolvedType,
    );
    if (matchedByType) {
      return { agents: sorted, currentAgentId: matchedByType.id };
    }

    return {
      agents: [
        {
          id: FALLBACK_AGENT_PROFILE_ID,
          name: resolvedName,
          agentType: resolvedType,
          displayOrder: -1,
        },
        ...sorted,
      ],
      currentAgentId: FALLBACK_AGENT_PROFILE_ID,
    };
  }

  const fallbackId = agentProfileId ?? FALLBACK_AGENT_PROFILE_ID;
  return {
    agents: [
      {
        id: fallbackId,
        name: resolvedName,
        agentType: resolvedType,
        displayOrder: 0,
      },
    ],
    currentAgentId: fallbackId,
  };
}
