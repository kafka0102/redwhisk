import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { invokeCommand } from "../../../shared/commands/command-client";
import type { AgentTeamRecord } from "../../../shared/commands/agent-team-commands";
import type {
  WorkflowDefinitionRecord,
  WorkflowNodeConfig,
  WorkflowTemplateDescriptor,
} from "../../../shared/commands/workflow-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { StudioWorkflowsPanel } from "./studio-workflows-panel";

vi.mock("../../../shared/commands/command-client", () => ({
  invokeCommand: vi.fn(),
}));

vi.mock("../../../shared/toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

const invokeCommandMock = vi.mocked(invokeCommand);

function makeNode(
  overrides: Partial<WorkflowNodeConfig> = {},
): WorkflowNodeConfig {
  return {
    id: "nd-1",
    name: "定位修复",
    nodeType: "agent",
    enabled: true,
    optional: false,
    rejectToNodeId: null,
    maxReworks: 1,
    reportMode: "card",
    instruction: "",
    teamMemberId: 101,
    modelOverride: null,
    requireConfirmAfter: false,
    command: "",
    timeoutSec: 300,
    approvalChecklist: "",
    subWorkflowId: null,
    ...overrides,
  };
}

function makeTeams(): AgentTeamRecord[] {
  return [
    {
      id: 1,
      name: "默认研发小队",
      description: "",
      isDefault: true,
      enableLeader: false,
      leaderMemberId: null,
      maxDispatchRounds: 6,
      members: [
        {
          id: 101,
          teamId: 1,
          name: "开发实现",
          abbr: "开",
          avatarColor: "#0f766e",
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
      ],
      createdAt: 1,
      updatedAt: 1,
    },
  ];
}

function setupBackend(
  initialWorkflows: WorkflowDefinitionRecord[],
  options: { emptyTeams?: boolean; withTemplates?: boolean } = {},
) {
  let workflows = [...initialWorkflows];
  const teams = options.emptyTeams ? [] : makeTeams();
  const templates: WorkflowTemplateDescriptor[] = options.withTemplates
    ? [
        {
          key: "fullstack",
          name: "标准研发交付",
          description: "完整交付流水线",
          nodes: [makeNode()],
        },
        {
          key: "bugfix",
          name: "Bug 快速修复",
          description: "快速修复流水线",
          nodes: [makeNode({ id: "bf-1", name: "定位修复" })],
        },
        {
          key: "single",
          name: "单步直出",
          description: "极简流水线",
          nodes: [makeNode({ id: "sg-1", name: "实现与自测" })],
        },
        {
          key: "blank",
          name: "空白流水线",
          description: "空白起点",
          nodes: [makeNode({ id: "st-1", name: "步骤 1" })],
        },
      ]
    : [];
  let nextId = 300;

  invokeCommandMock.mockImplementation(async (command, args) => {
    const input = ((args as Record<string, unknown> | undefined)?.input ??
      {}) as Record<string, unknown>;
    switch (command) {
      case "list_workflow_definitions":
        return { workflows };
      case "list_workflow_templates":
        return { templates };
      case "list_agent_teams":
        return { teams };
      case "list_agent_profiles":
        return { profiles: [] };
      case "list_workflow_template_suites":
        return { suites: [] };
      case "discover_local_agent_clis":
        return { profileStatuses: [], unconfiguredClis: [] };
      case "list_saved_agent_skills":
        return { skills: [] };
      case "list_agent_skills":
        return { skills: [] };
      case "create_workflow_from_template": {
        const created: WorkflowDefinitionRecord = {
          id: nextId++,
          name: (input.name as string | null) ?? "空白流水线",
          defaultTeamId: (input.defaultTeamId as number) ?? 1,
          templateKey: String(input.templateKey ?? "blank"),
          isDefault: false,
          nodes: [makeNode({ id: "step-1", name: "步骤 1" })],
          boundProjectNames: [],
          createdAt: 10,
          updatedAt: 10,
        };
        workflows = [...workflows, created];
        return created;
      }
      case "get_workflow_delete_impact":
        return {
          workflowId: input.id as number,
          isLastWorkflow: workflows.length <= 1,
          isDefault: Boolean(
            workflows.find((w) => w.id === input.id)?.isDefault,
          ),
          boundProjectNames:
            workflows.find((w) => w.id === input.id)?.boundProjectNames ?? [],
          boundLabelNames: input.id === 2 ? ["bug"] : [],
        };
      case "delete_workflow_definition":
        workflows = workflows.filter((w) => w.id !== input.id);
        return undefined;
      default:
        return undefined;
    }
  });
}

describe("StudioWorkflows 创建与删除影响校验", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("最后 1 条工作流禁删，多条时展示绑定项目与关联标签；仅剩 1 节点不可删，多节点删除清理下游打回引用", async () => {
    const user = userEvent.setup();
    setupBackend([
      {
        id: 1,
        name: "标准研发交付",
        defaultTeamId: 1,
        templateKey: "fullstack",
        isDefault: true,
        nodes: [makeNode()],
        boundProjectNames: [],
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 2,
        name: "Bug 快速修复",
        defaultTeamId: 1,
        templateKey: "bugfix",
        isDefault: false,
        nodes: [
          makeNode({ id: "b1", name: "定位修复" }),
          makeNode({
            id: "b2",
            name: "回归评审",
            rejectToNodeId: "b1",
          }),
        ],
        boundProjectNames: ["Alpha"],
        createdAt: 1,
        updatedAt: 1,
      },
    ]);

    render(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowsPanel />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "查看工作流 Bug 快速修复" }),
    );
    await user.click(screen.getByRole("button", { name: "选择节点 定位修复" }));
    await user.click(screen.getByRole("button", { name: "移除节点 定位修复" }));
    const nodeDeleteDialog = screen.getByRole("dialog", {
      name: "删除流水线节点",
    });
    expect(within(nodeDeleteDialog).getByText("回归评审")).toBeInTheDocument();
    await user.click(
      within(nodeDeleteDialog).getByRole("button", { name: "确认移除" }),
    );
    expect(
      screen.queryByRole("button", { name: "移除节点 回归评审" }),
    ).toBeNull();

    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(
      await screen.findByRole("button", { name: "查看工作流 Bug 快速修复" }),
    );
    await user.click(await screen.findByRole("button", { name: "删除" }));
    const wfDeleteDialog = screen.getByRole("dialog", { name: "删除工作流" });
    expect(
      await within(wfDeleteDialog).findByText("项目 · Alpha"),
    ).toBeInTheDocument();
    expect(within(wfDeleteDialog).getByText("标签 · bug")).toBeInTheDocument();
    await user.click(
      within(wfDeleteDialog).getByRole("button", { name: "确认删除" }),
    );

    await waitFor(() => {
      expect(screen.queryByText("Bug 快速修复")).toBeNull();
    });

    await user.click(
      await screen.findByRole("button", { name: "查看工作流 标准研发交付" }),
    );
    await user.click(await screen.findByRole("button", { name: "删除" }));
    const lastDialog = screen.getByRole("dialog", { name: "删除工作流" });
    expect(
      await within(lastDialog).findByText(/至少需保留一条工作流，无法删除/),
    ).toBeInTheDocument();
    expect(
      within(lastDialog).getByRole("button", { name: "确认删除" }),
    ).toBeDisabled();
  });

  it("无模板返回时降级显示 4 套内置模板选项，无小队时禁用创建提交", async () => {
    const user = userEvent.setup();
    setupBackend([], { emptyTeams: true });

    render(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowsPanel />
      </I18nProvider>,
    );

    await user.click(await screen.findByRole("button", { name: "新建工作流" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(
      await screen.findByRole("button", { name: /通用 \/ 空白模板/ }),
    );
    expect(screen.getAllByRole("radio")).toHaveLength(4);
    expect(screen.getByRole("button", { name: "创建工作流" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(
      screen.queryByRole("heading", { name: "从模板新建工作流" }),
    ).toBeNull();
  });

  it("teams 为空时在工作流名称输入框输入按 Enter 不会调用创建命令且不渲染报错", async () => {
    const user = userEvent.setup();
    setupBackend([], { emptyTeams: true });

    render(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowsPanel />
      </I18nProvider>,
    );

    await user.click(await screen.findByRole("button", { name: "新建工作流" }));
    await user.click(
      await screen.findByRole("button", { name: /通用 \/ 空白模板/ }),
    );
    const nameInput = screen.getByRole("textbox", { name: "工作流名称" });

    await user.type(nameInput, "空小队尝试提交{Enter}");
    expect(screen.getByRole("button", { name: "创建工作流" })).toBeDisabled();

    expect(invokeCommandMock).not.toHaveBeenCalledWith(
      "create_workflow_from_template",
      expect.anything(),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("全页向导通用模板支持 4 模板选择并创建进入详情，详情返回按钮严格纯「返回」", async () => {
    const user = userEvent.setup();
    setupBackend(
      [
        {
          id: 1,
          name: "标准研发交付",
          defaultTeamId: 1,
          templateKey: "fullstack",
          isDefault: true,
          nodes: [makeNode()],
          boundProjectNames: [],
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      { withTemplates: true },
    );

    render(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowsPanel />
      </I18nProvider>,
    );

    await user.click(await screen.findByRole("button", { name: "新建工作流" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(
      await screen.findByRole("button", { name: /通用 \/ 空白模板/ }),
    );
    expect(screen.getAllByRole("radio")).toHaveLength(4);

    await user.click(screen.getByRole("radio", { name: /Bug 快速修复/ }));
    await user.type(
      screen.getByRole("textbox", { name: "工作流名称" }),
      "紧急热修流",
    );
    await user.click(screen.getByRole("button", { name: "创建工作流" }));

    expect(
      await screen.findByRole("textbox", { name: "工作流名称" }),
    ).toHaveValue("紧急热修流");
    const backBtn = screen.getByRole("button", { name: "返回" });
    expect(backBtn.textContent?.trim()).toBe("返回");

    await user.click(backBtn);
    expect(
      await screen.findByRole("button", { name: "查看工作流 紧急热修流" }),
    ).toBeInTheDocument();
  });
});
