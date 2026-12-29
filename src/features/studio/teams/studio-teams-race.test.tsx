import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup } from "@testing-library/react";

import type { AgentTeamRecord } from "@/shared/commands/agent-team-commands";
import { invokeCommand } from "@/shared/commands/command-client";
import { I18nProvider } from "@/shared/i18n/i18n";
import { selectShadcnOption } from "@/test/select-helpers";
import { StudioTeamsPanel } from "./studio-teams-panel";
import { useStudioTeams } from "./use-studio-teams";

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

function makeTeam(overrides: Partial<AgentTeamRecord> = {}): AgentTeamRecord {
  return {
    id: 1,
    name: "小队A",
    description: "",
    isDefault: false,
    enableLeader: false,
    leaderMemberId: null,
    maxDispatchRounds: 6,
    members: [
      {
        id: 101,
        teamId: 1,
        name: "成员甲",
        abbr: "甲",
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
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function makeModelsResult(modelId = "claude-opus-4") {
  return {
    models: [
      {
        modelId,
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
  };
}

describe("StudioTeams 详情代际隔离与空草稿防护", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("模型探测挂起期间返回列表或重开同小队时，旧探测 resolve 不崩溃且不回魂覆盖模型", async () => {
    const user = userEvent.setup();
    let resolveModels!: (v: unknown) => void;
    invokeCommandMock.mockImplementation(async (cmd) => {
      switch (cmd) {
        case "list_agent_teams":
          return { teams: [makeTeam()] };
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
        case "list_agent_profile_models":
          return new Promise((res) => {
            resolveModels = res;
          });
        default:
          return undefined;
      }
    });

    const r1 = render(
      <I18nProvider fixedLocale="zh">
        <StudioTeamsPanel />
      </I18nProvider>,
    );

    // 1. 触发模型探测后点击返回，旧探测 resolve 不抛出异常且停在列表
    await user.click(
      await screen.findByRole("button", { name: "查看小队 小队A" }),
    );
    await user.click(screen.getByRole("tab", { name: "成员配置 (1)" }));
    await selectShadcnOption(user, screen, "智能体", "未指定");
    await selectShadcnOption(user, screen, "智能体", "Claude");
    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(
      screen.getByRole("button", { name: /新建小队/ }),
    ).toBeInTheDocument();

    await act(async () => {
      resolveModels(makeModelsResult("stale-model"));
    });
    expect(
      screen.getByRole("button", { name: /新建小队/ }),
    ).toBeInTheDocument();
    r1.unmount();

    // 2. 切到新挂起探测 -> 返回 -> 迅速重开同一小队，旧探测 resolve 不覆盖成员默认模型
    invokeCommandMock.mockImplementation(async (cmd) => {
      if (cmd === "list_agent_profile_models") {
        return new Promise((res) => {
          resolveModels = res;
        });
      }
      if (cmd === "list_agent_teams") return { teams: [makeTeam()] };
      if (cmd === "list_agent_profiles") {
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
      }
      if (cmd === "list_saved_agent_skills") return { skills: [] };
      if (cmd === "list_workflow_definitions") return { workflows: [] };
      return undefined;
    });

    const r2 = render(
      <I18nProvider fixedLocale="zh">
        <StudioTeamsPanel />
      </I18nProvider>,
    );
    await user.click(
      await screen.findByRole("button", {
        name: "查看小队 小队A",
      }),
    );
    await user.click(screen.getByRole("tab", { name: "成员配置 (1)" }));
    await selectShadcnOption(user, screen, "智能体", "未指定");
    await selectShadcnOption(user, screen, "智能体", "Claude");
    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(screen.getByRole("button", { name: "查看小队 小队A" }));
    await user.click(screen.getByRole("tab", { name: "成员配置 (1)" }));

    await act(async () => {
      resolveModels(makeModelsResult("ghost-model"));
    });
    expect(
      screen.getByRole("combobox", { name: "默认模型" }),
    ).not.toHaveTextContent("ghost-model");
    expect(screen.getByRole("button", { name: "保存" })).toHaveAttribute(
      "data-dirty",
      "false",
    );
    r2.unmount();
  });

  it("设为默认、保存与复制挂起期间返回列表时，旧请求 resolve 不拉回详情且 draft 保持为 null", async () => {
    const user = userEvent.setup();
    let resolveAction!: (v: unknown) => void;
    let currentCmd = "";
    invokeCommandMock.mockImplementation(async (cmd) => {
      if (
        cmd === "set_default_agent_team" ||
        cmd === "save_agent_team" ||
        cmd === "duplicate_agent_team"
      ) {
        currentCmd = cmd;
        return new Promise((res) => {
          resolveAction = res;
        });
      }
      if (cmd === "list_agent_teams") return { teams: [makeTeam()] };
      if (cmd === "list_agent_profiles") return { profiles: [] };
      if (cmd === "list_saved_agent_skills") return { skills: [] };
      if (cmd === "list_workflow_definitions") return { workflows: [] };
      return undefined;
    });

    const { result } = renderHook(() => useStudioTeams(), { wrapper });
    await waitFor(() => expect(result.current.loadState).toBe("ready"));

    // setDefaultTeam 挂起 -> backToList -> resolve
    act(() => result.current.openTeamDetail(1));
    let pending = act(async () => {
      const p = result.current.setDefaultTeam(1);
      result.current.backToList();
      resolveAction(makeTeam({ isDefault: true }));
      await p;
    });
    await pending;
    expect(currentCmd).toBe("set_default_agent_team");
    expect(result.current.viewMode).toBe("list");
    expect(result.current.draft).toBeNull();

    // saveCurrentTeam 挂起 -> backToList -> resolve
    act(() => result.current.openTeamDetail(1));
    pending = act(async () => {
      const p = result.current.saveCurrentTeam();
      result.current.backToList();
      resolveAction(makeTeam({ name: "已保存" }));
      await p;
    });
    await pending;
    expect(currentCmd).toBe("save_agent_team");
    expect(result.current.viewMode).toBe("list");
    expect(result.current.draft).toBeNull();

    // duplicateTeam 挂起 -> backToList -> resolve
    act(() => result.current.openTeamDetail(1));
    pending = act(async () => {
      const p = result.current.duplicateTeam(1);
      result.current.backToList();
      resolveAction(makeTeam({ id: 2, name: "副本" }));
      await p;
    });
    await pending;
    expect(currentCmd).toBe("duplicate_agent_team");
    expect(result.current.viewMode).toBe("list");
    expect(result.current.draft).toBeNull();

    // UI 路径：点击按钮后点击返回
    const r3 = render(
      <I18nProvider fixedLocale="zh">
        <StudioTeamsPanel />
      </I18nProvider>,
    );
    await user.click(
      await screen.findByRole("button", { name: "查看小队 小队A" }),
    );
    await user.click(screen.getByRole("checkbox", { name: /启用可选 Leader/ }));
    expect(
      screen.getByRole("combobox", { name: "指定 Leader 成员" }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "设为默认" }));
    await user.click(screen.getByRole("button", { name: "返回" }));
    await act(async () => {
      resolveAction(makeTeam({ isDefault: true }));
    });
    expect(
      screen.getByRole("button", { name: /新建小队/ }),
    ).toBeInTheDocument();
    r3.unmount();
  });

  it("draft 为 null 时 updateMember 与 setDefaultTeam 安全短路不崩溃", async () => {
    invokeCommandMock.mockImplementation(async (cmd) => {
      if (cmd === "list_agent_teams") return { teams: [makeTeam()] };
      if (cmd === "list_agent_profiles") return { profiles: [] };
      if (cmd === "list_saved_agent_skills") return { skills: [] };
      if (cmd === "list_workflow_definitions") return { workflows: [] };
      if (cmd === "set_default_agent_team")
        return makeTeam({ isDefault: true });
      return undefined;
    });

    const { result } = renderHook(() => useStudioTeams(), { wrapper });
    await waitFor(() => expect(result.current.loadState).toBe("ready"));

    act(() => {
      result.current.updateMember("missing", (m) => m);
      result.current.updateDraftField((d) => d);
    });
    await act(async () => {
      await result.current.setDefaultTeam(1);
    });
    expect(result.current.draft).toBeNull();
  });
});
