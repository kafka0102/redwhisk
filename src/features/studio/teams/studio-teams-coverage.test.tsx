import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentTeamRecord } from "@/shared/commands/agent-team-commands";
import { invokeCommand } from "@/shared/commands/command-client";
import { I18nProvider } from "@/shared/i18n/i18n";
import { selectShadcnOption } from "@/test/select-helpers";
import { StudioTeamsPanel } from "./studio-teams-panel";
import { teamRecordToDraft } from "./team-draft-utils";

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
    name: "小队A",
    description: "",
    isDefault: true,
    enableLeader: true,
    leaderMemberId: 101,
    maxDispatchRounds: 6,
    members: [
      {
        id: 101,
        teamId: 1,
        name: "成员甲",
        abbr: "",
        avatarColor: "",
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
      {
        id: 102,
        teamId: 1,
        name: "成员乙",
        abbr: "乙",
        avatarColor: "#0f766e",
        summary: "",
        agentProfileId: 999,
        defaultModel: null,
        toolPermission: "read_only",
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

describe("StudioTeams 竞态取消、空模型与对话框关闭分支", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("teamRecordToDraft 对空 abbr 与空 avatarColor 回退默认派生值", () => {
    const draft = teamRecordToDraft(makeTeam());
    expect(draft.members[0]?.abbr).toBe("成");
    expect(draft.members[0]?.avatarColor).toBe("#2563eb");
  });

  it("支持保存空成员小队、自定义 abbr 克隆、空模型切换、无引用成员移除与 Escape 关闭对话框", async () => {
    const user = userEvent.setup();
    invokeCommandMock.mockImplementation(async (cmd, args) => {
      const input = ((args as Record<string, unknown>)?.input ?? {}) as Record<
        string,
        unknown
      >;
      switch (cmd) {
        case "list_agent_teams":
          return {
            teams: [
              makeTeam(),
              makeTeam({
                id: 2,
                name: "空小队",
                isDefault: false,
                enableLeader: false,
                leaderMemberId: null,
                members: [],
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
              {
                id: 12,
                name: "EmptyAgent",
                agentType: "opencode",
                command: "opencode",
                scope: "global",
                projectId: null,
                mode: "default",
                dangerous: false,
                defaultSkill: "",
                promptTemplate: "",
                del: 0,
                displayMode: "json",
                enabled: true,
                displayOrder: 1,
              },
            ],
          };
        case "list_saved_agent_skills":
          return { skills: [] };
        case "list_workflow_definitions":
          return { workflows: [] };
        case "list_agent_profile_models":
          if (input.agentProfileId === 11) {
            return {
              models: [
                {
                  modelId: "claude-sonnet-4",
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
          return {
            models: [],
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
        case "save_agent_team":
          return makeTeam({
            id: Number(input.id),
            name: String(input.name ?? "空小队"),
            isDefault: false,
            members: [],
          });
        case "get_agent_team_delete_impact":
          return {
            teamId: Number(input.id),
            isLastTeam: false,
            isDefault: false,
            boundWorkflowNames: [],
          };
        case "get_team_member_delete_impact":
          return {
            teamId: 1,
            memberId: Number(input.memberId),
            isLeader: false,
            workflowNodeRefs: [],
          };
        default:
          return undefined;
      }
    });

    render(
      <I18nProvider fixedLocale="zh">
        <StudioTeamsPanel />
      </I18nProvider>,
    );

    // 新建弹窗 Escape 关闭
    await user.click(await screen.findByRole("button", { name: /新建小队/ }));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "新建小队" })).toBeNull();

    // 进入 空小队 详情后验证删除弹窗 Escape 关闭与保存空成员小队 (activeMemberIndex === -1)
    await user.click(screen.getByRole("button", { name: "查看小队 空小队" }));
    await user.click(await screen.findByRole("button", { name: "删除" }));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "删除小队" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith(
        "save_agent_team",
        expect.anything(),
      );
    });
    await user.click(screen.getByRole("button", { name: "返回" }));

    // 进入 小队A 成员配置
    await user.click(screen.getByRole("button", { name: "查看小队 小队A" }));
    await user.click(screen.getByRole("tab", { name: "成员配置 (2)" }));

    // 切到成员乙（绑定了已删除智能体 999），验证警告提示及清空名称后上移按钮的「未命名成员」aria-label
    await user.click(screen.getByRole("button", { name: /^成员乙/ }));
    expect(
      screen.getByText("未指定或原智能体已删除，请重新指定。"),
    ).toBeInTheDocument();
    await user.clear(screen.getByLabelText("成员名称"));
    expect(
      screen.getByRole("button", { name: "上移 未命名成员" }),
    ).toBeInTheDocument();
    await user.type(screen.getByLabelText("成员名称"), "成员乙");
    await selectShadcnOption(user, screen, "智能体", "Claude");
    await waitFor(() => {
      expect(
        screen.getByRole("combobox", { name: "默认模型" }),
      ).toHaveTextContent("claude-sonnet-4");
    });

    // 切换至无模型返回的 EmptyAgent（!autoModel 分支）
    await selectShadcnOption(user, screen, "智能体", "EmptyAgent");
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith(
        "list_agent_profile_models",
        expect.objectContaining({
          input: expect.objectContaining({ agentProfileId: 12 }),
        }),
      );
    });

    // 添加成员（visibleProfiles[0] 已缓存 claude-sonnet-4）
    await user.click(screen.getByRole("button", { name: /添加成员/ }));
    expect(
      screen.getByRole("combobox", { name: "默认模型" }),
    ).toHaveTextContent("claude-sonnet-4");

    // 自定义 abbr 后复制成员
    const abbrInput = screen.getByLabelText("单字徽标");
    await user.clear(abbrInput);
    await user.type(abbrInput, "X");
    await user.click(screen.getByRole("button", { name: /复制成员/ }));
    expect(screen.getByLabelText("单字徽标")).toHaveValue("X");

    // 选中 Leader 成员甲，清空其名称与 abbr，切至概览 Tab 验证 Leader 下拉「未命名成员」回退
    await user.click(screen.getByRole("button", { name: /^成员甲/ }));
    await user.clear(screen.getByLabelText("单字徽标"));
    await user.clear(screen.getByLabelText("成员名称"));
    expect(screen.getAllByText("未命名成员")).toHaveLength(2);
    await user.click(screen.getByRole("tab", { name: "小队规范与调度" }));
    expect(
      screen.getByRole("combobox", { name: "指定 Leader 成员" }),
    ).toHaveTextContent("未命名成员");
    await user.click(screen.getByRole("tab", { name: "成员配置 (4)" }));

    // 移除未选中的持久化成员（覆盖 leader/selected 保留分支与 Escape 关闭移除弹窗）
    await user.click(screen.getByRole("button", { name: /^成员乙/ }));
    await user.click(screen.getByRole("button", { name: "移除" }));
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "移除" }));
    await user.click(screen.getByRole("button", { name: "确认移除" }));
  });
});
