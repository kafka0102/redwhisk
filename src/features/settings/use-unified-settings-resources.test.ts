import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  listAgentProfiles,
  listProjectLabels,
  listSavedAgentSkills,
  reconcileSavedAgentSkills,
  refreshAgentSkills,
  saveAgentDisplayOrder,
  type AgentProfileRecord,
  type ProjectLabelRecord,
  type SavedAgentSkillRecord,
} from "./settings-commands";
import { useUnifiedSettingsResources } from "./use-unified-settings-resources";

vi.mock("./settings-commands", async () => {
  const actual = await vi.importActual<typeof import("./settings-commands")>(
    "./settings-commands",
  );
  return {
    ...actual,
    listAgentProfiles: vi.fn(),
    listProjectLabels: vi.fn(),
    listSavedAgentSkills: vi.fn(),
    reconcileSavedAgentSkills: vi.fn(),
    refreshAgentSkills: vi.fn(),
    saveAgentDisplayOrder: vi.fn(),
    deleteAgentProfile: vi.fn(),
    deleteProjectLabel: vi.fn(),
    deleteSavedAgentSkill: vi.fn(),
  };
});

function makeProfile(
  overrides: Partial<AgentProfileRecord>,
): AgentProfileRecord {
  return {
    id: 1,
    name: "Codex",
    agentType: "codex",
    command: "codex",
    scope: "global",
    projectId: null,
    mode: "full-access",
    dangerous: true,
    defaultSkill: "",
    promptTemplate: "",
    del: 0,
    displayMode: "json",
    enabled: true,
    displayOrder: 0,
    ...overrides,
  };
}

function makeLabel(overrides: Partial<ProjectLabelRecord>): ProjectLabelRecord {
  return {
    id: 1,
    name: "bug",
    scope: "global",
    projectId: null,
    color: "#E11D48",
    workflowSkill: null,
    del: 0,
    ...overrides,
  };
}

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
    vi.mocked(saveAgentDisplayOrder).mockResolvedValue(undefined);
  });

  it("无项目（selectedProjectId=null）时仅查询 global scope，且 effectiveScopeFilter 锁定为 global", async () => {
    vi.mocked(listAgentProfiles).mockResolvedValue({
      profiles: [
        makeProfile({ id: 10, name: "Global Codex", scope: "global" }),
      ],
    });
    vi.mocked(listProjectLabels).mockResolvedValue({
      labels: [makeLabel({ id: 20, name: "global-bug", scope: "global" })],
    });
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
      expect(result.current.profilesLoadState).toBe("ready");
      expect(result.current.labelsLoadState).toBe("ready");
      expect(result.current.skillsLoadState).toBe("ready");
    });

    expect(result.current.effectiveScopeFilter).toBe("global");
    expect(listAgentProfiles).toHaveBeenCalledTimes(1);
    expect(listAgentProfiles).toHaveBeenCalledWith({
      scope: "global",
      projectId: null,
    });
    expect(listProjectLabels).toHaveBeenCalledTimes(1);
    expect(listProjectLabels).toHaveBeenCalledWith({
      scope: "global",
      projectId: null,
    });
    expect(reconcileSavedAgentSkills).toHaveBeenCalledTimes(1);
    expect(reconcileSavedAgentSkills).toHaveBeenCalledWith({
      scope: "global",
      projectId: null,
    });
    expect(result.current.filteredProfiles).toHaveLength(1);
  });

  it("过滤态下（scopeFilter=global）拖拽排序不丢失 project scope 与隐藏行顺序", async () => {
    vi.mocked(listAgentProfiles).mockImplementation(async ({ scope }) => {
      if (scope === "project") {
        return {
          profiles: [
            makeProfile({
              id: 1,
              name: "Proj Agent",
              scope: "project",
              projectId: 7,
              displayOrder: 0,
            }),
            makeProfile({
              id: 3,
              name: "Proj DeepSeek",
              agentType: "deepseek",
              scope: "project",
              projectId: 7,
              displayOrder: 2,
            }),
          ],
        };
      }
      return {
        profiles: [
          makeProfile({
            id: 2,
            name: "Global A",
            scope: "global",
            displayOrder: 1,
          }),
          makeProfile({
            id: 4,
            name: "Global B",
            scope: "global",
            displayOrder: 3,
          }),
        ],
      };
    });
    vi.mocked(listProjectLabels).mockResolvedValue({ labels: [] });
    vi.mocked(listSavedAgentSkills).mockResolvedValue({ skills: [] });

    const { result } = renderHook(() =>
      useUnifiedSettingsResources({
        selectedProjectId: 7,
        activeSection: "agents",
        scopeFilter: "global",
        confirm: vi.fn().mockResolvedValue(true),
      }),
    );

    await waitFor(() => {
      expect(result.current.profilesLoadState).toBe("ready");
    });

    expect(result.current.filteredProfiles.map((item) => item.id)).toEqual([
      2, 4,
    ]);

    await act(async () => {
      await result.current.handleReorderProfiles([4, 2]);
    });

    expect(saveAgentDisplayOrder).toHaveBeenCalledWith({
      profileIds: [1, 4, 3, 2],
    });
  });
});
