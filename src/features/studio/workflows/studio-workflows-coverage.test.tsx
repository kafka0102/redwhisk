import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { invokeCommand } from "../../../shared/commands/command-client";
import type { AgentTeamRecord } from "../../../shared/commands/agent-team-commands";
import type {
  WorkflowDefinitionRecord,
  WorkflowNodeConfig,
} from "../../../shared/commands/workflow-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { selectShadcnOption } from "../../../test/select-helpers";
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
    name: "步骤一",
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
      name: "研发小队",
      description: "",
      isDefault: true,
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
          agentProfileId: 10,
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
    {
      id: 2,
      name: "二队",
      description: "",
      isDefault: false,
      enableLeader: false,
      leaderMemberId: null,
      maxDispatchRounds: 4,
      members: [],
      createdAt: 1,
      updatedAt: 1,
    },
  ];
}

describe("StudioWorkflows 边界态、错误恢复与交互细节覆盖", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("列表降级态（未知小队、全禁用节点）与点击工作流名称、创建失败/切换小队/取消流", async () => {
    const user = userEvent.setup();
    const teams = makeTeams();
    let rejectCreate = true;
    let resolveCreate!: (val: WorkflowDefinitionRecord) => void;

    const workflows: WorkflowDefinitionRecord[] = [
      {
        id: 1,
        name: "全禁用流",
        defaultTeamId: 999,
        templateKey: null,
        isDefault: false,
        nodes: [
          makeNode({
            id: "n1",
            name: "",
            nodeType: "script",
            enabled: false,
            teamMemberId: null,
            command: "",
          }),
        ],
        boundProjectNames: [],
        createdAt: 1,
        updatedAt: 1,
      },
    ];

    invokeCommandMock.mockImplementation(async (command) => {
      switch (command) {
        case "list_workflow_definitions":
          return { workflows };
        case "list_workflow_templates":
          return { templates: [] };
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
        case "create_workflow_from_template":
          if (rejectCreate) throw new Error("create boom");
          return new Promise<WorkflowDefinitionRecord>((resolve) => {
            resolveCreate = resolve;
          });
        default:
          return undefined;
      }
    });

    render(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowsPanel />
      </I18nProvider>,
    );

    expect(await screen.findByText("未关联小队")).toBeInTheDocument();
    expect(screen.getByText("无启用节点")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "新建工作流" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      await screen.findByRole("heading", { name: "从模板新建工作流" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(
      screen.queryByRole("heading", { name: "从模板新建工作流" }),
    ).toBeNull();

    // 打开全页向导通用模板，测试提交报错、输入清除报错、选二队、等待创建中态
    await user.click(screen.getByRole("button", { name: "新建工作流" }));
    await user.click(
      await screen.findByRole("button", { name: /通用 \/ 空白模板/ }),
    );
    await user.click(screen.getByRole("radio", { name: /标准研发交付/ }));
    await user.click(screen.getByRole("button", { name: "创建工作流" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("create boom");

    await user.type(
      screen.getByRole("textbox", { name: "工作流名称" }),
      "测试流",
    );
    expect(screen.queryByRole("alert")).toBeNull();
    await selectShadcnOption(user, screen, "默认小队", "二队");

    rejectCreate = false;
    await user.click(screen.getByRole("button", { name: "创建工作流" }));
    expect(screen.getByRole("button", { name: "创建中..." })).toBeDisabled();
    expect(screen.getByRole("button", { name: "返回" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "取消" })).toBeDisabled();
    await act(async () => {
      resolveCreate({
        ...workflows[0],
        id: 2,
        name: "测试流",
        defaultTeamId: 2,
      });
    });

    await user.click(await screen.findByRole("button", { name: "返回" }));
    await user.click(
      await screen.findByRole("button", { name: "查看工作流 全禁用流" }),
    );
    expect(screen.getByText("$ 未配置命令")).toBeInTheDocument();
    expect(screen.getByDisplayValue("999")).toBeInTheDocument();
  });

  it("删除弹窗覆盖：影响加载失败、删除失败、取消关闭与详情页删除；节点删除弹窗取消与空名兜底", async () => {
    const user = userEvent.setup();
    const teams = makeTeams();
    let failImpact = true;
    let failDelete = true;
    let resolveImpact!: (val: unknown) => void;
    let rejectImpactFn!: (err: Error) => void;
    let hangImpactMode: "none" | "resolve" | "reject" = "none";

    const wf: WorkflowDefinitionRecord = {
      id: 1,
      name: "主流程",
      defaultTeamId: 1,
      templateKey: "fullstack",
      isDefault: true,
      nodes: [
        makeNode({ id: "n1", name: "" }),
        makeNode({ id: "n2", name: "", rejectToNodeId: "n1" }),
        makeNode({ id: "n3", name: "三步", rejectToNodeId: null }),
      ],
      boundProjectNames: [],
      createdAt: 1,
      updatedAt: 1,
    };

    invokeCommandMock.mockImplementation(async (command) => {
      switch (command) {
        case "list_workflow_definitions":
          return {
            workflows: [wf, { ...wf, id: 2, isDefault: false, name: "次流程" }],
          };
        case "list_workflow_templates":
          return { templates: [] };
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
        case "list_agent_profile_models":
          return {
            models: [],
            isReadOnly: true,
            capabilities: {
              modelTypeLabel: "Model",
              canShowModel: true,
              supportsModelSwitching: false,
              supportsReasoningEffort: false,
              supportsModes: false,
              supportsTuiResume: false,
            },
          };
        case "get_workflow_delete_impact":
          if (hangImpactMode === "resolve") {
            return new Promise((resolve) => {
              resolveImpact = resolve;
            });
          }
          if (hangImpactMode === "reject") {
            return new Promise((_r, reject) => {
              rejectImpactFn = reject;
            });
          }
          if (failImpact) throw new Error("impact failed");
          return {
            workflowId: 1,
            isLastWorkflow: false,
            isDefault: true,
            boundProjectNames: [],
            boundLabelNames: [],
          };
        case "delete_workflow_definition":
          if (failDelete) throw new Error("delete failed");
          return undefined;
        default:
          return undefined;
      }
    });

    render(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowsPanel />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "查看工作流 主流程" }),
    );
    await user.click(await screen.findByRole("button", { name: "删除" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("impact failed");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "删除工作流" })).toBeNull();

    // 挂起 impact 时关闭弹窗不更新已取消状态（resolve & reject）
    hangImpactMode = "resolve";
    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(
      await screen.findByRole("button", { name: "查看工作流 次流程" }),
    );
    await user.click(await screen.findByRole("button", { name: "删除" }));
    expect(screen.getByText("正在检查删除影响...")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "取消" }));
    await act(async () => {
      resolveImpact({
        workflowId: 2,
        isLastWorkflow: false,
        isDefault: false,
        boundProjectNames: [],
        boundLabelNames: [],
      });
    });

    hangImpactMode = "reject";
    await user.click(await screen.findByRole("button", { name: "删除" }));
    await user.click(screen.getByRole("button", { name: "取消" }));
    await act(async () => {
      rejectImpactFn(new Error("cancelled impact err"));
    });

    // 进入详情页测试空名节点删除弹窗 Escape 关闭 + 从详情右上删除失败后重试成功
    hangImpactMode = "none";
    failImpact = false;
    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(
      await screen.findByRole("button", { name: "查看工作流 主流程" }),
    );
    await user.clear(screen.getByRole("textbox", { name: "工作流名称" }));
    await user.click(
      screen.getByRole("button", { name: "移除节点 未命名节点" }),
    );
    expect(
      screen.getByRole("dialog", { name: "删除流水线节点" }),
    ).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "删除流水线节点" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "选择节点 三步" }));
    await user.click(screen.getByRole("button", { name: "移除节点 三步" }));
    expect(
      screen.getByRole("dialog", { name: "删除流水线节点" }),
    ).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "删除流水线节点" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "删除" }));
    await user.click(await screen.findByRole("button", { name: "确认删除" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("delete failed");
    failDelete = false;
    await user.click(screen.getByRole("button", { name: "确认删除" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "删除工作流" })).toBeNull();
    });
  });
});
