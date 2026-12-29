import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { invokeCommand } from "../../../shared/commands/command-client";
import type { AgentTeamRecord } from "../../../shared/commands/agent-team-commands";
import type {
  WorkflowDefinitionRecord,
  WorkflowNodeConfig,
} from "../../../shared/commands/workflow-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import {
  openShadcnSelect,
  selectShadcnOption,
} from "../../../test/select-helpers";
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
    name: "节点 1",
    nodeType: "interactive",
    enabled: true,
    optional: false,
    rejectToNodeId: null,
    maxReworks: 1,
    reportMode: "card",
    instruction: "说明",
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

function setupPrimitivesBackend(nodes: WorkflowNodeConfig[]) {
  const workflow: WorkflowDefinitionRecord = {
    id: 1,
    name: "四原语检查流",
    defaultTeamId: 1,
    templateKey: "fullstack",
    isDefault: true,
    nodes,
    boundProjectNames: [],
    createdAt: 1,
    updatedAt: 1,
  };
  const teams: AgentTeamRecord[] = [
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
          name: "架构师",
          abbr: "架",
          avatarColor: "#2563eb",
          summary: "",
          agentProfileId: 10,
          defaultModel: "claude-sonnet-4-6",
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
          name: "未绑定智能体成员",
          abbr: "未",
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
    },
  ];

  invokeCommandMock.mockImplementation(async (command) => {
    switch (command) {
      case "list_workflow_definitions":
        return { workflows: [workflow] };
      case "list_workflow_templates":
        return { templates: [] };
      case "list_agent_teams":
        return { teams };
      case "list_agent_profiles":
        return {
          profiles: [
            {
              id: 10,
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
      case "list_agent_profile_models":
        return {
          models: [
            {
              modelId: "claude-opus-4-6",
              wireModel: "claude-opus-4-6",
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
      default:
        return undefined;
    }
  });
}

describe("StudioWorkflowNodeInspector 4 类原语与严格上游隔离测试", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("interactive 原语展示成员与模型，不展示 requireConfirmAfter、脚本命令或人工检查项", async () => {
    const user = userEvent.setup();
    setupPrimitivesBackend([
      makeNode({ id: "n-int", name: "需求澄清", nodeType: "interactive" }),
    ]);

    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowsPanel />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "查看工作流 四原语检查流" }),
    );
    expect(container.querySelector("select")).toBeNull();

    const inspector = screen.getByLabelText("节点配置检查器");
    expect(
      within(inspector).getByLabelText("执行小队成员"),
    ).toBeInTheDocument();
    expect(within(inspector).getByLabelText("模型覆盖")).toBeInTheDocument();
    expect(
      within(inspector).queryByLabelText("完成后需人工确认才流转到下一节点"),
    ).toBeNull();
    expect(
      within(inspector).queryByLabelText("门禁命令（退出码 0 通过）"),
    ).toBeNull();
    expect(within(inspector).queryByLabelText("人工确认检查项")).toBeNull();
    expect(
      within(inspector).queryByText(/Issue 状态|待规划|待验收/),
    ).toBeNull();
  });

  it("agent 原语展示 requireConfirmAfter、支持模型覆盖选择/清除/刷新，且成员无 profile 时降级只读占位", async () => {
    const user = userEvent.setup();
    setupPrimitivesBackend([
      makeNode({
        id: "n-ag",
        name: "开发实现",
        nodeType: "agent",
        teamMemberId: 101,
        requireConfirmAfter: false,
      }),
    ]);

    render(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowsPanel />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "查看工作流 四原语检查流" }),
    );
    const confirmCheckbox = screen.getByRole("checkbox", {
      name: "完成后需人工确认才流转到下一节点",
    });
    expect(confirmCheckbox).not.toBeChecked();
    await user.click(confirmCheckbox);
    expect(confirmCheckbox).toBeChecked();
    expect(screen.getByText("⏸ 完成后人工确认")).toBeInTheDocument();

    // 选择模型覆盖并恢复成员默认
    await user.click(screen.getByRole("combobox", { name: "模型覆盖" }));
    await user.click(
      await screen.findByRole("option", { name: "claude-opus-4-6" }),
    );
    expect(
      screen.getByRole("combobox", { name: "模型覆盖" }),
    ).toHaveTextContent("claude-opus-4-6");
    await user.click(screen.getByRole("button", { name: "恢复成员默认" }));
    expect(screen.queryByRole("button", { name: "恢复成员默认" })).toBeNull();

    // 刷新模型列表调用 forceRefresh: true
    await user.click(screen.getByRole("combobox", { name: "模型覆盖" }));
    await user.click(await screen.findByRole("button", { name: "刷新模型" }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith(
        "list_agent_profile_models",
        {
          input: { projectId: null, agentProfileId: 10, forceRefresh: true },
        },
      );
    });

    // 切换为无 agentProfileId 成员及未指定成员时模型字段降级禁用
    await selectShadcnOption(user, screen, "执行小队成员", "未绑定智能体成员");
    expect(screen.getByLabelText("模型覆盖")).toBeDisabled();
    await selectShadcnOption(user, screen, "执行小队成员", "未指定成员");
    expect(screen.getByLabelText("模型覆盖")).toBeDisabled();
  });

  it("script 原语仅展示命令与超时，隐藏成员/模型/人工检查项，并可编辑命令与超时", async () => {
    const user = userEvent.setup();
    setupPrimitivesBackend([
      makeNode({
        id: "n-sc",
        name: "门禁脚本",
        nodeType: "script",
        teamMemberId: null,
        command: "pnpm test",
        timeoutSec: 600,
      }),
    ]);

    render(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowsPanel />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "查看工作流 四原语检查流" }),
    );
    const cmdInput = screen.getByLabelText("门禁命令（退出码 0 通过）");
    expect(cmdInput).toHaveValue("pnpm test");
    expect(screen.getByLabelText("超时（秒）")).toHaveValue(600);
    expect(screen.queryByLabelText("执行小队成员")).toBeNull();
    expect(screen.queryByLabelText("人工确认检查项")).toBeNull();

    await user.clear(cmdInput);
    await user.type(cmdInput, "pnpm lint");
    expect(screen.getByText("$ pnpm lint")).toBeInTheDocument();
  });

  it("approval 原语仅展示人工确认检查项，隐藏成员/模型/脚本命令，并支持可选跳过勾选与汇报模式切换", async () => {
    const user = userEvent.setup();
    setupPrimitivesBackend([
      makeNode({
        id: "n-ap",
        name: "发布前人工确认",
        nodeType: "approval",
        optional: true,
        enabled: true,
        teamMemberId: null,
        approvalChecklist: "确认迁移脚本兼容性",
      }),
    ]);

    render(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowsPanel />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "查看工作流 四原语检查流" }),
    );
    expect(screen.getByLabelText("人工确认检查项")).toHaveValue(
      "确认迁移脚本兼容性",
    );
    expect(screen.queryByLabelText("执行小队成员")).toBeNull();
    expect(screen.queryByLabelText("门禁命令（退出码 0 通过）")).toBeNull();

    // 轨道启用复选框关闭后节点卡片进入禁用样式
    const enabledBox = screen.getByRole("checkbox", {
      name: "启用 发布前人工确认",
    });
    await user.click(enabledBox);
    const nodeCard = document.querySelector('[data-node-id="n-ap"]');
    expect(nodeCard).toHaveClass("studio-wf-node--off");

    // 取消勾选“可选节点”会自动恢复 enabled=true
    await user.click(
      screen.getByRole("checkbox", { name: "允许在启动时跳过（可选节点）" }),
    );
    expect(nodeCard).not.toHaveClass("studio-wf-node--off");

    await selectShadcnOption(user, screen, "进展汇报", "另发结论评论");
    expect(
      screen.getByRole("combobox", { name: "进展汇报" }),
    ).toHaveTextContent("另发结论评论");
  });

  it("rejectToNodeId 下拉仅列出严格上游节点（nodes.slice(0, selectedIndex)）", async () => {
    const user = userEvent.setup();
    setupPrimitivesBackend([
      makeNode({ id: "n1", name: "需求澄清", nodeType: "interactive" }),
      makeNode({ id: "n2", name: "开发实现", nodeType: "agent" }),
      makeNode({ id: "n3", name: "Code Review", nodeType: "agent" }),
    ]);

    render(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowsPanel />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "查看工作流 四原语检查流" }),
    );
    await user.click(screen.getByRole("button", { name: "选择节点 开发实现" }));

    await openShadcnSelect(user, screen, "不通过打回（仅限严格上游）");
    expect(
      await screen.findByRole("option", { name: "打回至：需求澄清" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: "打回至：开发实现" }),
    ).toBeNull();
    expect(
      screen.queryByRole("option", { name: "打回至：Code Review" }),
    ).toBeNull();
  });

  it("支持 sub_workflow 模板下拉（排除自身）与 child_issues 屏障说明和确认开关", async () => {
    const user = userEvent.setup();
    const selfWf: WorkflowDefinitionRecord = {
      id: 1,
      name: "主工作流",
      defaultTeamId: 1,
      templateKey: "fullstack",
      isDefault: true,
      nodes: [
        makeNode({ id: "n-sub", name: "子流程节点", nodeType: "sub_workflow" }),
        makeNode({
          id: "n-bar",
          name: "子任务屏障",
          nodeType: "child_issues",
        }),
      ],
      boundProjectNames: [],
      createdAt: 1,
      updatedAt: 1,
    };
    const otherWf: WorkflowDefinitionRecord = {
      id: 2,
      name: "子交付流",
      defaultTeamId: 1,
      templateKey: null,
      isDefault: false,
      nodes: [makeNode({ id: "c1", name: "实现", nodeType: "agent" })],
      boundProjectNames: [],
      createdAt: 1,
      updatedAt: 1,
    };
    invokeCommandMock.mockImplementation(async (cmd) => {
      if (cmd === "list_workflow_definitions") {
        return { workflows: [selfWf, otherWf] };
      }
      if (cmd === "list_workflow_templates") return { templates: [] };
      if (cmd === "list_agent_teams") {
        return {
          teams: [
            {
              id: 1,
              name: "默认小队",
              description: "",
              isDefault: true,
              enableLeader: false,
              leaderMemberId: null,
              maxDispatchRounds: 6,
              members: [],
              createdAt: 1,
              updatedAt: 1,
            },
          ],
        };
      }
      if (cmd === "list_agent_profiles") return { profiles: [] };
      return null;
    });

    render(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowsPanel />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "查看工作流 主工作流" }),
    );

    await openShadcnSelect(user, screen, "目标子工作流");
    expect(
      await screen.findByRole("option", { name: "子交付流" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "主工作流" })).toBeNull();
    await user.click(screen.getByRole("option", { name: "子交付流" }));
    expect(screen.getByText("子工作流：子交付流")).toBeInTheDocument();

    // 清除目标子工作流回退为未选择状态
    await selectShadcnOption(
      user,
      screen,
      "目标子工作流",
      "选择全局工作流模板",
    );
    expect(screen.getByText("未选择目标子工作流")).toBeInTheDocument();

    const subConfirmCheckbox = screen.getByRole("checkbox", {
      name: "完成后需人工确认才流转到下一节点",
    });
    await user.click(subConfirmCheckbox);
    expect(subConfirmCheckbox).toBeChecked();
    const subNodeCard = document.querySelector('[data-node-id="n-sub"]');
    expect(subNodeCard).not.toBeNull();
    expect(
      within(subNodeCard as HTMLElement).getByText("⏸ 完成后人工确认"),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "选择节点 子任务屏障" }),
    );
    expect(screen.getByText(/stage 升序分组执行/)).toBeInTheDocument();
    await user.click(
      screen.getByRole("checkbox", {
        name: "完成后需人工确认才流转到下一节点",
      }),
    );
    const barNodeCard = document.querySelector('[data-node-id="n-bar"]');
    expect(barNodeCard).not.toBeNull();
    expect(
      within(barNodeCard as HTMLElement).getByText("⏸ 完成后人工确认"),
    ).toBeInTheDocument();
  });
});
