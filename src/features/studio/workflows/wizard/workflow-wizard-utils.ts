import type { AgentSkillRecord } from "../../../../shared/agent-skills/agent-skill-commands";
import type {
  SavedAgentSkillPath,
  SavedAgentSkillRecord,
  SkillSourceKind,
} from "../../../../shared/agent-skills/managed-skill-commands";
import {
  groupSupportedAgents,
  normalizeSkillAgentType,
  preferredSkillPathEntries,
} from "../../../../shared/agent-skills/saved-agent-skill-display";
import type { AgentType } from "../../../../shared/agents/agent-type";
import type { AgentProfileRecord } from "../../../../shared/commands/agent-profile-commands";
import type { AgentTeamRecord } from "../../../../shared/commands/agent-team-commands";
import type { AgentProfileProbeStatus } from "../../../../shared/commands/studio-agent-commands";
import type {
  CreateWorkflowFromWizardInput,
  WizardNodeAssignmentInput,
  WorkflowTemplateSkillMeta,
  WorkflowTemplateSuiteNode,
  WorkflowTemplateSuiteWorkflow,
} from "../../../../shared/commands/workflow-commands";

export type WizardSuiteKey = "matt" | "gstack" | "generic";
export type WizardStepNumber = 1 | 2 | 3 | 4;
export type WizardSkillStatus = "ready" | "missing" | "incompatible";

export interface WizardSkillAffectedNode {
  nodeId: string;
  nodeName: string;
  optional: boolean;
  agentType: AgentType | null;
}

export interface WizardSkillRequirementItem {
  skillName: string;
  summary: string;
  gitUrl: string;
  status: WizardSkillStatus;
  savedSkill: SavedAgentSkillRecord | null;
  sourceKind: SkillSourceKind | null;
  affectedNodes: WizardSkillAffectedNode[];
  missingAgentTypes: string[];
}

export interface WizardSkillEvaluation {
  items: WizardSkillRequirementItem[];
  readyCount: number;
  missingCount: number;
  incompatibleCount: number;
  allReady: boolean;
}

export interface WizardAgentStepEvaluation {
  ok: boolean;
  hasAnyProfile: boolean;
  unassignedNodes: WorkflowTemplateSuiteNode[];
}

export interface WizardLocalCandidate {
  name: string;
  paths: SavedAgentSkillPath[];
  supportedAgents: string[];
  preferredPaths: SavedAgentSkillPath[];
}

export interface BuildCreateWorkflowFromWizardInputParams {
  suiteKey: string;
  workflowTypeKey: string;
  workflowName: string;
  teamName: string;
  enabledNodes: readonly WorkflowTemplateSuiteNode[];
  assignments: Readonly<Record<string, number | undefined>>;
  savedSkills: readonly SavedAgentSkillRecord[];
  instructionOverrides: Readonly<Record<string, string | undefined>>;
  commandOverrides: Readonly<Record<string, string | undefined>>;
}

export function getWizardEnabledNodes(
  workflow: WorkflowTemplateSuiteWorkflow,
  enabledNodeIds: Readonly<Record<string, boolean>>,
): WorkflowTemplateSuiteNode[] {
  return workflow.nodes.filter(
    (node) => !node.optional || enabledNodeIds[node.id] !== false,
  );
}

export function resolveEffectiveRejectTarget(
  workflow: WorkflowTemplateSuiteWorkflow,
  node: WorkflowTemplateSuiteNode,
  enabledNodes: readonly WorkflowTemplateSuiteNode[],
): string | null {
  const nodeById = new Map(workflow.nodes.map((item) => [item.id, item]));
  const enabledIds = new Set(enabledNodes.map((item) => item.id));
  const visited = new Set<string>([node.id]);
  let cursor = node.rejectToNodeId;

  while (cursor !== null) {
    if (visited.has(cursor)) {
      return null;
    }
    visited.add(cursor);
    if (enabledIds.has(cursor)) {
      return cursor;
    }
    cursor = nodeById.get(cursor)?.rejectToNodeId ?? null;
  }

  return null;
}

function isProbeAvailable(
  profileId: number,
  probeByProfileId: ReadonlyMap<number, AgentProfileProbeStatus>,
): boolean {
  return probeByProfileId.get(profileId)?.available !== false;
}

