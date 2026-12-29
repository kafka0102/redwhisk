import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { invokeCommand } from "../../../shared/commands/command-client";
import type { AgentTeamRecord } from "../../../shared/commands/agent-team-commands";
import type {
  WorkflowDefinitionRecord,
  WorkflowNodeConfig,
} from "../../../shared/commands/workflow-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { toast } from "../../../shared/toast";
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
const toastSuccessMock = vi.mocked(toast.success);

function makeNode(
  overrides: Partial<WorkflowNodeConfig> = {},
): WorkflowNodeConfig {
  return {
    id: "nd-1",
    name: "节点 1",
    nodeType: "agent",
    enabled: true,
    optional: false,
    rejectToNodeId: null,
    maxReworks: 1,
    reportMode: "card",
    instruction: "指令内容",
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
      name: "全栈小队",
      description: "",
      isDefault: true,
      enableLeader: false,
      leaderMemberId: null,
      maxDispatchRounds: 6,
      members: [
        {
          id: 101,
          teamId: 1,
          name: "开发 A",
          abbr: "开",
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
      ],
      createdAt: 1,
      updatedAt: 1,
    },
    {
      id: 2,
      name: "修复小队",
      description: "",
      isDefault: false,
      enableLeader: false,
      leaderMemberId: null,
      maxDispatchRounds: 4,
      members: [
        {
          id: 201,
          teamId: 2,
          name: "修复 B",
          abbr: "修",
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

function setupCatalog(workflows: WorkflowDefinitionRecord[]) {
  const teams = makeTeams();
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
      default:
        return undefined;
    }
  });
}

describe("StudioWorkflows 重排清理、校验与异步代际隔离", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("拖拽重排与上移/下移后若原 rejectToNodeId 不再严格上游则自动清空，仍上游者保留", async () => {
    const user = userEvent.setup();
    setupCatalog([
      {
        id: 1,
        name: "重排测试流",
        defaultTeamId: 1,
        templateKey: "fullstack",
        isDefault: true,
        nodes: [
          makeNode({ id: "n1", name: "需求澄清", nodeType: "interactive" }),
          makeNode({
            id: "n2",
            name: "开发实现",
            nodeType: "agent",
            rejectToNodeId: "n1",
          }),
          makeNode({
            id: "n3",
            name: "Code Review",
            nodeType: "agent",
            rejectToNodeId: "n2",
          }),
        ],
        boundProjectNames: [],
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
      await screen.findByRole("button", { name: "查看工作流 重排测试流" }),
    );
    expect(screen.getByText("↺ 不通过 → 需求澄清 (≤1)")).toBeInTheDocument();
    expect(screen.getByText("↺ 不通过 → 开发实现 (≤1)")).toBeInTheDocument();

    // 拖拽把 n2（开发实现）移到 n1（需求澄清）之前 -> n2 的 rejectToNodeId="n1" 变为下游，被清空；n3 的 rejectToNodeId="n2" 仍严格上游，保留
    const n2Card = document.querySelector('[data-node-id="n2"]')!;
    const n1Card = document.querySelector('[data-node-id="n1"]')!;
    fireEvent.dragStart(n2Card);
    fireEvent.dragOver(n1Card);
    fireEvent.drop(n1Card);
    fireEvent.dragEnd(n2Card);

    expect(screen.queryByText("↺ 不通过 → 需求澄清 (≤1)")).toBeNull();
    expect(screen.getByText("↺ 不通过 → 开发实现 (≤1)")).toBeInTheDocument();
    expect(toastSuccessMock).toHaveBeenCalledWith(
      expect.stringContaining("自动清空 1 个不再严格上游的打回目标"),
    );

    // 通过无障碍上移按钮将 n3（Code Review）上移到第一位，其 rejectToNodeId="n2" 也被自动清空
    await user.click(screen.getByRole("button", { name: "上移 Code Review" }));
    await user.click(screen.getByRole("button", { name: "上移 Code Review" }));
    expect(screen.queryByText("↺ 不通过 → 开发实现 (≤1)")).toBeNull();
  });

  it("切换默认小队自动清空不属于新小队的节点成员指派；保存前校验拦截非法字段", async () => {
    const user = userEvent.setup();
    setupCatalog([
      {
        id: 1,
        name: "校验流",
        defaultTeamId: 1,
        templateKey: "fullstack",
        isDefault: true,
        nodes: [
          makeNode({ id: "n1", name: "开发实现", teamMemberId: 101 }),
          makeNode({
            id: "n2",
            name: "门禁脚本",
            nodeType: "script",
            teamMemberId: null,
            command: "pnpm test",
          }),
        ],
        boundProjectNames: [],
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
      await screen.findByRole("button", { name: "查看工作流 校验流" }),
    );
    expect(
      screen.getByRole("combobox", { name: "执行小队成员" }),
    ).toHaveTextContent("开发 A");

    await selectShadcnOption(user, screen, "默认小队", "修复小队");
    expect(
      screen.getByRole("combobox", { name: "执行小队成员" }),
    ).toHaveTextContent("未指定成员");

    // 切到脚本节点并清空命令 -> 触发保存校验拦截
    await user.click(screen.getByRole("button", { name: "选择节点 门禁脚本" }));
    await user.clear(screen.getByLabelText("门禁命令（退出码 0 通过）"));
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "已启用的脚本节点必须填写执行命令。",
    );
    expect(invokeCommandMock).not.toHaveBeenCalledWith(
      "save_workflow_definition",
      expect.anything(),
    );

    // 清空工作流名称 -> 触发名称校验
    await user.clear(screen.getByRole("textbox", { name: "工作流名称" }));
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(screen.getByRole("alert")).toHaveTextContent("工作流名称不能为空。");
  });

  it("节点检查器 key 隔离：切换节点重置 Markdown 编辑/预览状态；返回或卸载时过时异步响应不写脏草稿", async () => {
    const user = userEvent.setup();
    let resolveSave!: (value: WorkflowDefinitionRecord) => void;
    const teams = makeTeams();
    const initialWf: WorkflowDefinitionRecord = {
      id: 1,
      name: "竞态流",
      defaultTeamId: 1,
      templateKey: "fullstack",
      isDefault: true,
      nodes: [
        makeNode({ id: "n1", name: "节点甲", instruction: "甲指令" }),
        makeNode({ id: "n2", name: "节点乙", instruction: "乙指令" }),
      ],
      boundProjectNames: [],
      createdAt: 1,
      updatedAt: 1,
    };

    invokeCommandMock.mockImplementation(async (command) => {
      switch (command) {
        case "list_workflow_definitions":
          return { workflows: [initialWf] };
        case "list_workflow_templates":
          return { templates: [] };
        case "list_agent_teams":
          return { teams };
        case "list_agent_profiles":
          return { profiles: [] };
        case "save_workflow_definition":
          return new Promise<WorkflowDefinitionRecord>((resolve) => {
            resolveSave = resolve;
          });
        default:
          return undefined;
      }
    });

    const view = render(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowsPanel />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "查看工作流 竞态流" }),
    );
    await user.click(screen.getByRole("button", { name: "预览" }));
    expect(screen.getByRole("button", { name: "预览" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // 切换至节点乙，由于 key={selectedNode.id}，编辑器重置回「编辑」态
    await user.click(screen.getByRole("button", { name: "选择节点 节点乙" }));
    expect(screen.getByRole("button", { name: "编辑" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // 发起保存后立即点击返回，过时 resolve 不应把界面拉回详情
    await user.click(screen.getByRole("button", { name: "保存" }));
    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(
      await screen.findByRole("button", { name: "新建工作流" }),
    ).toBeInTheDocument();

    await act(async () => {
      resolveSave({ ...initialWf, name: "过期保存结果" });
    });
    expect(screen.queryByRole("textbox", { name: "工作流名称" })).toBeNull();
    await waitFor(() => {
      expect(screen.getByText("过期保存结果")).toBeInTheDocument();
    });

    view.unmount();
  });
});
