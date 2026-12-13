import { describe, expect, it } from "vitest";

import type { WorkflowNodeConfig } from "../../../shared/commands/workflow-commands";
import {
  clearInvalidNodeMembersForTeam,
  getWorkflowNodeTypeLabel,
  getWorkflowReportModeLabel,
  removeWorkflowNodeAt,
  reorderWorkflowNodes,
  validateWorkflowDraftErrorKey,
  type WorkflowDraft,
} from "./workflow-draft-utils";

function makeNode(
  overrides: Partial<WorkflowNodeConfig> = {},
): WorkflowNodeConfig {
  return {
    id: "nd-1",
    name: "节点 1",
    nodeType: "agent",
    enabled: true,
    optional: false,
    rejectToNodeId: null,
    maxReworks: 1,
    reportMode: "card",
    instruction: "",
    teamMemberId: 101,
    modelOverride: null,
    requireConfirmAfter: false,
    command: "",
    timeoutSec: 300,
    approvalChecklist: "",
    ...overrides,
  };
}

describe("workflow-draft-utils", () => {
  it("重排边界与单节点删除保护", () => {
    const n1 = makeNode({ id: "a", name: "A" });
    const n2 = makeNode({ id: "b", name: "B", rejectToNodeId: "a" });
    const n3 = makeNode({ id: "c", name: "C", rejectToNodeId: "b" });
    expect(reorderWorkflowNodes([n1, n2], -1, 1).clearedRejectCount).toBe(0);
    expect(reorderWorkflowNodes([n1, n2], 0, 0).clearedRejectCount).toBe(0);
    expect(removeWorkflowNodeAt([n1], "a")).toHaveLength(1);
    const removed = removeWorkflowNodeAt([n1, n2, n3], "a");
    expect(removed).toHaveLength(2);
    expect(removed[1].rejectToNodeId).toBe("b");
    const validNode = makeNode({ id: "v", teamMemberId: 101 });
    const invalidNode = makeNode({ id: "i", teamMemberId: 999 });
    const cleared = clearInvalidNodeMembersForTeam(
      [validNode, invalidNode],
      new Set([101]),
    );
    expect(cleared[0].teamMemberId).toBe(101);
    expect(cleared[1].teamMemberId).toBeNull();
  });

  it("覆盖全部校验错误分支与标签映射辅助函数", () => {
    const n1 = makeNode({ id: "a", name: "A" });
    const baseDraft: WorkflowDraft = {
      id: 1,
      name: "ok",
      defaultTeamId: 1,
      templateKey: null,
      isDefault: false,
      nodes: [n1],
    };

    expect(validateWorkflowDraftErrorKey({ ...baseDraft, nodes: [] })).toBe(
      "errors.AGENT_PROFILE_VALIDATION_FAILED.workflowNodesRequired",
    );
    expect(
      validateWorkflowDraftErrorKey({
        ...baseDraft,
        nodes: [makeNode({ id: "a" }), makeNode({ id: "a" })],
      }),
    ).toBe("errors.AGENT_PROFILE_VALIDATION_FAILED.workflowNodeIdInvalid");
    expect(
      validateWorkflowDraftErrorKey({
        ...baseDraft,
        nodes: [makeNode({ id: "a", name: "   " })],
      }),
    ).toBe("errors.AGENT_PROFILE_VALIDATION_FAILED.workflowNodeNameRequired");
    expect(
      validateWorkflowDraftErrorKey({
        ...baseDraft,
        nodes: [makeNode({ id: "a", maxReworks: -1 })],
      }),
    ).toBe("errors.AGENT_PROFILE_VALIDATION_FAILED.workflowMaxReworksInvalid");
    expect(
      validateWorkflowDraftErrorKey({
        ...baseDraft,
        nodes: [makeNode({ id: "a", timeoutSec: 0 })],
      }),
    ).toBe("errors.AGENT_PROFILE_VALIDATION_FAILED.workflowTimeoutSecInvalid");
    expect(
      validateWorkflowDraftErrorKey({
        ...baseDraft,
        nodes: [makeNode({ id: "a", rejectToNodeId: "a" })],
      }),
    ).toBe(
      "errors.AGENT_PROFILE_VALIDATION_FAILED.workflowRejectTargetNotUpstream",
    );

    const echo = (key: string) => key;
    expect(getWorkflowNodeTypeLabel(echo, "interactive")).toBe(
      "studio.workflows.nodeTypeInteractive",
    );
    expect(getWorkflowNodeTypeLabel(echo, "approval")).toBe(
      "studio.workflows.nodeTypeApproval",
    );
    expect(getWorkflowReportModeLabel(echo, "card")).toBe(
      "studio.workflows.reportModeCard",
    );
    expect(getWorkflowReportModeLabel(echo, "none")).toBe(
      "studio.workflows.reportModeNone",
    );
  });
});
