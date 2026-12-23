export interface AgentModelLabelLike {
  modelId?: string | null;
  wireModel?: string | null;
  displayName?: string | null;
}

export interface SessionStartupModelLike {
  startupModel?: string | null;
  startupModelDisplayName?: string | null;
}

const TRAILING_EFFORT_SUFFIX_RE = /\s*\((?:low|medium|high|xhigh|extra)\)$/i;

/**
 * 按精确 modelId → 忽略大小写 modelId → displayName（含剥离末尾强度后缀）→ wireModel 查找目录条目，
 * 兼容存量配置中写入了显示名或别名（如 "Orchestrator (Neon)"）的场景。
 */
export function findAgentModelByIdOrAlias<T extends AgentModelLabelLike>(
  models: readonly T[],
  candidate: string | null | undefined,
): T | undefined {
  const trimmed = candidate?.trim() ?? "";
  if (trimmed === "") return undefined;

  const exact = models.find((model) => model.modelId?.trim() === trimmed);
  if (exact) return exact;

  const lowered = trimmed.toLowerCase();
  const caseInsensitive = models.find(
    (model) => model.modelId?.trim().toLowerCase() === lowered,
  );
  if (caseInsensitive) return caseInsensitive;

  const strippedLowered = trimmed
    .replace(TRAILING_EFFORT_SUFFIX_RE, "")
    .trim()
    .toLowerCase();

  return models.find((model) => {
    const display = model.displayName?.trim().toLowerCase();
    if (display && (display === lowered || display === strippedLowered)) {
      return true;
    }
    const wire = model.wireModel?.trim().toLowerCase();
    return Boolean(wire && wire === lowered);
  });
}

/**
 * 遵循 ADR-0076：模型展示名优先 `displayName`，其次 `wireModel`，
 * 再其次 `modelId`，最后回退 `fallbackId`；均为空白时返回空串。
 */
export function getAgentModelDisplayLabel(
  model: AgentModelLabelLike | null | undefined,
  fallbackId?: string | null,
): string {
  return (
    model?.displayName?.trim() ||
    model?.wireModel?.trim() ||
    model?.modelId?.trim() ||
    fallbackId?.trim() ||
    ""
  );
}

/**
 * 仅当实际模型 ID 非空且与展示名不同时返回 `title` tooltip；
 * 两者一致或实际 ID 缺失时返回 `undefined` 以免冗余悬停提示。
 */
export function getAgentModelIdTooltip(
  model: AgentModelLabelLike | null | undefined,
  fallbackId?: string | null,
): string | undefined {
  const actualId = model?.modelId?.trim() || fallbackId?.trim() || "";
  const label = getAgentModelDisplayLabel(model, fallbackId);
  return actualId !== "" && actualId !== label ? actualId : undefined;
}

/**
 * 格式化会话级启动模型展示文案（运行参数与执行状态卡共用）：
 * 优先 `startupModelDisplayName`，其次 `startupModel`，均缺失时回退 `fallback`。
 */
export function formatSessionStartupModel(
  session: SessionStartupModelLike | null | undefined,
  fallback: string,
): string {
  return (
    session?.startupModelDisplayName?.trim() ||
    session?.startupModel?.trim() ||
    fallback
  );
}

/**
 * 仅当 `startupModelDisplayName` 与 `startupModel` 均非空且不同时，
 * 返回实际 `startupModel` 作为 `<dd>` 的 `title` tooltip。
 */
export function getSessionStartupModelTooltip(
  session: SessionStartupModelLike | null | undefined,
): string | undefined {
  const display = session?.startupModelDisplayName?.trim() || "";
  const actual = session?.startupModel?.trim() || "";
  return display !== "" && actual !== "" && display !== actual
    ? actual
    : undefined;
}
