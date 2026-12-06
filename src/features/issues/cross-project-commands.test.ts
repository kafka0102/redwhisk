import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../shared/commands/command-client", () => ({
  invokeCommand: vi.fn(),
}));

import { invokeCommand } from "../../shared/commands/command-client";
import { listProjectChangeRequests } from "./change-request-commands";
import { listIssues } from "./issue-commands";

const invokeMock = vi.mocked(invokeCommand);

describe("cross-project list commands", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue({});
  });

  it("listIssues 把 projectId: null 原样传给后端以聚合全部项目", async () => {
    await listIssues({ projectId: null, perStatusLimit: 20 });

    expect(invokeMock).toHaveBeenCalledWith(
      "list_issues",
      expect.objectContaining({ projectId: null, perStatusLimit: 20 }),
    );
  });

  it("listIssues 传具体 projectId 时保持单项目调用", async () => {
    await listIssues({ projectId: 7 });

    expect(invokeMock).toHaveBeenCalledWith(
      "list_issues",
      expect.objectContaining({ projectId: 7 }),
    );
  });

  it("listProjectChangeRequests 把 projectId: null 原样传给后端", async () => {
    await listProjectChangeRequests({ projectId: null, filter: "open" });

    expect(invokeMock).toHaveBeenCalledWith("list_project_change_requests", {
      projectId: null,
      filter: "open",
      viewerLogin: undefined,
    });
  });

  it("listProjectChangeRequests 传具体 projectId 时保持单项目调用", async () => {
    await listProjectChangeRequests({ projectId: 3 });

    expect(invokeMock).toHaveBeenCalledWith("list_project_change_requests", {
      projectId: 3,
      filter: undefined,
      viewerLogin: undefined,
    });
  });
});
