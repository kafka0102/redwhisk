import type { AgentProfileRecord } from "../../../shared/commands/agent-profile-commands";
import type {
  AgentTeamRecord,
  TeamMemberRecord,
} from "../../../shared/commands/agent-team-commands";
import type {
  WorkflowDefinitionRecord,
  WorkflowNodeConfig,
} from "../../../shared/commands/workflow-commands";
import type { SavedAgentSkillRecord } from "../../../shared/agent-skills/managed-skill-commands";
import {
  buildPrioritizedSkillKeys,
  normalizeSkillKey,
  type SkillUsageRankingData,
} from "../../../shared/agent-skills/skill-usage-ranking";

export type LaunchMode = "workflow" | "direct";

export interface WorkflowNodeOverride {
  agentProfileId: number;
  model: string | null;
}

export interface WorkflowLaunchPayload {
  mode: "workflow";
  workflowId: number;
  teamId: number;
  overrides: Record<string, WorkflowNodeOverride>;
}

export interface DirectLaunchPayload {
  mode: "direct";
  agentProfileId: number;
  model: string | null;
  skillId: number | null;
}

export type SmartLaunchPayload = WorkflowLaunchPayload | DirectLaunchPayload;

export interface RankedItemsResult<T> {
  ordered: T[];
  recommendedIds: number[];
}

export interface WorkflowTransitionLaunchResolution {
  agentProfileId: number;
  model: string | null;
  skillIds: number[];
  nodeName: string | null;
  nodeInstruction: string | null;
  workflowName: string;
  teamName: string | null;
}

function rankByLabelIdExtractor<T extends { id: number }>(
  items: readonly T[],
  issueLabels: readonly unknown[],
  extractIds: (label: unknown) => readonly number[],
): RankedItemsResult<T> {
  const byId = new Map<number, T>();
  for (const item of items) {
    byId.set(item.id, item);
  }

  const recommendedIds: number[] = [];
  const seen = new Set<number>();

  for (const label of issueLabels) {
    for (const id of extractIds(label)) {
      if (!seen.has(id) && byId.has(id)) {
        seen.add(id);
        recommendedIds.push(id);
      }
    }
  }

  const prioritized: T[] = [];
  for (const id of recommendedIds) {
    prioritized.push(byId.get(id)!);
  }

  const rest = items.filter((item) => !seen.has(item.id));
  return {
    ordered: [...prioritized, ...rest],
    recommendedIds,
  };
}

/** 按 Issue 标签顺序提取关联 workflowIds，去重并过滤有效项后将命中工作流排前。 */
export function rankWorkflowsByLabels<T extends { id: number }>(
  workflows: readonly T[],
  issueLabels: readonly { workflowIds?: readonly number[] }[],
): RankedItemsResult<T> {
  return rankByLabelIdExtractor(workflows, issueLabels, (label) => {
    const candidate = label as { workflowIds?: readonly number[] };
    return candidate.workflowIds ?? [];
  });
}

/** 按 Issue 标签关联 -> 常用与小队兜底池 -> 其余原序排列技能；recommendedIds 仅反映标签命中。 */
export function rankSkillsByLabels<T extends { id: number; name: string }>(
  skills: readonly T[],
  issueLabels: readonly { skillIds?: readonly number[] }[],
  usageRanking?: SkillUsageRankingData | null,
): RankedItemsResult<T> {
  const labelRanked = rankByLabelIdExtractor(skills, issueLabels, (label) => {
    const candidate = label as { skillIds?: readonly number[] };
    return candidate.skillIds ?? [];
  });
  if (!usageRanking) {
    return labelRanked;
  }

  const recommendedCount = labelRanked.recommendedIds.length;
  const prioritized = labelRanked.ordered.slice(0, recommendedCount);
  const remaining = labelRanked.ordered.slice(recommendedCount);
  const rankMap = new Map(
    buildPrioritizedSkillKeys(
      skills.map((skill) => skill.name),
      usageRanking,
    ).map((key, index) => [key, index]),
  );
  const rankedRest: Array<{ skill: T; rank: number }> = [];
  const unrankedRest: T[] = [];

  for (const skill of remaining) {
    const rank = rankMap.get(normalizeSkillKey(skill.name));
    if (rank === undefined) {
      unrankedRest.push(skill);
    } else {
      rankedRest.push({ skill, rank });
    }
  }
  rankedRest.sort((left, right) => left.rank - right.rank);

  return {
    ordered: [
      ...prioritized,
      ...rankedRest.map((entry) => entry.skill),
      ...unrankedRest,
    ],
    recommendedIds: labelRanked.recommendedIds,
  };
}

