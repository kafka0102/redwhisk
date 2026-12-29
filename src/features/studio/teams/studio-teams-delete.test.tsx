import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentTeamRecord } from "@/shared/commands/agent-team-commands";
import { invokeCommand } from "@/shared/commands/command-client";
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

function makeTeam(overrides: Partial<AgentTeamRecord> = {}): AgentTeamRecord {
  return {
    id: 1,
    name: "核心研发小队",
    description: "",
    isDefault: true,
    enableLeader: false,
    leaderMemberId: null,
    maxDispatchRounds: 6,
    members: [
      {
        id: 101,
        teamId: 1,
        name: "架构师",
        abbr: "架",
        avatarColor: "#2563eb",
        summary: "",
        agentProfileId: null,
        defaultModel: null,
        toolPermission: "read_only",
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
        name: "开发",
        abbr: "开",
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
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function setupDeleteAndErrorMocks(options?: {
  teams?: AgentTeamRecord[];
  isLastTeam?: boolean;
}) {
  const teams = options?.teams ?? [makeTeam()];
  invokeCommandMock.mockImplementation(async (command, args) => {
    const input = ((args as Record<string, unknown>)?.input ?? {}) as Record<
      string,
      unknown
    >;
    switch (command) {
      case "list_agent_teams":
        return { teams };
      case "list_agent_profiles":
        return { profiles: [] };
      case "list_saved_agent_skills":
        return { skills: [] };
      case "list_workflow_definitions":
        return { workflows: [] };
      case "set_default_agent_team":
        return makeTeam({
          id: Number(input.id),
          name: "第二小队",
          isDefault: true,
        });
      case "get_agent_team_delete_impact":
        return {
          teamId: Number(input.id),
          isLastTeam: options?.isLastTeam ?? teams.length <= 1,
          isDefault: Number(input.id) === 1,
          boundWorkflowNames: ["标准研发交付"],
        };
      case "delete_agent_team":
        return undefined;
      default:
        return undefined;
    }
  });
}

describe("StudioTeamsPanel 删除确认、设为默认、校验与深链", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("最后 1 支小队阻断删除并禁用确认按钮；多支时显示绑定工作流提示并允许删除", async () => {
    const user = userEvent.setup();
    setupDeleteAndErrorMocks({
      teams: [makeTeam({ id: 1 })],
      isLastTeam: true,
    });
    const first = render(
      <I18nProvider fixedLocale="zh">
        <StudioTeamsPanel />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "查看小队 核心研发小队" }),
    );
    await user.click(await screen.findByRole("button", { name: "删除" }));
    const blockedDialog = screen.getByRole("dialog", { name: "删除小队" });
    expect(
      await within(blockedDialog).findByText(/至少需保留一个小队，无法删除/),
    ).toBeInTheDocument();
    expect(
      within(blockedDialog).getByRole("button", { name: "确认删除" }),
    ).toBeDisabled();
    first.unmount();

    setupDeleteAndErrorMocks({
      teams: [
        makeTeam({ id: 1 }),
        makeTeam({ id: 2, name: "第二小队", isDefault: false }),
      ],
      isLastTeam: false,
    });
    render(
      <I18nProvider fixedLocale="zh">
        <StudioTeamsPanel />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "查看小队 核心研发小队" }),
    );
    await user.click(await screen.findByRole("button", { name: "删除" }));
    const dialog = screen.getByRole("dialog", { name: "删除小队" });
    expect(await within(dialog).findByText("标准研发交付")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "确认删除" }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("delete_agent_team", {
        input: { id: 1 },
      });
    });
  });

  it("处理加载失败重试与空态、设为默认、表单校验与深链切至成员配置", async () => {
    const user = userEvent.setup();
    invokeCommandMock.mockRejectedValueOnce(new Error("teams down"));
    const first = render(
      <I18nProvider fixedLocale="zh">
        <StudioTeamsPanel />
      </I18nProvider>,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("teams down");

    setupDeleteAndErrorMocks({ teams: [] });
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("暂无小队")).toBeInTheDocument();
    first.unmount();

    setupDeleteAndErrorMocks({
      teams: [
        makeTeam({ id: 1 }),
        makeTeam({ id: 2, name: "第二小队", isDefault: false }),
      ],
    });
    const onConsume = vi.fn();
    render(
      <I18nProvider fixedLocale="zh">
        <StudioTeamsPanel
          pendingTarget={{ teamId: 2, memberId: 102, nonce: 1 }}
          onConsumePendingTarget={onConsume}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("tab", { name: "成员配置 (2)" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(screen.getByLabelText("成员名称")).toHaveValue("开发");
    expect(onConsume).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "设为默认" }));
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "设为默认" })).toBeNull();
    });
    expect(invokeCommandMock).toHaveBeenCalledWith("set_default_agent_team", {
      input: { id: 2 },
    });

    // 校验空名称阻断保存
    await user.click(screen.getByRole("tab", { name: "小队规范与调度" }));
    await user.clear(screen.getByLabelText("小队名称"));
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "小队名称不能为空。",
    );
  });
});
