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
import { openShadcnSelect } from "../../../test/select-helpers";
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
    name: "需求澄清",
    nodeType: "interactive",
    enabled: true,
    optional: false,
    rejectToNodeId: null,
    maxReworks: 1,
    reportMode: "comment",
    instruction: "对齐需求边界",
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
      enableLeader: true,
      leaderMemberId: 101,
      maxDispatchRounds: 6,
      members: [
        {
          id: 101,
          teamId: 1,
          name: "需求澄清",
          abbr: "澄",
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
          name: "开发实现",
          abbr: "开",
          avatarColor: "#0f766e",
          summary: "",
          agentProfileId: 10,
          defaultModel: "gpt-5.3-codex",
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
}

function setupBackend(initialWorkflows: WorkflowDefinitionRecord[]) {
  let workflows = [...initialWorkflows];
  const teams = makeTeams();
  let nextId = 200;

  invokeCommandMock.mockImplementation(async (command, args) => {
    const input = ((args as Record<string, unknown> | undefined)?.input ??
      {}) as Record<string, unknown>;
    switch (command) {
      case "list_workflow_definitions":
        return { workflows };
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
      case "save_workflow_definition": {
        const saved: WorkflowDefinitionRecord = {
          id: input.id as number,
          name: String(input.name),
          defaultTeamId: Number(input.defaultTeamId),
          templateKey: (input.templateKey as string | null) ?? null,
          isDefault:
            workflows.find((w) => w.id === input.id)?.isDefault ?? false,
          nodes: (input.nodes as WorkflowNodeConfig[]) ?? [],
          boundProjectNames: [],
          createdAt: 1,
          updatedAt: 2,
        };
        workflows = workflows.map((w) => (w.id === saved.id ? saved : w));
        return saved;
      }
      case "duplicate_workflow_definition": {
        const src = workflows.find((w) => w.id === input.id)!;
        const dup: WorkflowDefinitionRecord = {
          ...src,
          id: nextId++,
          name: `${src.name} 副本`,
          isDefault: false,
          boundProjectNames: [],
        };
        workflows = [...workflows, dup];
        return dup;
      }
      case "set_default_workflow_definition": {
        workflows = workflows.map((w) => ({
          ...w,
          isDefault: w.id === input.id,
        }));
        return workflows.find((w) => w.id === input.id)!;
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

describe("StudioWorkflowsPanel 列表、创建、轨道与删除流", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("默认先进入列表态，展示默认徽标、进行中节点链概览、绑定项目且无 Issue 状态列", async () => {
    setupBackend([
      {
        id: 1,
        name: "标准研发交付",
        defaultTeamId: 1,
        templateKey: "fullstack",
        isDefault: true,
        nodes: [
          makeNode({ id: "n1", name: "需求澄清", optional: false }),
          makeNode({
            id: "n2",
            name: "原型设计",
            nodeType: "agent",
            optional: true,
            enabled: true,
            rejectToNodeId: "n1",
          }),
          makeNode({
            id: "n3",
            name: "跳过步骤",
            nodeType: "agent",
            optional: true,
            enabled: false,
          }),
        ],
        boundProjectNames: ["RedWhisk"],
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 2,
        name: "Bug 快速修复",
        defaultTeamId: 1,
        templateKey: "bugfix",
        isDefault: false,
        nodes: [makeNode({ id: "b1", name: "定位修复", nodeType: "agent" })],
        boundProjectNames: [],
        createdAt: 1,
        updatedAt: 1,
      },
    ]);

    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowsPanel />
      </I18nProvider>,
    );

    expect(
      await screen.findByRole("button", { name: "新建工作流" }),
    ).toBeInTheDocument();
    const grid = container.querySelector(".studio-card-grid") as HTMLElement;
    expect(grid).not.toBeNull();
    expect(within(grid).getByText("默认")).toBeInTheDocument();
    expect(
      grid.querySelector(
        '.studio-pipeline-preview[title="需求澄清 → 原型设计?↺"]',
      ),
    ).not.toBeNull();
    expect(within(grid).getByText("RedWhisk")).toBeInTheDocument();
    expect(within(grid).getByText("未绑定")).toBeInTheDocument();
    expect(screen.queryByText(/待规划|待验收|状态映射/)).toBeNull();
  });

  it("支持加载失败重试与空列表展示", async () => {
    const user = userEvent.setup();
    invokeCommandMock.mockRejectedValueOnce(new Error("workflows down"));

    render(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowsPanel />
      </I18nProvider>,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "workflows down",
    );
    setupBackend([]);
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("暂无工作流")).toBeInTheDocument();
  });

  it("详情支持设为默认、复制与保存，且轨道绝无节点间插入加号/竖线，底部单按钮追加 maxReworks=1 节点", async () => {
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
        nodes: [makeNode({ id: "b1", name: "定位修复", nodeType: "agent" })],
        boundProjectNames: [],
        createdAt: 1,
        updatedAt: 1,
      },
    ]);

    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowsPanel />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "查看工作流 Bug 快速修复" }),
    );
    expect(
      screen.getByText("● 入口：Issue 进入「进行中」"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("◉ 出口：自动流转至「待验收」"),
    ).toBeInTheDocument();

    expect(container.querySelector(".pipeline-connector")).toBeNull();
    expect(container.querySelector(".pipeline-insert")).toBeNull();
    const appendButtons = screen.getAllByRole("button", { name: "添加节点" });
    expect(appendButtons).toHaveLength(1);

    await user.click(appendButtons[0]);
    expect(screen.getByRole("textbox", { name: "节点名称" })).toHaveValue(
      "新节点",
    );
    expect(screen.getByLabelText("返工上限")).toHaveValue(1);
    await openShadcnSelect(user, screen, "进展汇报");
    expect(
      await screen.findByRole("option", { name: "更新进度卡" }),
    ).toHaveAttribute("aria-selected", "true");
    await user.click(screen.getByRole("option", { name: "更新进度卡" }));

    await user.click(screen.getByRole("button", { name: "设为默认" }));
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "设为默认" })).toBeNull();
    });

    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith(
        "save_workflow_definition",
        expect.objectContaining({
          input: expect.objectContaining({
            id: 2,
            nodes: expect.arrayContaining([
              expect.objectContaining({
                name: "新节点",
                nodeType: "agent",
                optional: true,
                maxReworks: 1,
                reportMode: "card",
              }),
            ]),
          }),
        }),
      );
    });

    await user.click(screen.getByRole("button", { name: "复制" }));
    expect(
      await screen.findByRole("textbox", { name: "工作流名称" }),
    ).toHaveValue("Bug 快速修复 副本");

    const backBtn = screen.getByRole("button", { name: "返回" });
    expect(backBtn.textContent?.trim()).toBe("返回");
    expect(backBtn.querySelector("svg")).not.toBeNull();
  });
});
