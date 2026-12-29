import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useAgentProfileModelsCache } from "@/shared/agent-models/use-agent-profile-models-cache";
import { invokeCommand } from "@/shared/commands/command-client";
import { I18nProvider } from "@/shared/i18n/i18n";
import { selectShadcnOption } from "@/test/select-helpers";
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

function wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider fixedLocale="zh">{children}</I18nProvider>;
}

describe("useTeamProfileModels 并发复用与卸载防护", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("卸载后 resolve/reject 不更新状态", async () => {
    const resolvers: Array<{
      res: (v: unknown) => void;
      rej: (e: Error) => void;
    }> = [];
    invokeCommandMock.mockImplementation((cmd) => {
      if (cmd === "list_agent_profile_models") {
        return new Promise((res, rej) => {
          resolvers.push({ res, rej });
        });
      }
      return Promise.resolve(undefined);
    });

    const m1 = renderHook(() => useAgentProfileModelsCache(), { wrapper });
    let mp1!: Promise<unknown>;
    act(() => {
      mp1 = m1.result.current.ensureProfileModels(11);
    });
    expect(resolvers).toHaveLength(1);
    m1.unmount();
    await act(async () => {
      resolvers[0]!.res({ models: [], isReadOnly: false, capabilities: null });
      await mp1;
    });

    const m2 = renderHook(() => useAgentProfileModelsCache(), { wrapper });
    let mp2!: Promise<unknown>;
    act(() => {
      mp2 = m2.result.current.ensureProfileModels(11);
    });
    expect(resolvers).toHaveLength(2);
    m2.unmount();
    await act(async () => {
      resolvers[1]!.rej(new Error("unmount model err"));
      await mp2;
    });
  });

  it("forceRefresh 覆盖旧请求时不回写过期结果", async () => {
    const resolvers: Array<{
      res: (v: unknown) => void;
      rej: (e: Error) => void;
    }> = [];
    invokeCommandMock.mockImplementation((cmd) => {
      if (cmd === "list_agent_profile_models") {
        return new Promise((res, rej) => {
          resolvers.push({ res, rej });
        });
      }
      return Promise.resolve(undefined);
    });

    const m3 = renderHook(() => useAgentProfileModelsCache(), { wrapper });
    let staleRes!: Promise<unknown>;
    let freshRes!: Promise<unknown>;
    act(() => {
      staleRes = m3.result.current.ensureProfileModels(11, false);
      freshRes = m3.result.current.ensureProfileModels(11, true);
    });
    expect(resolvers).toHaveLength(2);
    await act(async () => {
      resolvers[0]!.res({ models: [], isReadOnly: false, capabilities: null });
      resolvers[1]!.res({
        models: [
          {
            modelId: "fresh",
            isDefault: true,
            supportedReasoningEfforts: [],
          },
        ],
        isReadOnly: false,
        capabilities: null,
      });
      await Promise.all([staleRes, freshRes]);
    });
    expect(
      m3.result.current.getCachedEntry(11)?.result?.models[0]?.modelId,
    ).toBe("fresh");

    let staleRej!: Promise<unknown>;
    let freshRej!: Promise<unknown>;
    act(() => {
      staleRej = m3.result.current.ensureProfileModels(12, false);
      freshRej = m3.result.current.ensureProfileModels(12, true);
    });
    expect(resolvers).toHaveLength(4);
    await act(async () => {
      resolvers[2]!.rej(new Error("stale err"));
      resolvers[3]!.res({ models: [], isReadOnly: false, capabilities: null });
      await Promise.all([staleRej, freshRej]);
    });
    expect(m3.result.current.getCachedEntry(12)?.status).toBe("ready");
  });

  it("成员 A 模型探测挂起期间成员 B 选择同智能体时复用同一 Promise 并带出默认模型", async () => {
    const user = userEvent.setup();
    let modelProbeCalls = 0;
    let resolveModels!: (v: unknown) => void;
    invokeCommandMock.mockImplementation(async (cmd) => {
      switch (cmd) {
        case "list_agent_teams":
          return {
            teams: [
              {
                id: 1,
                name: "小队A",
                description: "",
                isDefault: true,
                enableLeader: false,
                leaderMemberId: null,
                maxDispatchRounds: 6,
                createdAt: 1,
                updatedAt: 1,
                members: [
                  {
                    id: 101,
                    teamId: 1,
                    name: "成员甲",
                    abbr: "甲",
                    avatarColor: "#2563eb",
                    summary: "",
                    agentProfileId: null,
                    defaultModel: null,
                    toolPermission: "read_write",
                    instructions: "",
                    sortOrder: 0,
                    requiredSkillIds: [],
                    availableSkillIds: [],
                    createdAt: 1,
                    updatedAt: 1,
                  },
                  {
                    id: 102,
                    teamId: 1,
                    name: "成员乙",
                    abbr: "乙",
                    avatarColor: "#0f766e",
                    summary: "",
                    agentProfileId: null,
                    defaultModel: null,
                    toolPermission: "read_write",
                    instructions: "",
                    sortOrder: 1,
                    requiredSkillIds: [],
                    availableSkillIds: [],
                    createdAt: 1,
                    updatedAt: 1,
                  },
                ],
              },
            ],
          };
        case "list_agent_profiles":
          return {
            profiles: [
              {
                id: 11,
                name: "Claude Architect",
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
        case "list_agent_profile_models":
          modelProbeCalls += 1;
          return new Promise((res) => {
            resolveModels = res;
          });
        default:
          return undefined;
      }
    });

    render(
      <I18nProvider fixedLocale="zh">
        <StudioTeamsPanel />
      </I18nProvider>,
    );
    await user.click(
      await screen.findByRole("button", { name: "查看小队 小队A" }),
    );
    await user.click(screen.getByRole("tab", { name: "成员配置 (2)" }));

    await selectShadcnOption(user, screen, "智能体", "Claude Architect");
    await user.click(screen.getByRole("button", { name: /^成员乙/ }));
    await selectShadcnOption(user, screen, "智能体", "Claude Architect");
    expect(modelProbeCalls).toBe(1);

    resolveModels({
      models: [
        {
          modelId: "claude-opus-4",
          isDefault: true,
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
    });
    await waitFor(() => {
      expect(
        screen.getByRole("combobox", { name: "默认模型" }),
      ).toHaveTextContent("claude-opus-4");
    });
    expect(modelProbeCalls).toBe(1);
  });
});