export function pickRecommendedProfileForNode(
  profiles: readonly AgentProfileRecord[],
  probeByProfileId: ReadonlyMap<number, AgentProfileProbeStatus>,
  recommendedAgentType: AgentType | null,
): AgentProfileRecord | null {
  const enabledProfiles = profiles.filter((profile) => profile.enabled);
  if (enabledProfiles.length === 0) {
    return null;
  }

  if (recommendedAgentType !== null) {
    const targetType = normalizeSkillAgentType(recommendedAgentType);
    const matchingProfiles = enabledProfiles.filter(
      (profile) => normalizeSkillAgentType(profile.agentType) === targetType,
    );
    const availableMatch = matchingProfiles.find((profile) =>
      isProbeAvailable(profile.id, probeByProfileId),
    );
    if (availableMatch) {
      return availableMatch;
    }
    if (matchingProfiles.length > 0) {
      return matchingProfiles[0];
    }
  }

  const firstAvailable = enabledProfiles.find((profile) =>
    isProbeAvailable(profile.id, probeByProfileId),
  );
  return firstAvailable ?? enabledProfiles[0];
}

export function evaluateWizardAgentStep(
  enabledNodes: readonly WorkflowTemplateSuiteNode[],
  assignments: Readonly<Record<string, number | undefined>>,
  profiles: readonly AgentProfileRecord[],
): WizardAgentStepEvaluation {
  const enabledProfiles = profiles.filter((profile) => profile.enabled);
  const unassignedNodes = enabledNodes.filter((node) => {
    if (node.nodeType === "script") {
      return false;
    }
    return !enabledProfiles.some(
      (profile) => profile.id === assignments[node.id],
    );
  });
  const hasAnyProfile = enabledProfiles.length > 0;
  return {
    ok: hasAnyProfile && unassignedNodes.length === 0,
    hasAnyProfile,
    unassignedNodes,
  };
}

export function skillCoversAgentType(
  skill: SavedAgentSkillRecord,
  agentType: string,
): boolean {
  if (skill.sourceKind === "managed") {
    return true;
  }
  const normalizedTarget = normalizeSkillAgentType(agentType);
  return groupSupportedAgents(skill.skillPaths).some(
    (group) => group.agentType === normalizedTarget,
  );
}

export function evaluateWizardSkillRequirements(
  enabledNodes: readonly WorkflowTemplateSuiteNode[],
  assignments: Readonly<Record<string, number | undefined>>,
  profiles: readonly AgentProfileRecord[],
  suiteSkills: readonly WorkflowTemplateSkillMeta[],
  savedSkills: readonly SavedAgentSkillRecord[],
): WizardSkillEvaluation {
  const profileById = new Map(profiles.map((profile) => [profile.id, profile]));
  const metaByKey = new Map(
    suiteSkills.map((meta) => [meta.name.trim().toLowerCase(), meta]),
  );
  const savedByKey = new Map(
    savedSkills.map((skill) => [skill.name.trim().toLowerCase(), skill]),
  );
  const grouped = new Map<
    string,
    { skillName: string; affectedNodes: WizardSkillAffectedNode[] }
  >();

  for (const node of enabledNodes) {
    const skillName = node.requiredSkillName?.trim();
    if (!skillName) {
      continue;
    }
    const key = skillName.toLowerCase();
    const assignedId = assignments[node.id];
    const assignedProfile =
      assignedId === undefined ? undefined : profileById.get(assignedId);
    const affected: WizardSkillAffectedNode = {
      nodeId: node.id,
      nodeName: node.name,
      optional: node.optional,
      agentType: assignedProfile?.agentType ?? null,
    };
    const existing = grouped.get(key);
    if (existing) {
      existing.affectedNodes.push(affected);
    } else {
      grouped.set(key, { skillName, affectedNodes: [affected] });
    }
  }

  let readyCount = 0;
  let missingCount = 0;
  let incompatibleCount = 0;
  const items: WizardSkillRequirementItem[] = [];

  for (const [key, entry] of grouped) {
    const meta = metaByKey.get(key);
    const savedSkill = savedByKey.get(key) ?? null;
    if (!savedSkill) {
      missingCount += 1;
      items.push({
        skillName: entry.skillName,
        summary: meta?.summary ?? "",
        gitUrl: meta?.gitUrl ?? "",
        status: "missing",
        savedSkill: null,
        sourceKind: null,
        affectedNodes: entry.affectedNodes,
        missingAgentTypes: [],
      });
      continue;
    }

    const missingAgentTypes: string[] = [];
    for (const affected of entry.affectedNodes) {
      if (
        affected.agentType !== null &&
        !skillCoversAgentType(savedSkill, affected.agentType)
      ) {
        const normalized = normalizeSkillAgentType(affected.agentType);
        if (!missingAgentTypes.includes(normalized)) {
          missingAgentTypes.push(normalized);
        }
      }
    }

    const status: WizardSkillStatus =
      missingAgentTypes.length > 0 ? "incompatible" : "ready";
    if (status === "incompatible") {
      incompatibleCount += 1;
    } else {
      readyCount += 1;
    }

    items.push({
      skillName: entry.skillName,
      summary: meta?.summary ?? "",
      gitUrl: meta?.gitUrl ?? "",
      status,
      savedSkill,
      sourceKind: savedSkill.sourceKind,
      affectedNodes: entry.affectedNodes,
      missingAgentTypes,
    });
  }

  return {
    items,
    readyCount,
    missingCount,
    incompatibleCount,
    allReady: missingCount === 0 && incompatibleCount === 0,
  };
}