/** 默认工作流回退链：标签命中首项 -> 有效项目默认 -> 全局默认 -> 列表首项 -> null。 */
export function resolveInitialWorkflowId({
  recommendedIds,
  projectDefaultWorkflowId,
  workflows,
}: {
  recommendedIds: readonly number[];
  projectDefaultWorkflowId?: number | null;
  workflows: readonly Pick<WorkflowDefinitionRecord, "id" | "isDefault">[];
}): number | null {
  const validIds = new Set(workflows.map((workflow) => workflow.id));

  for (const id of recommendedIds) {
    if (validIds.has(id)) {
      return id;
    }
  }

  if (
    projectDefaultWorkflowId != null &&
    validIds.has(projectDefaultWorkflowId)
  ) {
    return projectDefaultWorkflowId;
  }

  const globalDefault = workflows.find((workflow) => workflow.isDefault);
  if (globalDefault) {
    return globalDefault.id;
  }

  return workflows[0]?.id ?? null;
}

/** 单 Agent 默认技能：仅在标签命中时预选首项，无命中返回 null。 */
export function resolveInitialSkillId(
  recommendedSkillIds: readonly number[],
): number | null {
  return recommendedSkillIds[0] ?? null;
}

/** 判断 Issue 标签是否至少声明了一个关联工作流 ID。 */
export function hasLabelWorkflowLink(
  issueLabels: readonly { workflowIds?: readonly number[] }[],
): boolean {
  return issueLabels.some((label) => (label.workflowIds?.length ?? 0) > 0);
}

/** 解析 Issue 启动弹窗的默认启动模式。 */
export function resolveInitialLaunchMode({
  isReopen,
  recommendedWorkflowIds,
  hasWorkflowLoadError,
  hasAnyLabelWorkflowLink,
}: {
  isReopen: boolean;
  recommendedWorkflowIds: readonly number[];
  hasWorkflowLoadError: boolean;
  hasAnyLabelWorkflowLink: boolean;
}): LaunchMode {
  if (isReopen) {
    return "direct";
  }
  if (recommendedWorkflowIds.length > 0) {
    return "workflow";
  }
  if (hasWorkflowLoadError && hasAnyLabelWorkflowLink) {
    return "workflow";
  }
  return "direct";
}

/** 解析工作流对应的默认执行小队：工作流默认小队 -> 当前有效小队 -> 全局默认小队 -> 首项。 */
export function resolveWorkflowDefaultTeamId({
  workflow,
  teams,
  currentTeamId = null,
}: {
  workflow: Pick<WorkflowDefinitionRecord, "defaultTeamId"> | null;
  teams: readonly Pick<AgentTeamRecord, "id" | "isDefault">[];
  currentTeamId?: number | null;
}): number | null {
  if (workflow && teams.some((team) => team.id === workflow.defaultTeamId)) {
    return workflow.defaultTeamId;
  }
  if (
    currentTeamId != null &&
    teams.some((team) => team.id === currentTeamId)
  ) {
    return currentTeamId;
  }
  return teams.find((team) => team.isDefault)?.id ?? teams[0]?.id ?? null;
}

/** 判断节点是否为已启用的 AI 交互或后台执行节点。 */
export function isAiWorkflowNode(
  node: Pick<WorkflowNodeConfig, "enabled" | "nodeType">,
): boolean {
  return (
    node.enabled &&
    (node.nodeType === "interactive" || node.nodeType === "agent")
  );
}

