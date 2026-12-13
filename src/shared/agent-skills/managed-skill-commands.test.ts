import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCommandMock = vi.fn();

vi.mock("../commands/command-client", () => ({
  invokeCommand: (...args: unknown[]) => invokeCommandMock(...args),
}));

import {
  deleteSavedAgentSkill,
  getSavedAgentSkillDeleteImpact,
  installSkillFromGit,
  installSkillFromZip,
  listSessionSkillReceipts,
  readSavedAgentSkillContent,
  saveSavedAgentSkill,
  updateManagedSkill,
  updateManagedSkillContent,
} from "./managed-skill-commands";

describe("managed-skill-commands", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
  });

  it("installSkillFromGit and installSkillFromZip forward inputs to Tauri commands", async () => {
    const installResult = {
      outcome: "installed" as const,
      skill: null,
      message: null,
    };
    invokeCommandMock
      .mockResolvedValueOnce(installResult)
      .mockResolvedValueOnce(installResult);

    await expect(
      installSkillFromGit({
        sourceUrl: "https://github.com/org/repo/tree/main/skills/demo",
        conflictPolicy: "overwrite",
      }),
    ).resolves.toBe(installResult);
    await expect(
      installSkillFromZip({
        zipPath: "/tmp/demo.zip",
        conflictPolicy: "rename",
      }),
    ).resolves.toBe(installResult);

    expect(invokeCommandMock).toHaveBeenNthCalledWith(
      1,
      "install_skill_from_git",
      {
        input: {
          sourceUrl: "https://github.com/org/repo/tree/main/skills/demo",
          conflictPolicy: "overwrite",
        },
      },
    );
    expect(invokeCommandMock).toHaveBeenNthCalledWith(
      2,
      "install_skill_from_zip",
      {
        input: {
          zipPath: "/tmp/demo.zip",
          conflictPolicy: "rename",
        },
      },
    );
  });

  it("updateManagedSkill, content commands, and delete impact invoke expected commands", async () => {
    const updateRes = {
      updated: true,
      previousSha256: "a",
      currentSha256: "b",
    };
    const contentRes = {
      skillId: 3,
      content: "# Skill",
      editable: true,
      resolvedPath: "/data/skills/demo/SKILL.md",
      contentSha256: "b",
    };
    const editRes = { content: "# Edited" };
    const impactRes = {
      skillId: 3,
      sourceKind: "managed" as const,
      location: "/data/skills/demo",
      labelRefs: ["ops"],
      teamMemberRefs: [],
    };
    invokeCommandMock
      .mockResolvedValueOnce(updateRes)
      .mockResolvedValueOnce(contentRes)
      .mockResolvedValueOnce(editRes)
      .mockResolvedValueOnce(impactRes);

    await expect(updateManagedSkill({ id: 3 })).resolves.toBe(updateRes);
    await expect(readSavedAgentSkillContent({ id: 3 })).resolves.toBe(
      contentRes,
    );
    await expect(
      updateManagedSkillContent({ id: 3, content: "# Edited" }),
    ).resolves.toBe(editRes);
    await expect(getSavedAgentSkillDeleteImpact({ id: 3 })).resolves.toBe(
      impactRes,
    );

    expect(invokeCommandMock).toHaveBeenNthCalledWith(
      1,
      "update_managed_skill",
      { input: { id: 3 } },
    );
    expect(invokeCommandMock).toHaveBeenNthCalledWith(
      2,
      "read_saved_agent_skill_content",
      { input: { id: 3 } },
    );
    expect(invokeCommandMock).toHaveBeenNthCalledWith(
      3,
      "update_managed_skill_content",
      { input: { id: 3, content: "# Edited" } },
    );
    expect(invokeCommandMock).toHaveBeenNthCalledWith(
      4,
      "get_saved_agent_skill_delete_impact",
      { input: { id: 3 } },
    );
  });

  it("listSessionSkillReceipts forwards sessionId to list_session_skill_receipts", async () => {
    const receiptsRes = { receipts: [] };
    invokeCommandMock.mockResolvedValueOnce(receiptsRes);

    await expect(listSessionSkillReceipts({ sessionId: 42 })).resolves.toBe(
      receiptsRes,
    );
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "list_session_skill_receipts",
      { input: { sessionId: 42 } },
    );
  });

  it("saveSavedAgentSkill and deleteSavedAgentSkill forward inputs to Tauri commands", async () => {
    const saved = { id: 9, name: "demo" };
    invokeCommandMock
      .mockResolvedValueOnce(saved)
      .mockResolvedValueOnce(undefined);

    await expect(
      saveSavedAgentSkill({
        name: "demo",
        scope: "global",
        projectId: null,
        skillPaths: [{ agentType: "codex", path: "/tmp/demo" }],
      }),
    ).resolves.toBe(saved);
    await expect(deleteSavedAgentSkill({ id: 9 })).resolves.toBeUndefined();

    expect(invokeCommandMock).toHaveBeenNthCalledWith(
      1,
      "save_saved_agent_skill",
      {
        input: {
          name: "demo",
          scope: "global",
          projectId: null,
          skillPaths: [{ agentType: "codex", path: "/tmp/demo" }],
        },
      },
    );
    expect(invokeCommandMock).toHaveBeenNthCalledWith(
      2,
      "delete_saved_agent_skill",
      { input: { id: 9 } },
    );
  });
});
