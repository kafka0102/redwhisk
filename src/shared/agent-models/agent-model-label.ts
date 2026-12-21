export interface AgentModelLabelLike {
  modelId?: string | null;
  wireModel?: string | null;
  displayName?: string | null;
}

export interface SessionStartupModelLike {
  startupModel?: string | null;
  startupModelDisplayName?: string | null;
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
