import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  listSavedAgentSkills,
  reconcileSavedAgentSkills,
  refreshAgentSkills,
  type SavedAgentSkillRecord,
} from "./settings-commands";
import { useUnifiedSettingsResources } from "./use-unified-settings-resources";

vi.mock("./settings-commands", async () => {
  const actual = await vi.importActual<typeof import("./settings-commands")>(
    "./settings-commands",
  );
  return {
    ...actual,
    listSavedAgentSkills: vi.fn(),
    reconcileSavedAgentSkills: vi.fn(),
    refreshAgentSkills: vi.fn(),
    deleteSavedAgentSkill: vi.fn(),
  };
});

function makeSkill(
  overrides: Partial<SavedAgentSkillRecord>,
): SavedAgentSkillRecord {
  return {
    id: 1,
    name: "research",
    scope: "global",
    projectId: null,
    skillPaths: [],
    sourceKind: "local",
    sourceOrigin: "local_scan",
    sourceUrl: null,
    managedPath: null,
    contentSha256: null,
    summary: "",
    ...overrides,
  };
}

describe("useUnifiedSettingsResources", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(reconcileSavedAgentSkills).mockResolvedValue({ changedCount: 0 });
    vi.mocked(refreshAgentSkills).mockResolvedValue({ changedCount: 0 });
  });

  it("无项目（selectedProjectId=null）时仅查询 global scope，且 effectiveScopeFilter 锁定为 global", async () => {
    vi.mocked(listSavedAgentSkills).mockResolvedValue({
      skills: [makeSkill({ id: 30, name: "global-skill", scope: "global" })],
    });

    const { result } = renderHook(() =>
      useUnifiedSettingsResources({
        selectedProjectId: null,
        activeSection: "skills",
        scopeFilter: "all",
        confirm: vi.fn().mockResolvedValue(true),
      }),
    );

    await waitFor(() => {
      expect(result.current.skillsLoadState).toBe("ready");
    });

    expect(result.current.effectiveScopeFilter).toBe("global");
    expect(reconcileSavedAgentSkills).toHaveBeenCalledTimes(1);
    expect(reconcileSavedAgentSkills).toHaveBeenCalledWith({
      scope: "global",
      projectId: null,
    });
    expect(result.current.filteredSkills).toHaveLength(1);
  });
});
