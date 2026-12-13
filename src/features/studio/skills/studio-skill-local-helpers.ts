import type { AgentSkillRecord } from "../../../shared/agent-skills/agent-skill-commands";
import type { SavedAgentSkillPath } from "../../../shared/agent-skills/managed-skill-commands";
import {
  groupSupportedAgents,
  orderSkillPathEntries,
  preferredSkillPathEntries,
} from "../../../shared/agent-skills/saved-agent-skill-display";
import { formatAgentTypeLabel } from "../../../shared/agents/agent-visuals";

export interface LocalSkillCandidate {
  name: string;
  description: string;
  orderedPaths: SavedAgentSkillPath[];
  preferredPaths: SavedAgentSkillPath[];
  agentLabels: string[];
}

export function buildLocalSkillCandidates(
  records: readonly AgentSkillRecord[],
  existingSkillNames: readonly string[],
): LocalSkillCandidate[] {
  const existingSet = new Set(
    existingSkillNames.map((name) => name.trim().toLowerCase()),
  );
  const grouped = new Map<string, AgentSkillRecord[]>();

  for (const record of records) {
    if (existingSet.has(record.name.trim().toLowerCase())) {
      continue;
    }
    const list = grouped.get(record.name) ?? [];
    list.push(record);
    grouped.set(record.name, list);
  }

  return [...grouped.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, groupRecords]) => {
      const pathEntries = groupRecords.map((item) => ({
        agentType: item.agentType,
        path: item.path,
      }));
      const orderedPaths = orderSkillPathEntries(pathEntries);
      const preferredPaths = preferredSkillPathEntries(orderedPaths);
      const agentLabels = groupSupportedAgents(orderedPaths).map((group) =>
        formatAgentTypeLabel(group.agentType),
      );
      const description =
        groupRecords
          .map((item) => item.description?.trim() ?? "")
          .find((text) => text.length > 0) ?? "";

      return {
        name,
        description,
        orderedPaths,
        preferredPaths,
        agentLabels,
      };
    });
}
