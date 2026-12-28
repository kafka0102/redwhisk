import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  resetAgentProfileModelsMemoryCacheForTests,
  writeCachedProfileModels,
} from "@/shared/agent-models/agent-profile-models-cache-store";
import type { AgentTeamRecord } from "@/shared/commands/agent-team-commands";
import { invokeCommand } from "@/shared/commands/command-client";
import type { ListAgentModelsResult } from "@/shared/commands/standalone-agent-session-commands";
import { I18nProvider } from "@/shared/i18n/i18n";
import { StudioTeamsPanel } from "./studio-teams-panel";

vi.mock("@/shared/commands/command-client", () => ({
  invokeCommand: vi.fn(),
}));

vi.mock("@/shared/toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

const invokeCommandMock = vi.mocked(invokeCommand);

function makeEmptyTeam(
  overrides: Partial<AgentTeamRecord> = {},
): AgentTeamRecord {
  return {
    id: 1,
    name: "轻量小队",
    description: "",
    isDefault: false,
    enableLeader: true,
    leaderMemberId: 999,
    maxDispatchRounds: 6,
    members: [],
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function makeCachedModels(modelId: string): ListAgentModelsResult {
  return {
    models: [
      {
        modelId,
        isDefault: false,
        supportedReasoningEfforts: [],
      },
    ],
    isReadOnly: false,
    capabilities: {
      modelTypeLabel: "Model",
      canShowModel: true,
      supportsModelSwitching: true,
      supportsReasoningEffort: false,
      supportsModes: false,
      supportsTuiResume: false,
    },
  };
}

describe("StudioTeams 成员模型 SWR 持久化缓存与保旧回退", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("重启后复用持久化缓存立即展示旧模型且无加载占位，后台刷新失败静默保旧，主动刷新失败保旧显错", async () => {
    const user = userEvent.setup();
    writeCachedProfileModels(11, makeCachedModels("cached-team-model"));
    resetAgentProfileModelsMemoryCacheForTests();

    let rejectBackground!: (reason: Error) => void;
    let rejectManual!: (reason: Error) => void;
    let probeCallCount = 0;

    invokeCommandMock.mockImplementation(async (command, args) => {
      switch (command) {
        case "list_agent_teams":
          return {
            teams: [
              makeEmptyTeam({
                id: 1,
                isDefault: true,
                members: [
                  {
                    id: 101,
                    teamId: 1,
                    name: "核心开发",
                    abbr: "核",
                    avatarColor: "#2563eb",
                    summary: "",
                    agentProfileId: 11,
                    defaultModel: null,
                    toolPermission: "read_write",
                    instructions: "",
                    sortOrder: 0,
                    requiredSkillIds: [],
                    availableSkillIds: [],
                    createdAt: 1,
                    updatedAt: 1,
                  },
                ],
              }),
            ],
          };
        case "list_agent_profiles":
          return {
            profiles: [
              {
                id: 11,
                name: "Claude",
                agentType: "claude",
                command: "claude",
                scope: "global",
                projectId: null,
                mode: "default",
                dangerous: false,
                defaultSkill: "",
                promptTemplate: "",
                del: 0,
                displayMode: "json",
                enabled: true,
                displayOrder: 0,
              },
            ],
          };
        case "list_saved_agent_skills":
          return { skills: [] };
        case "list_workflow_definitions":
          return { workflows: [] };
        case "list_agent_profile_models": {
          probeCallCount += 1;
          const input = (args as { input?: { forceRefresh?: boolean } })?.input;
          if (!input?.forceRefresh) {
            return new Promise((_resolve, reject) => {
              rejectBackground = reject;
            });
          }
          return new Promise((_resolve, reject) => {
            rejectManual = reject;
          });
        }
        default:
          return undefined;
      }
    });

    render(
      <I18nProvider fixedLocale="zh">
        <StudioTeamsPanel
          pendingTarget={{ teamId: 1, nonce: 1 }}
          onConsumePendingTarget={vi.fn()}
        />
      </I18nProvider>,
    );

    await user.click(await screen.findByRole("tab", { name: "成员配置 (1)" }));
    await user.click(screen.getByRole("combobox", { name: "默认模型" }));

    // 后台刷新仍挂起时，立即展示持久化缓存模型且不出现加载占位
    expect(
      screen.getByRole("option", { name: "cached-team-model" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("正在加载模型...")).toBeNull();
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "list_agent_profile_models",
      {
        input: { projectId: null, agentProfileId: 11, forceRefresh: false },
      },
    );
    expect(probeCallCount).toBe(1);

    // 后台自动刷新（forceRefresh: false）失败：静默不报红，旧模型仍保留
    await act(async () => {
      rejectBackground(new Error("team bg refresh failed"));
      await Promise.resolve();
    });
    expect(screen.queryByText(/team bg refresh failed/)).toBeNull();
    expect(screen.queryByText(/模型加载失败/)).toBeNull();
    expect(
      screen.getByRole("option", { name: "cached-team-model" }),
    ).toBeInTheDocument();

    // 主动点击「刷新模型」（forceRefresh: true）失败：保留旧模型且错误提示可见
    await user.click(screen.getByRole("button", { name: "刷新模型" }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith(
        "list_agent_profile_models",
        {
          input: { projectId: null, agentProfileId: 11, forceRefresh: true },
        },
      );
    });
    await act(async () => {
      rejectManual(new Error("team manual refresh failed"));
      await Promise.resolve();
    });
    expect(
      await screen.findByText("模型加载失败：team manual refresh failed"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "cached-team-model" }),
    ).toBeInTheDocument();
  });
});
