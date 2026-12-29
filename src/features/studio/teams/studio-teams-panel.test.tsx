import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { invokeCommand } from "@/shared/commands/command-client";
import type { AgentTeamRecord } from "@/shared/commands/agent-team-commands";
import type { WorkflowDefinitionRecord } from "@/shared/commands/workflow-commands";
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

function makeTeam(overrides: Partial<AgentTeamRecord> = {}): AgentTeamRecord {
  return {
    id: 1,
    name: "核心研发小队",
    description: "# 规范",
    isDefault: true,
    enableLeader: true,
    leaderMemberId: 101,
    maxDispatchRounds: 6,
    members: [
      {
        id: 101,
        teamId: 1,
        name: "架构师",
        abbr: "架",
        avatarColor: "#2563eb",
        summary: "拆解需求",
        agentProfileId: 11,
        defaultModel: "claude-sonnet-4",
        toolPermission: "read_only",
        instructions: "保持严谨",
        sortOrder: 0,
        requiredSkillIds: [1],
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
        agentProfileId: 11,
        defaultModel: null,
        toolPermission: "read_write",
        instructions: "",
        sortOrder: 1,
        requiredSkillIds: [],
        availableSkillIds: [],
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 103,
        teamId: 1,
        name: "审校",
        abbr: "审",
        avatarColor: "#7c3aed",
        summary: "",
        agentProfileId: 11,
        defaultModel: null,
        toolPermission: "read_only",
        instructions: "",
        sortOrder: 2,
        requiredSkillIds: [],
        availableSkillIds: [],
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 104,
        teamId: 1,
        name: "测试",
        abbr: "测",
        avatarColor: "#db2777",
        summary: "",
        agentProfileId: 11,
        defaultModel: null,
        toolPermission: "read_write",
        instructions: "",
        sortOrder: 3,
        requiredSkillIds: [],
        availableSkillIds: [],
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 105,
        teamId: 1,
        name: "发布",
        abbr: "发",
        avatarColor: "#ea580c",
        summary: "",
        agentProfileId: 11,
        defaultModel: null,
        toolPermission: "read_write",
        instructions: "",
        sortOrder: 4,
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

function makeWorkflow(
  overrides: Partial<WorkflowDefinitionRecord> = {},
): WorkflowDefinitionRecord {
  return {
    id: 50,
    name: "标准研发交付",
    defaultTeamId: 1,
    templateKey: "fullstack",
    isDefault: true,
    nodes: [],
    boundProjectNames: [],
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function setupMocks(options?: {
  teams?: AgentTeamRecord[];
  workflows?: WorkflowDefinitionRecord[];
  isLastTeam?: boolean;
}) {
  const teams = options?.teams ?? [makeTeam()];
  const workflows = options?.workflows ?? [makeWorkflow()];
  invokeCommandMock.mockImplementation(async (command, args) => {
    const input = ((args as Record<string, unknown>)?.input ?? {}) as Record<
      string,
      unknown
    >;
    switch (command) {
      case "list_agent_teams":
        return { teams };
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
        return {
          skills: [
            {
              id: 1,
              name: "tdd",
              scope: "global",
              projectId: null,
              skillPaths: [],
              sourceKind: "managed",
              sourceOrigin: "git",
              sourceUrl: null,
              managedPath: "/s/tdd",
              contentSha256: null,
              summary: "",
            },
          ],
        };
      case "list_workflow_definitions":
        return { workflows };
      case "save_agent_team":
        return {
          ...makeTeam({
            id: (input.id as number | undefined) ?? 99,
            name: String(input.name ?? ""),
            description: String(input.description ?? ""),
            isDefault: input.id === 1,
            enableLeader: Boolean(input.enableLeader),
            maxDispatchRounds: Number(input.maxDispatchRounds ?? 6),
            members: input.id === 2 ? makeTeam().members : [],
          }),
        };
      case "duplicate_agent_team":
        return makeTeam({ id: 2, name: "核心研发小队 副本", isDefault: false });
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
      case "list_agent_profile_models":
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
      default:
        return undefined;
    }
  });
}

describe("StudioTeamsPanel 列表、详情规范调度、删除与异常态", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("列表显示前 4 名成员与 +N，且严禁出现复制按钮，新建弹窗创建后直接进入详情", async () => {
    const user = userEvent.setup();
    setupMocks();
    render(
      <I18nProvider fixedLocale="zh">
        <StudioTeamsPanel onOpenWorkflow={vi.fn()} />
      </I18nProvider>,
    );

    expect(await screen.findByText("核心研发小队")).toBeInTheDocument();
    const card = screen
      .getByRole("button", { name: "查看小队 核心研发小队" })
      .closest("article");
    expect(card).not.toBeNull();
    const scoped = within(card as HTMLElement);
    expect(
      scoped
        .getByText("成员")
        .closest(".studio-stat-cell")
        ?.querySelector(".studio-stat-cell__val"),
    ).toHaveTextContent("5");
    expect(
      scoped
        .getByText("挂载技能")
        .closest(".studio-stat-cell")
        ?.querySelector(".studio-stat-cell__val"),
    ).toHaveTextContent("1");
    expect(
      scoped
        .getByText("工作流")
        .closest(".studio-stat-cell")
        ?.querySelector(".studio-stat-cell__val"),
    ).toHaveTextContent("1");
    expect(
      scoped
        .getByText("累计运行")
        .closest(".studio-stat-cell")
        ?.querySelector(".studio-stat-cell__val"),
    ).toHaveTextContent("0");
    expect(scoped.getByText("架构师")).toBeInTheDocument();
    expect(scoped.getByText("测试")).toBeInTheDocument();
    expect(scoped.queryByText("发布")).toBeNull();
    expect(scoped.getByText("+1")).toBeInTheDocument();
    expect(scoped.getByText("Leader · 架构师")).toBeInTheDocument();
    expect(scoped.getByText("熔断上限 ≤6 轮")).toBeInTheDocument();
    expect(scoped.queryByRole("button", { name: /复制/ })).toBeNull();
    expect(
      scoped.queryByRole("button", { name: "编辑 核心研发小队" }),
    ).toBeNull();
    expect(
      scoped.queryByRole("button", { name: "删除 核心研发小队" }),
    ).toBeNull();
    expect(card?.querySelector(".studio-entity-card__actions")).toBeNull();

    await user.click(screen.getByRole("button", { name: /新建小队/ }));
    const dialog = screen.getByRole("dialog", { name: "新建小队" });
    await user.type(within(dialog).getByLabelText("小队名称"), "新锐小队");
    await user.click(within(dialog).getByRole("button", { name: "创建" }));

    expect(
      await screen.findByRole("heading", { name: "新锐小队" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "返回" })).toBeInTheDocument();
  });

  it("详情左上返回纯「返回」，Tab 顺序为小队规范与调度在前、成员配置在后，支持 Leader 与关联工作流跳转", async () => {
    const user = userEvent.setup();
    const onOpenWorkflow = vi.fn();
    setupMocks({
      teams: [
        makeTeam({ id: 1, isDefault: true }),
        makeTeam({
          id: 2,
          name: "机动小队",
          isDefault: false,
          enableLeader: false,
          leaderMemberId: null,
          maxDispatchRounds: 6,
        }),
      ],
    });
    render(
      <I18nProvider fixedLocale="zh">
        <StudioTeamsPanel onOpenWorkflow={onOpenWorkflow} />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "查看小队 核心研发小队" }),
    );

    const backBtn = screen.getByRole("button", { name: "返回" });
    expect(backBtn.textContent?.trim()).toBe("返回");

    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent?.trim())).toEqual([
      "小队规范与调度",
      "成员配置 (5)",
    ]);
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");

    await user.click(screen.getByRole("button", { name: "标准研发交付 →" }));
    expect(onOpenWorkflow).toHaveBeenCalledWith(50);

    await user.click(backBtn);
    await user.click(screen.getByRole("button", { name: "查看小队 机动小队" }));
    expect(
      screen.getByRole("button", { name: "设为默认" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("checkbox"));
    expect(screen.getByLabelText("单次 @ 熔断上限")).toHaveValue(6);
    await selectShadcnOption(user, screen, "指定 Leader 成员", "架构师");
    await user.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("save_agent_team", {
        input: expect.objectContaining({
          id: 2,
          enableLeader: true,
          leaderMemberId: 101,
          leaderClientKey: "member-101",
          maxDispatchRounds: 6,
        }),
      });
    });

    await user.click(screen.getByRole("button", { name: "复制" }));
    expect(
      await screen.findByRole("heading", { name: "核心研发小队 副本" }),
    ).toBeInTheDocument();
  });

  it("小队概览切到预览态后点击复制进入新小队详情时重置为编辑态", async () => {
    const user = userEvent.setup();
    setupMocks();
    render(
      <I18nProvider fixedLocale="zh">
        <StudioTeamsPanel />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "查看小队 核心研发小队" }),
    );
    await user.click(screen.getByRole("button", { name: "预览" }));
    expect(screen.getByRole("button", { name: "预览" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await user.click(screen.getByRole("button", { name: "复制" }));
    expect(
      await screen.findByRole("heading", { name: "核心研发小队 副本" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "编辑" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "预览" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });
});
