import { describe, expect, it } from "vitest";

import type {
  WorkflowDefinitionRecord,
  WorkflowNodeConfig,
} from "../../../shared/commands/workflow-commands";
import {
  clearInvalidNodeMembersForTeam,
  createDefaultWorkflowNode,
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
    subWorkflowId: null,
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
    expect(getWorkflowNodeTypeLabel(echo, "sub_workflow")).toBe(
      "studio.workflows.nodeTypeSubWorkflow",
    );
    expect(getWorkflowNodeTypeLabel(echo, "child_issues")).toBe(
      "studio.workflows.nodeTypeChildIssues",
    );
    expect(getWorkflowReportModeLabel(echo, "card")).toBe(
      "studio.workflows.reportModeCard",
    );
    expect(getWorkflowReportModeLabel(echo, "none")).toBe(
      "studio.workflows.reportModeNone",
    );
  });

  it("校验 sub_workflow 空选择、自环、传递环路以及 child_issues 默认字段", () => {
    const defaultNode = createDefaultWorkflowNode("默认", null, []);
    expect(defaultNode.subWorkflowId).toBeNull();

    const makeDraft = (
      nodes: WorkflowNodeConfig[],
      id = 10,
    ): WorkflowDraft => ({
      id,
      name: "父工作流",
      defaultTeamId: 1,
      templateKey: null,
      isDefault: false,
      nodes,
    });

    expect(
      validateWorkflowDraftErrorKey(
        makeDraft([
          makeNode({
            id: "sub",
            nodeType: "sub_workflow",
            subWorkflowId: null,
          }),
        ]),
      ),
    ).toBe(
      "errors.AGENT_PROFILE_VALIDATION_FAILED.workflowSubWorkflowRequired",
    );

    expect(
      validateWorkflowDraftErrorKey(
        makeDraft([
          makeNode({
            id: "sub",
            nodeType: "sub_workflow",
            subWorkflowId: 10,
          }),
        ]),
      ),
    ).toBe("errors.AGENT_PROFILE_VALIDATION_FAILED.workflowSubWorkflowCycle");

    const catalog: WorkflowDefinitionRecord[] = [
      {
        id: 10,
        name: "WF 10",
        defaultTeamId: 1,
        templateKey: null,
        isDefault: false,
        nodes: [],
        boundProjectNames: [],
        createdAt: 0,
        updatedAt: 0,
      },
      {
        id: 20,
        name: "WF 20",
        defaultTeamId: 1,
        templateKey: null,
        isDefault: false,
        nodes: [
          makeNode({
            id: "sub-back",
            nodeType: "sub_workflow",
            subWorkflowId: 10,
          }),
        ],
        boundProjectNames: [],
        createdAt: 0,
        updatedAt: 0,
      },
    ];
    expect(
      validateWorkflowDraftErrorKey(
        makeDraft([
          makeNode({
            id: "sub",
            nodeType: "sub_workflow",
            subWorkflowId: 20,
          }),
        ]),
        catalog,
      ),
    ).toBe("errors.AGENT_PROFILE_VALIDATION_FAILED.workflowSubWorkflowCycle");

    expect(
      validateWorkflowDraftErrorKey(
        makeDraft([makeNode({ id: "bar", nodeType: "child_issues" })]),
        catalog,
      ),
    ).toBeNull();

    // 校验空名称与菱形无环拓扑（visited 命中与非激活 sub_workflow 跳过）
    expect(
      validateWorkflowDraftErrorKey({
        ...makeDraft([makeNode({ id: "a", name: "A" })]),
        name: "   ",
      }),
    ).toBe("errors.AGENT_PROFILE_VALIDATION_FAILED.workflowNameRequired");

    const diamondCatalog: WorkflowDefinitionRecord[] = [
      {
        id: 30,
        name: "Leaf",
        defaultTeamId: 1,
        templateKey: null,
        isDefault: false,
        nodes: [
          makeNode({
            id: "off-sub",
            nodeType: "sub_workflow",
            enabled: false,
            subWorkflowId: 10,
          }),
        ],
        boundProjectNames: [],
        createdAt: 0,
        updatedAt: 0,
      },
      {
        id: 21,
        name: "Branch",
        defaultTeamId: 1,
        templateKey: null,
        isDefault: false,
        nodes: [
          makeNode({
            id: "to-leaf",
            nodeType: "sub_workflow",
            subWorkflowId: 30,
          }),
        ],
        boundProjectNames: [],
        createdAt: 0,
        updatedAt: 0,
      },
    ];
    expect(
      validateWorkflowDraftErrorKey(
        makeDraft(
          [
            makeNode({ id: "s1", nodeType: "sub_workflow", subWorkflowId: 21 }),
            makeNode({ id: "s2", nodeType: "sub_workflow", subWorkflowId: 30 }),
          ],
          0,
        ),
        diamondCatalog,
      ),
    ).toBeNull();

    // 同一节点内两次引用相同子树（触发 visited.has）
    const sharedDagCatalog: WorkflowDefinitionRecord[] = [
      ...diamondCatalog,
      {
        id: 22,
        name: "Hub",
        defaultTeamId: 1,
        templateKey: null,
        isDefault: false,
        nodes: [
          makeNode({ id: "a", nodeType: "sub_workflow", subWorkflowId: 30 }),
          makeNode({ id: "b", nodeType: "sub_workflow", subWorkflowId: 30 }),
        ],
        boundProjectNames: [],
        createdAt: 0,
        updatedAt: 0,
      },
    ];
    expect(
      validateWorkflowDraftErrorKey(
        makeDraft([
          makeNode({ id: "hub", nodeType: "sub_workflow", subWorkflowId: 22 }),
        ]),
        sharedDagCatalog,
      ),
    ).toBeNull();
  });
});
