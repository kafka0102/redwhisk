import type {
  SaveWorkflowDefinitionInput,
  WorkflowDefinitionRecord,
  WorkflowGateEvidenceMode,
  WorkflowNodeConfig,
  WorkflowNodeType,
  WorkflowReportMode,
} from "../../../shared/commands/workflow-commands";

export interface WorkflowDraft {
  id: number;
  name: string;
  defaultTeamId: number;
  templateKey: string | null;
  isDefault: boolean;
  nodes: WorkflowNodeConfig[];
}

export interface WorkflowReorderResult {
  nodes: WorkflowNodeConfig[];
  clearedRejectCount: number;
}

let draftNodeSeq = 0;

function cloneNode(node: WorkflowNodeConfig): WorkflowNodeConfig {
  return { ...node };
}

function normalizeNodeForSave(node: WorkflowNodeConfig): WorkflowNodeConfig {
  const trimmedCmd = node.preSubmitCheckCommand?.trim() ?? "";
  return {
    ...node,
    gateEvidenceMode: node.gateEvidenceMode ?? "auto",
    preSubmitCheckCommand: trimmedCmd.length > 0 ? trimmedCmd : null,
  };
}

export function workflowRecordToDraft(
  record: WorkflowDefinitionRecord,
): WorkflowDraft {
  return {
    id: record.id,
    name: record.name,
    defaultTeamId: record.defaultTeamId,
    templateKey: record.templateKey,
    isDefault: record.isDefault,
    nodes: record.nodes.map(cloneNode),
  };
}

export function workflowDraftToSaveInput(
  draft: WorkflowDraft,
): SaveWorkflowDefinitionInput {
  return {
    id: draft.id,
    name: draft.name,
    defaultTeamId: draft.defaultTeamId,
    templateKey: draft.templateKey,
    nodes: draft.nodes.map(normalizeNodeForSave),
  };
}

export function serializeWorkflowDraft(draft: WorkflowDraft): string {
  return JSON.stringify({
    id: draft.id,
    name: draft.name,
    defaultTeamId: draft.defaultTeamId,
    templateKey: draft.templateKey,
    nodes: draft.nodes,
  });
}

export function createDefaultWorkflowNode(
  defaultName: string,
  defaultTeamMemberId: number | null,
  existingNodes: readonly WorkflowNodeConfig[],
): WorkflowNodeConfig {
  const existingIds = new Set(existingNodes.map((node) => node.id));
  let candidateId: string;
  do {
    draftNodeSeq += 1;
    candidateId = `node-${Date.now()}-${draftNodeSeq}`;
  } while (existingIds.has(candidateId));

  return {
    id: candidateId,
    name: defaultName,
    nodeType: "agent",
    enabled: true,
    optional: true,
    rejectToNodeId: null,
    maxReworks: 1,
    reportMode: "card",
    instruction: "",
    teamMemberId: defaultTeamMemberId,
    modelOverride: null,
    requireConfirmAfter: false,
    command: "",
    timeoutSec: 300,
    approvalChecklist: "",
    subWorkflowId: null,
    gateEvidenceMode: "auto",
    preSubmitCheckCommand: null,
  };
}

export function reorderWorkflowNodes(
  nodes: readonly WorkflowNodeConfig[],
  fromIndex: number,
  toIndex: number,
): WorkflowReorderResult {
  if (
    fromIndex < 0 ||
    fromIndex >= nodes.length ||
    toIndex < 0 ||
    toIndex >= nodes.length ||
    fromIndex === toIndex
  ) {
    return {
      nodes: nodes.map(cloneNode),
      clearedRejectCount: 0,
    };
  }

  const nextNodes = nodes.map(cloneNode);
  const [moved] = nextNodes.splice(fromIndex, 1);
  nextNodes.splice(toIndex, 0, moved);

  const indexById = new Map<string, number>();
  nextNodes.forEach((node, idx) => {
    indexById.set(node.id, idx);
  });

  let clearedRejectCount = 0;
  const sanitized = nextNodes.map((node, idx) => {
    if (!node.rejectToNodeId) {
      return node;
    }
    const targetIdx = indexById.get(node.rejectToNodeId);
    if (targetIdx === undefined || targetIdx >= idx) {
      clearedRejectCount += 1;
      return { ...node, rejectToNodeId: null };
    }
    return node;
  });

  return {
    nodes: sanitized,
    clearedRejectCount,
  };
}

export function removeWorkflowNodeAt(
  nodes: readonly WorkflowNodeConfig[],
  nodeId: string,
): WorkflowNodeConfig[] {
  if (nodes.length <= 1) {
    return nodes.map(cloneNode);
  }
  return nodes
    .filter((node) => node.id !== nodeId)
    .map((node) =>
      node.rejectToNodeId === nodeId
        ? { ...node, rejectToNodeId: null }
        : cloneNode(node),
    );
}

export function clearInvalidNodeMembersForTeam(
  nodes: readonly WorkflowNodeConfig[],
  validMemberIds: ReadonlySet<number>,
): WorkflowNodeConfig[] {
  return nodes.map((node) => {
    if (node.teamMemberId !== null && !validMemberIds.has(node.teamMemberId)) {
      return { ...node, teamMemberId: null, modelOverride: null };
    }
    return cloneNode(node);
  });
}

