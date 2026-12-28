import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSkillRecord } from "../../../shared/agent-skills/agent-skill-commands";
import type {
  SkillUsageRankingResponse,
  SkillUsageUpdatedEvent,
} from "../../../shared/agent-skills/skill-usage-commands";
import { useComposerTriggerMenu } from "./use-composer-trigger-menu";

const {
  mockUseAgentSkills,
  mockUseAgentSlashCommands,
  mockGetSkillUsageRanking,
  mockSubscribeSkillUsageUpdated,
  mockUnsubscribe,
} = vi.hoisted(() => ({
  mockUseAgentSkills: vi.fn(),
  mockUseAgentSlashCommands: vi.fn(),
  mockGetSkillUsageRanking: vi.fn(),
  mockSubscribeSkillUsageUpdated: vi.fn(),
  mockUnsubscribe: vi.fn(),
}));

vi.mock("../../../shared/agent-skills/use-agent-skills", () => ({
  useAgentSkills: mockUseAgentSkills,
}));

vi.mock("./use-agent-slash-commands", () => ({
  useAgentSlashCommands: mockUseAgentSlashCommands,
}));

vi.mock("../../../shared/agent-skills/skill-usage-commands", () => ({
  SKILL_USAGE_UPDATED_EVENT: "skill-usage-updated",
  getSkillUsageRanking: mockGetSkillUsageRanking,
  subscribeSkillUsageUpdated: mockSubscribeSkillUsageUpdated,
}));

function makeSkill(
  name: string,
  overrides: Partial<AgentSkillRecord> = {},
): AgentSkillRecord {
  return {
    name,
    path: `/repo/.agents/skills/${name}/SKILL.md`,
    agentType: "codex",
    scope: "global",
    projectId: null,
    sourceRoot: "/repo/.agents/skills",
    description: `${name} description`,
    userInvocable: true,
    disableModelInvocation: false,
    overridesGlobal: false,
    ...overrides,
  };
}

function makeRankingResponse(recentKeys: string[]): SkillUsageRankingResponse {
  return {
    scene: "session_composer",
    recentUsage: recentKeys.map((key, index) => ({
      skillKey: key,
      skillName: key,
      usageCount: recentKeys.length - index,
      lastUsedAt: 1000 - index,
    })),
    teamRoleSkills: [],
  };
}

describe("useComposerTriggerMenu usage ranking", () => {
  let usageEventHandler: ((event: SkillUsageUpdatedEvent) => void) | null =
    null;

  beforeEach(() => {
    vi.clearAllMocks();
    usageEventHandler = null;

    mockUseAgentSkills.mockReturnValue({
      skills: [
        makeSkill("alpha-proj", { scope: "project", projectId: 1 }),
        makeSkill("beta-global", { scope: "global" }),
        makeSkill("zeta-global", { scope: "global" }),
      ],
      isLoading: false,
      isRefreshing: false,
      error: null,
      refresh: vi.fn().mockResolvedValue(undefined),
    });

    mockUseAgentSlashCommands.mockReturnValue({
      commands: [],
      availability: "available",
      isLoading: false,
      error: null,
    });

    mockSubscribeSkillUsageUpdated.mockImplementation(
      (handler: (event: SkillUsageUpdatedEvent) => void) => {
        usageEventHandler = handler;
        return mockUnsubscribe;
      },
    );
  });

  it("loads session_composer ranking on mount and orders the $ skill menu accordingly", async () => {
    mockGetSkillUsageRanking.mockResolvedValue(
      makeRankingResponse(["zeta-global"]),
    );
    const textareaRef = { current: null };

    const { result, unmount } = renderHook(() =>
      useComposerTriggerMenu({
        textareaRef,
        value: "$",
        onChangeValue: vi.fn(),
        agentType: "codex",
        projectId: 1,
      }),
    );

    await waitFor(() => {
      expect(result.current.menuProps.skills.map((item) => item.name)).toEqual([
        "zeta-global",
        "alpha-proj",
        "beta-global",
      ]);
    });

    expect(mockGetSkillUsageRanking).toHaveBeenCalledTimes(1);
    expect(mockGetSkillUsageRanking).toHaveBeenCalledWith({
      scene: "session_composer",
    });
    expect(mockSubscribeSkillUsageUpdated).toHaveBeenCalledTimes(1);

    unmount();
    expect(mockUnsubscribe).toHaveBeenCalledTimes(1);
  });

  it("refreshes and re-ranks only for session_composer updates and ignores issue_launch updates", async () => {
    mockGetSkillUsageRanking
      .mockResolvedValueOnce(makeRankingResponse(["beta-global"]))
      .mockResolvedValueOnce(makeRankingResponse(["zeta-global"]));
    const textareaRef = { current: null };

    const { result } = renderHook(() =>
      useComposerTriggerMenu({
        textareaRef,
        value: "$",
        onChangeValue: vi.fn(),
        agentType: "codex",
        projectId: 1,
      }),
    );

    await waitFor(() => {
      expect(result.current.menuProps.skills.map((item) => item.name)).toEqual([
        "beta-global",
        "alpha-proj",
        "zeta-global",
      ]);
    });

    act(() => {
      usageEventHandler?.({ scene: "issue_launch" });
    });
    expect(mockGetSkillUsageRanking).toHaveBeenCalledTimes(1);
    expect(result.current.menuProps.skills.map((item) => item.name)).toEqual([
      "beta-global",
      "alpha-proj",
      "zeta-global",
    ]);

    act(() => {
      usageEventHandler?.({ scene: "session_composer" });
    });

    await waitFor(() => {
      expect(result.current.menuProps.skills.map((item) => item.name)).toEqual([
        "zeta-global",
        "alpha-proj",
        "beta-global",
      ]);
    });
    expect(mockGetSkillUsageRanking).toHaveBeenCalledTimes(2);
  });

  it("does not fetch usage ranking or subscribe to updates when disabled", () => {
    mockGetSkillUsageRanking.mockResolvedValue(
      makeRankingResponse(["zeta-global"]),
    );
    const textareaRef = { current: null };

    renderHook(() =>
      useComposerTriggerMenu({
        textareaRef,
        value: "$",
        onChangeValue: vi.fn(),
        disabled: true,
        agentType: "codex",
        projectId: 1,
      }),
    );

    expect(mockGetSkillUsageRanking).not.toHaveBeenCalled();
    expect(mockSubscribeSkillUsageUpdated).not.toHaveBeenCalled();
  });
});
