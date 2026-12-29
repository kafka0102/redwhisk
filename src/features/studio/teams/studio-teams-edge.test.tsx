import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentTeamRecord } from "@/shared/commands/agent-team-commands";
import { invokeCommand } from "@/shared/commands/command-client";
import { I18nProvider } from "@/shared/i18n/i18n";
import { selectShadcnOption } from "@/test/select-helpers";
import { StudioTeamsPanel } from "./studio-teams-panel";
import {
  pickDefaultAgentModelId,
  reorderMembersList,
  resolveSafeAvatarColor,
} from "./team-draft-utils";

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

describe("StudioTeams 边界分支、错误回退与工具单测", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("纯工具函数边界：无效色值回退、无默认标记模型回退、空列表与越界重排", () => {
    expect(resolveSafeAvatarColor("invalid")).toBe("#2563eb");
    expect(pickDefaultAgentModelId([])).toBeNull();
    expect(
      pickDefaultAgentModelId([
        { modelId: "m1", supportedReasoningEfforts: [] },
      ]),
    ).toBe("m1");
    expect(reorderMembersList([], 0, -1)).toEqual([]);
  });

  it("列表空阵容与新建弹窗校验/失败/取消，及详情概览编辑与保存失败", async () => {
    const user = userEvent.setup();
    invokeCommandMock.mockImplementation(async (command) => {
      switch (command) {
        case "list_agent_teams":
          return {
            teams: [
              makeEmptyTeam({ id: 1, isDefault: false }),
              makeEmptyTeam({ id: 2, name: "备用小队", isDefault: true }),
            ],
          };
        case "list_agent_profiles":
          return { profiles: [] };
        case "list_saved_agent_skills":
          return { skills: [] };
        case "list_workflow_definitions":
          return { workflows: [] };
        case "save_agent_team":
          throw new Error("save team rejected");
        case "duplicate_agent_team":
          throw new Error("duplicate rejected");
        case "set_default_agent_team":
          throw new Error("set default rejected");
        default:
          return undefined;
      }
    });

    render(
      <I18nProvider fixedLocale="zh">
        <StudioTeamsPanel />
      </I18nProvider>,
    );

    const main = await screen.findByRole("button", {
      name: "查看小队 轻量小队",
    });
    const card = main.closest("article");
    expect(card).not.toBeNull();
    expect(
      within(card as HTMLElement).getByText("暂无成员"),
    ).toBeInTheDocument();
    expect(
      within(card as HTMLElement)
        .getByText("工作流")
        .closest(".studio-stat-cell")
        ?.querySelector(".studio-stat-cell__val"),
    ).toHaveTextContent("0");

    // 新建弹窗空名称校验 + 描述编辑 + 后端报错 + 取消
    await user.click(screen.getByRole("button", { name: /新建小队/ }));
    const dialog = screen.getByRole("dialog", { name: "新建小队" });
    await user.click(within(dialog).getByRole("button", { name: "创建" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "请输入小队名称。",
    );

    await user.type(within(dialog).getByLabelText("小队名称"), "失败小队");
    await user.type(
      within(dialog).getByLabelText("简介（Markdown）"),
      "规范内容",
    );
    await user.click(within(dialog).getByRole("button", { name: "创建" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "save team rejected",
    );
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog", { name: "新建小队" })).toBeNull();

    // 进入详情：验证概览空成员、熔断上限校验、设默认/复制/保存失败
    await user.click(screen.getByRole("button", { name: "查看小队 轻量小队" }));
    await user.type(
      screen.getByLabelText("小队简介与规范（Markdown）"),
      "新增规范",
    );
    await selectShadcnOption(user, screen, "指定 Leader 成员", "未指定");

    const roundsInput = screen.getByLabelText("单次 @ 熔断上限");
    await user.clear(roundsInput);
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "单次 @ 调度轮数上限必须大于等于 1。",
    );
    await user.type(roundsInput, "6");

    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "save team rejected",
    );

    await user.click(screen.getByRole("button", { name: "复制" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "duplicate rejected",
    );

    await user.click(screen.getByRole("button", { name: "设为默认" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "set default rejected",
    );

    // 切至成员配置空态并添加无智能体成员，验证空技能、空名称与非法 hex
    await user.click(screen.getByRole("tab", { name: "成员配置 (0)" }));
    expect(screen.getByText("暂无成员")).toBeInTheDocument();
    expect(
      screen.getByText("请点击左侧「添加成员」创建角色配置。"),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /添加成员/ }));
    expect(screen.getByText(/暂无可用技能/)).toBeInTheDocument();
    await user.type(
      screen.getByLabelText("一句话摘要（花名册与卡片）"),
      "摘要",
    );
    await user.type(screen.getByLabelText("角色常驻指令（Markdown）"), "指令");

    const colorInput = screen.getByLabelText("十六进制色值");
    await user.clear(colorInput);
    await user.type(colorInput, "#zzz");
    expect(screen.getByText("请输入合法的 #RRGGBB 色值。")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(screen.getAllByRole("alert")[0]).toHaveTextContent(
      "请输入合法的 #RRGGBB 色值。",
    );

    await user.clear(screen.getByLabelText("成员名称"));
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(screen.getAllByRole("alert")[0]).toHaveTextContent(
      "小队成员名称不能为空。",
    );

    // 移除未落盘成员（不查 get_team_member_delete_impact），取消后再确认
    await user.click(screen.getByRole("button", { name: "移除" }));
    const rmDialog = screen.getByRole("dialog", { name: "移除小队成员" });
    await user.click(within(rmDialog).getByRole("button", { name: "取消" }));
    await user.click(screen.getByRole("button", { name: "移除" }));
    await user.click(
      within(screen.getByRole("dialog", { name: "移除小队成员" })).getByRole(
        "button",
        { name: "确认移除" },
      ),
    );
    expect(
      screen.getByText("请点击左侧「添加成员」创建角色配置。"),
    ).toBeInTheDocument();
  });

  it("删除小队/成员影响查询失败、删除提交失败、详情页删除回到列表与模型探测异常/刷新", async () => {
    const user = userEvent.setup();
    let teamsList = [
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
            defaultModel: "m1",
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
      makeEmptyTeam({ id: 2, name: "第二小队", isDefault: false }),
    ];
    let failImpact = true;
    let failDelete = true;
    let failModels = true;

    invokeCommandMock.mockImplementation(async (command, args) => {
      const input = ((args as Record<string, unknown>)?.input ?? {}) as Record<
        string,
        unknown
      >;
      switch (command) {
        case "list_agent_teams":
          return { teams: teamsList };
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
        case "get_agent_team_delete_impact":
          if (failImpact) throw new Error("impact failed");
          return {
            teamId: Number(input.id),
            isLastTeam: false,
            isDefault: true,
            boundWorkflowNames: [],
          };
        case "delete_agent_team":
          if (failDelete) throw new Error("delete failed");
          teamsList = teamsList.filter((t) => t.id !== Number(input.id));
          return undefined;
        case "get_team_member_delete_impact":
          throw new Error("member impact failed");
        case "list_agent_profile_models":
          if (failModels) throw new Error("models failed");
          return {
            models: [
              {
                modelId: "m1",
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
        default:
          return undefined;
      }
    });

    const onConsume = vi.fn();
    render(
      <I18nProvider fixedLocale="zh">
        <StudioTeamsPanel
          pendingTarget={{ teamId: 1, nonce: 1 }}
          onConsumePendingTarget={onConsume}
        />
      </I18nProvider>,
    );

    // pendingTarget 不含 memberId -> 进入 overview Tab
    expect(
      await screen.findByRole("tab", { name: "小队规范与调度" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(onConsume).toHaveBeenCalledTimes(1);

    // 成员 Tab 验证：自动加载失败静默不报红 -> 主动点刷新失败显错 -> 恢复后再次刷新清错并展示模型 -> 取消指定智能体 -> 切回已缓存智能体
    await user.click(screen.getByRole("tab", { name: "成员配置 (1)" }));
    await user.click(screen.getByRole("combobox", { name: "默认模型" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "刷新模型" })).toBeEnabled();
    });
    expect(screen.queryByText(/models failed/)).toBeNull();

    await user.click(screen.getByRole("button", { name: "刷新模型" }));
    expect(await screen.findByText(/models failed/)).toBeInTheDocument();

    failModels = false;
    await user.click(screen.getByRole("button", { name: "刷新模型" }));
    await waitFor(() => {
      expect(screen.queryByText(/models failed/)).toBeNull();
    });
    expect(
      await screen.findByRole("option", { name: "m1" }),
    ).toBeInTheDocument();

    await selectShadcnOption(user, screen, "智能体", "未指定");
    expect(
      screen.getByText("未指定或原智能体已删除，请重新指定。"),
    ).toBeInTheDocument();
    await selectShadcnOption(user, screen, "智能体", "Claude");
    expect(
      screen.getByRole("combobox", { name: "默认模型" }),
    ).toHaveTextContent("m1");

    // 成员移除影响查询失败弹窗
    await user.click(screen.getByRole("button", { name: "移除" }));
    const memberDlg = screen.getByRole("dialog", { name: "移除小队成员" });
    expect(await within(memberDlg).findByRole("alert")).toHaveTextContent(
      "member impact failed",
    );
    await user.click(within(memberDlg).getByRole("button", { name: "取消" }));

    // 详情页删除：影响失败 -> 关闭 -> 影响成功但删除失败 -> 删除成功回到列表
    await user.click(screen.getByRole("button", { name: "删除" }));
    const teamDlg1 = screen.getByRole("dialog", { name: "删除小队" });
    expect(await within(teamDlg1).findByRole("alert")).toHaveTextContent(
      "impact failed",
    );
    await user.click(within(teamDlg1).getByRole("button", { name: "取消" }));

    failImpact = false;
    await user.click(screen.getByRole("button", { name: "删除" }));
    const teamDlg2 = screen.getByRole("dialog", { name: "删除小队" });
    await waitFor(() => {
      expect(
        within(teamDlg2).getByRole("button", { name: "确认删除" }),
      ).toBeEnabled();
    });
    await user.click(
      within(teamDlg2).getByRole("button", { name: "确认删除" }),
    );
    expect(await within(teamDlg2).findByRole("alert")).toHaveTextContent(
      "delete failed",
    );

    failDelete = false;
    await user.click(
      within(teamDlg2).getByRole("button", { name: "确认删除" }),
    );
    expect(
      await screen.findByRole("button", { name: /新建小队/ }),
    ).toBeInTheDocument();
  });
});
