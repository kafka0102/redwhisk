import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCommandMock = vi.fn();

vi.mock("./command-client", () => ({
  invokeCommand: (...args: unknown[]) => invokeCommandMock(...args),
}));

import {
  deleteProjectLabel,
  getProjectLabelDeleteImpact,
  listProjectLabels,
  saveProjectLabel,
  type ProjectLabelRecord,
} from "./label-commands";

describe("label-commands", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
  });

  it("calls list_project_labels with optional input", async () => {
    const label: ProjectLabelRecord = {
      id: 1,
      name: "feature",
      scope: "global",
      projectId: null,
      color: "#2563EB",
      workflowSkill: "tdd",
      workflowIds: [10],
      skillIds: [20],
      del: 0,
      issueStats: { total: 4, open: 2, running: 1 },
    };
    invokeCommandMock.mockResolvedValueOnce({ labels: [label] });
    expect(await listProjectLabels()).toEqual({ labels: [label] });
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "list_project_labels",
      undefined,
    );

    invokeCommandMock.mockResolvedValueOnce({ labels: [label] });
    expect(
      await listProjectLabels({ scope: "global", projectId: null }),
    ).toEqual({
      labels: [label],
    });
    expect(invokeCommandMock).toHaveBeenCalledWith("list_project_labels", {
      input: { scope: "global", projectId: null },
    });
  });

  it("calls save_project_label, get_project_label_delete_impact, and delete_project_label", async () => {
    const saved: ProjectLabelRecord = {
      id: 2,
      name: "bug",
      scope: "global",
      projectId: null,
      color: "#B42318",
      workflowSkill: "tdd",
      workflowIds: [1, 2],
      skillIds: [3],
      del: 0,
      issueStats: { total: 0, open: 0, running: 0 },
    };
    const saveInput = {
      name: "bug",
      color: "#B42318",
      workflowIds: [1, 2],
      skillIds: [3],
    };
    invokeCommandMock.mockResolvedValueOnce(saved);
    expect(await saveProjectLabel(saveInput)).toEqual(saved);
    expect(invokeCommandMock).toHaveBeenCalledWith("save_project_label", {
      input: saveInput,
    });

    const impact = {
      labelId: 2,
      workflowNames: ["标准研发交付"],
      skillNames: ["tdd"],
      issueStats: { total: 3, open: 2, running: 1 },
    };
    invokeCommandMock.mockResolvedValueOnce(impact);
    expect(await getProjectLabelDeleteImpact({ id: 2 })).toEqual(impact);
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "get_project_label_delete_impact",
      { input: { id: 2 } },
    );

    invokeCommandMock.mockRejectedValueOnce({
      code: "AGENT_PROFILE_VALIDATION_FAILED",
      message: "Label not found.",
      reason: "labelNotFound",
    });
    await expect(deleteProjectLabel({ id: 999 })).rejects.toMatchObject({
      code: "AGENT_PROFILE_VALIDATION_FAILED",
      reason: "labelNotFound",
    });
    expect(invokeCommandMock).toHaveBeenCalledWith("delete_project_label", {
      input: { id: 999 },
    });
  });
});