function normalizeOptionalString(
  value: string | null | undefined,
): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
}

function resolveMemberSkillIds(
  member: Pick<TeamMemberRecord, "requiredSkillIds" | "availableSkillIds">,
  skills?: readonly Pick<SavedAgentSkillRecord, "id">[],
): number[] {
  const validSkillIds = skills
    ? new Set(skills.map((skill) => skill.id))
    : null;

  const filterValidUnique = (ids: readonly number[]): number[] => {
    const seen = new Set<number>();
    const result: number[] = [];
    for (const id of ids) {
      if (!seen.has(id) && (validSkillIds === null || validSkillIds.has(id))) {
        seen.add(id);
        result.push(id);
      }
    }
    return result;
  };

  const validRequired = filterValidUnique(member.requiredSkillIds);
  if (validRequired.length > 0) {
    return validRequired;
  }

  const validAvailable = filterValidUnique(member.availableSkillIds);
  return validAvailable.length > 0 ? [validAvailable[0]] : [];
}

/**
 * T05 过渡小队工作流启动解析器：取首个 enabled AI 节点，按
 * 「单步覆写 -> 小队成员 -> 首个已启用智能体」解析 startAgentSession 参数。
 */
export function resolveWorkflowTransitionLaunch({
  workflow,
  team,
  overrides,
  profiles,
  skills,
}: {
  workflow: {
    name: string;
    nodes: readonly Pick<
      WorkflowNodeConfig,
      | "id"
      | "name"
      | "nodeType"
      | "enabled"
      | "teamMemberId"
      | "modelOverride"
      | "instruction"
    >[];
  } | null;
  team: {
    name: string;
    members: readonly Pick<
      TeamMemberRecord,
      | "id"
      | "agentProfileId"
      | "defaultModel"
      | "requiredSkillIds"
      | "availableSkillIds"
    >[];
  } | null;
  overrides: Record<string, WorkflowNodeOverride>;
  profiles: readonly Pick<AgentProfileRecord, "id" | "enabled">[];
  skills?: readonly Pick<SavedAgentSkillRecord, "id">[];
}): WorkflowTransitionLaunchResolution | null {
  const enabledProfiles = profiles.filter((profile) => profile.enabled);
  if (enabledProfiles.length === 0) {
    return null;
  }

  const enabledProfileIds = new Set(
    enabledProfiles.map((profile) => profile.id),
  );
  const firstAiNode =
    workflow?.nodes.find((node) => isAiWorkflowNode(node)) ?? null;
  const member =
    firstAiNode?.teamMemberId != null && team
      ? (team.members.find((item) => item.id === firstAiNode.teamMemberId) ??
        null)
      : null;

  const override = firstAiNode ? overrides[firstAiNode.id] : undefined;
  const hasValidOverride =
    override != null && enabledProfileIds.has(override.agentProfileId);
  const hasValidMemberProfile =
    member?.agentProfileId != null &&
    enabledProfileIds.has(member.agentProfileId);

  const agentProfileId = hasValidOverride
    ? override.agentProfileId
    : hasValidMemberProfile
      ? member!.agentProfileId!
      : enabledProfiles[0].id;

  const model = hasValidOverride
    ? normalizeOptionalString(override.model)
    : hasValidMemberProfile
      ? (normalizeOptionalString(firstAiNode?.modelOverride) ??
        normalizeOptionalString(member?.defaultModel))
      : member == null
        ? normalizeOptionalString(firstAiNode?.modelOverride)
        : null;

  const skillIds = member ? resolveMemberSkillIds(member, skills) : [];

  return {
    agentProfileId,
    model,
    skillIds,
    nodeName: firstAiNode?.name ?? null,
    nodeInstruction: normalizeOptionalString(firstAiNode?.instruction),
    workflowName: workflow?.name ?? "",
    teamName: team?.name ?? null,
  };
}
