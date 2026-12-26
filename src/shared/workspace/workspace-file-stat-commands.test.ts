import { beforeEach, describe, expect, it, vi } from "vitest";

import { invokeCommand } from "../commands/command-client";
import { statProjectWorktreeFiles } from "./workspace-file-stat-commands";

vi.mock("../commands/command-client", () => ({
  invokeCommand: vi.fn(),
}));

const invokeCommandMock = vi.mocked(invokeCommand);

beforeEach(() => {
  invokeCommandMock.mockReset();
  invokeCommandMock.mockResolvedValue({
    entries: [{ filePath: "src/main.ts", exists: true }],
  });
});

describe("statProjectWorktreeFiles", () => {
  it("invokes stat_project_worktree_files with omitted optional sessionId and workspacePath", async () => {
    await expect(
      statProjectWorktreeFiles({
        projectId: 1,
        filePaths: ["src/main.ts"],
      }),
    ).resolves.toEqual({
      entries: [{ filePath: "src/main.ts", exists: true }],
    });

    expect(invokeCommandMock).toHaveBeenCalledWith(
      "stat_project_worktree_files",
      {
        input: {
          projectId: 1,
          filePaths: ["src/main.ts"],
        },
      },
    );
  });

  it("forwards explicit sessionId and workspacePath when provided", async () => {
    await statProjectWorktreeFiles({
      projectId: 2,
      sessionId: 7,
      workspacePath: "/tmp/wt",
      filePaths: ["src/a.ts", "src/b.ts"],
    });

    expect(invokeCommandMock).toHaveBeenCalledWith(
      "stat_project_worktree_files",
      {
        input: {
          projectId: 2,
          sessionId: 7,
          workspacePath: "/tmp/wt",
          filePaths: ["src/a.ts", "src/b.ts"],
        },
      },
    );
  });
});
