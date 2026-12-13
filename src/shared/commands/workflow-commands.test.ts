import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCommandMock = vi.fn();

vi.mock("./command-client", () => ({
  invokeCommand: (...args: unknown[]) => invokeCommandMock(...args),
}));

import {
  createWorkflowFromTemplate,
  deleteWorkflowDefinition,
  duplicateWorkflowDefinition,
  getWorkflowDefinition,
  getWorkflowDeleteImpact,
  getWorkflowExecutionSnapshot,
  listWorkflowDefinitions,
  listWorkflowTemplates,
  saveWorkflowDefinition,
  setDefaultWorkflowDefinition,
} from "./workflow-commands";

describe("workflow-commands", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
  });

  it("calls list_workflow_templates, list_workflow_definitions, and get_workflow_definition", async () => {
    const templates = {
      templates: [{ key: "fullstack", name: "标准研发交付" }],
    };
    invokeCommandMock.mockResolvedValueOnce(templates);
    expect(await listWorkflowTemplates()).toEqual(templates);
    expect(invokeCommandMock).toHaveBeenCalledWith("list_workflow_templates");

    const workflows = { workflows: [{ id: 1, name: "标准研发交付" }] };
    invokeCommandMock.mockResolvedValueOnce(workflows);
    expect(await listWorkflowDefinitions()).toEqual(workflows);
    expect(invokeCommandMock).toHaveBeenCalledWith("list_workflow_definitions");

    const workflow = { id: 1, name: "标准研发交付" };
    invokeCommandMock.mockResolvedValueOnce(workflow);
    expect(await getWorkflowDefinition({ id: 1 })).toEqual(workflow);
    expect(invokeCommandMock).toHaveBeenCalledWith("get_workflow_definition", {
      input: { id: 1 },
    });
  });

  it("calls create, save, duplicate, and set_default workflow commands", async () => {
    const created = { id: 2, name: "空白流水线" };
    invokeCommandMock.mockResolvedValueOnce(created);
    expect(
      await createWorkflowFromTemplate({
        templateKey: "blank",
        name: "自定义",
        defaultTeamId: 1,
      }),
    ).toEqual(created);
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "create_workflow_from_template",
      {
        input: {
          templateKey: "blank",
          name: "自定义",
          defaultTeamId: 1,
        },
      },
    );

    invokeCommandMock.mockResolvedValueOnce(created);
    const saveInput = {
      id: 2,
      name: "更新后",
      defaultTeamId: 1,
      nodes: [],
    };
    expect(await saveWorkflowDefinition(saveInput)).toEqual(created);
    expect(invokeCommandMock).toHaveBeenCalledWith("save_workflow_definition", {
      input: saveInput,
    });

    invokeCommandMock.mockResolvedValueOnce(created);
    await duplicateWorkflowDefinition({ id: 2 });
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "duplicate_workflow_definition",
      { input: { id: 2 } },
    );

    invokeCommandMock.mockResolvedValueOnce(created);
    await setDefaultWorkflowDefinition({ id: 2 });
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "set_default_workflow_definition",
      { input: { id: 2 } },
    );
  });

  it("calls delete impact, delete, and execution snapshot and propagates errors", async () => {
    const impact = {
      workflowId: 1,
      isLastWorkflow: true,
      isDefault: true,
      boundProjectNames: ["redwhisk"],
      boundLabelNames: ["feature"],
    };
    invokeCommandMock.mockResolvedValueOnce(impact);
    expect(await getWorkflowDeleteImpact({ id: 1 })).toEqual(impact);
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "get_workflow_delete_impact",
      { input: { id: 1 } },
    );

    const snapshot = {
      workflow: { id: 1 },
      team: { id: 1 },
      members: [],
    };
    invokeCommandMock.mockResolvedValueOnce(snapshot);
    expect(await getWorkflowExecutionSnapshot()).toEqual(snapshot);
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "get_workflow_execution_snapshot",
      { input: {} },
    );

    invokeCommandMock.mockRejectedValueOnce({
      code: "AGENT_PROFILE_VALIDATION_FAILED",
      message: "At least one workflow definition must remain.",
      reason: "lastWorkflowCannotDelete",
    });
    await expect(deleteWorkflowDefinition({ id: 1 })).rejects.toMatchObject({
      code: "AGENT_PROFILE_VALIDATION_FAILED",
      reason: "lastWorkflowCannotDelete",
    });
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "delete_workflow_definition",
      { input: { id: 1 } },
    );
  });
});