export function buildWorkflowChainSummary(
  nodes: readonly WorkflowNodeConfig[],
): string {
  return nodes
    .filter((node) => node.enabled)
    .map(
      (node) =>
        `${node.name}${node.optional ? "?" : ""}${node.rejectToNodeId ? "↺" : ""}`,
    )
    .join(" → ");
}

function hasSubWorkflowCycle(
  rootWorkflowId: number,
  targetWorkflowId: number,
  workflows: readonly WorkflowDefinitionRecord[],
): boolean {
  const byId = new Map(workflows.map((wf) => [wf.id, wf]));
  const visiting = new Set<number>(rootWorkflowId > 0 ? [rootWorkflowId] : []);
  const visited = new Set<number>();

  function dfs(workflowId: number): boolean {
    if (visiting.has(workflowId)) return true;
    if (visited.has(workflowId)) return false;
    visiting.add(workflowId);
    const def = byId.get(workflowId);
    if (def) {
      for (const n of def.nodes) {
        if (n.enabled && n.nodeType === "sub_workflow" && n.subWorkflowId) {
          if (dfs(n.subWorkflowId)) return true;
        }
      }
    }
    visiting.delete(workflowId);
    visited.add(workflowId);
    return false;
  }

  return dfs(targetWorkflowId);
}

export function validateWorkflowDraftErrorKey(
  draft: WorkflowDraft,
  availableWorkflows?: readonly WorkflowDefinitionRecord[],
): string | null {
  if (!draft.name.trim()) {
    return "errors.AGENT_PROFILE_VALIDATION_FAILED.workflowNameRequired";
  }
  if (draft.nodes.length === 0) {
    return "errors.AGENT_PROFILE_VALIDATION_FAILED.workflowNodesRequired";
  }

  const seenIds = new Set<string>();
  for (let idx = 0; idx < draft.nodes.length; idx += 1) {
    const node = draft.nodes[idx];
    const trimmedId = node.id.trim();
    if (!trimmedId || seenIds.has(trimmedId)) {
      return "errors.AGENT_PROFILE_VALIDATION_FAILED.workflowNodeIdInvalid";
    }
    seenIds.add(trimmedId);

    if (!node.name.trim()) {
      return "errors.AGENT_PROFILE_VALIDATION_FAILED.workflowNodeNameRequired";
    }
    if (!Number.isInteger(node.maxReworks) || node.maxReworks < 0) {
      return "errors.AGENT_PROFILE_VALIDATION_FAILED.workflowMaxReworksInvalid";
    }
    if (!Number.isInteger(node.timeoutSec) || node.timeoutSec < 1) {
      return "errors.AGENT_PROFILE_VALIDATION_FAILED.workflowTimeoutSecInvalid";
    }
    if (node.rejectToNodeId) {
      const targetIdx = draft.nodes.findIndex(
        (candidate) => candidate.id === node.rejectToNodeId,
      );
      if (targetIdx < 0 || targetIdx >= idx) {
        return "errors.AGENT_PROFILE_VALIDATION_FAILED.workflowRejectTargetNotUpstream";
      }
    }
    if (node.enabled && node.nodeType === "script" && !node.command.trim()) {
      return "errors.AGENT_PROFILE_VALIDATION_FAILED.workflowScriptCommandRequired";
    }
    if (node.enabled && node.nodeType === "sub_workflow") {
      if (node.subWorkflowId == null || node.subWorkflowId <= 0) {
        return "errors.AGENT_PROFILE_VALIDATION_FAILED.workflowSubWorkflowRequired";
      }
      if (draft.id > 0 && node.subWorkflowId === draft.id) {
        return "errors.AGENT_PROFILE_VALIDATION_FAILED.workflowSubWorkflowCycle";
      }
      if (
        availableWorkflows &&
        hasSubWorkflowCycle(draft.id, node.subWorkflowId, availableWorkflows)
      ) {
        return "errors.AGENT_PROFILE_VALIDATION_FAILED.workflowSubWorkflowCycle";
      }
    }
  }

  return null;
}

export function getWorkflowNodeTypeLabel(
  t: (key: string) => string,
  nodeType: WorkflowNodeType,
): string {
  switch (nodeType) {
    case "interactive":
      return t("studio.workflows.nodeTypeInteractive");
    case "agent":
      return t("studio.workflows.nodeTypeAgent");
    case "script":
      return t("studio.workflows.nodeTypeScript");
    case "approval":
      return t("studio.workflows.nodeTypeApproval");
    case "sub_workflow":
      return t("studio.workflows.nodeTypeSubWorkflow");
    case "child_issues":
      return t("studio.workflows.nodeTypeChildIssues");
  }
}

export function getWorkflowReportModeLabel(
  t: (key: string) => string,
  reportMode: WorkflowReportMode,
): string {
  switch (reportMode) {
    case "card":
      return t("studio.workflows.reportModeCard");
    case "comment":
      return t("studio.workflows.reportModeComment");
    case "none":
      return t("studio.workflows.reportModeNone");
  }
}

export function getWorkflowGateEvidenceModeLabel(
  t: (key: string) => string,
  mode: WorkflowGateEvidenceMode,
): string {
  switch (mode) {
    case "auto":
      return t("studio.workflows.gateEvidenceModeAuto");
    case "required":
      return t("studio.workflows.gateEvidenceModeRequired");
    case "disabled":
      return t("studio.workflows.gateEvidenceModeDisabled");
  }
}