export function suggestUniqueTeamName(
  baseName: string,
  existingTeams: readonly Pick<AgentTeamRecord, "name">[],
): string {
  const trimmed = baseName.trim();
  const usedNames = new Set(
    existingTeams.map((team) => team.name.trim().toLowerCase()),
  );
  if (!usedNames.has(trimmed.toLowerCase())) {
    return trimmed;
  }

  let suffix = 2;
  while (usedNames.has(`${trimmed} ${suffix}`.toLowerCase())) {
    suffix += 1;
  }
  return `${trimmed} ${suffix}`;
}

export function buildLocalCandidatesForSkill(
  skillName: string,
  records: readonly AgentSkillRecord[],
): WizardLocalCandidate | null {
  const targetKey = skillName.trim().toLowerCase();
  const matched = records.filter(
    (record) => record.name.trim().toLowerCase() === targetKey,
  );
  if (matched.length === 0) {
    return null;
  }

  const paths: SavedAgentSkillPath[] = [];
  const seen = new Set<string>();
  for (const record of matched) {
    const dedupeKey = `${record.agentType}::${record.path}`;
    if (!seen.has(dedupeKey)) {
      seen.add(dedupeKey);
      paths.push({ agentType: record.agentType, path: record.path });
    }
  }

  return {
    name: matched[0].name,
    paths,
    supportedAgents: groupSupportedAgents(paths).map(
      (group) => group.agentType,
    ),
    preferredPaths: preferredSkillPathEntries(paths),
  };
}

export function buildCreateWorkflowFromWizardInput(
  params: BuildCreateWorkflowFromWizardInputParams,
): CreateWorkflowFromWizardInput {
  const savedByKey = new Map(
    params.savedSkills.map((skill) => [skill.name.trim().toLowerCase(), skill]),
  );

  const nodes: WizardNodeAssignmentInput[] = params.enabledNodes.map((node) => {
    if (node.nodeType === "script") {
      const commandOverride = params.commandOverrides[node.id] ?? node.command;
      const result: WizardNodeAssignmentInput = { nodeId: node.id };
      if (commandOverride !== node.command) {
        result.command = commandOverride;
      }
      return result;
    }

    const skillKey = node.requiredSkillName?.trim().toLowerCase();
    const matchedSkill = skillKey ? savedByKey.get(skillKey) : undefined;
    const instructionOverride =
      params.instructionOverrides[node.id] ?? node.instruction;
    const result: WizardNodeAssignmentInput = {
      nodeId: node.id,
      agentProfileId: params.assignments[node.id] ?? null,
      requiredSkillIds: matchedSkill ? [matchedSkill.id] : [],
    };
    if (instructionOverride !== node.instruction) {
      result.instruction = instructionOverride;
    }
    return result;
  });

  return {
    suiteKey: params.suiteKey,
    workflowTypeKey: params.workflowTypeKey,
    workflowName: params.workflowName.trim(),
    teamName: params.teamName.trim(),
    nodes,
  };
}
