import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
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
import { useWorkflowNodeDraft } from "./use-workflow-node-draft";
import type { WorkflowDraft } from "./workflow-draft-utils";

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
  ];
}

describe("StudioWorkflows 检查器补全与异步卸载竞态覆盖", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("检查器完整输入切换（optional开启、选上游reject、合法maxReworks、nodeType切换与空节点工作流）", async () => {
    const user = userEvent.setup();
    const teams = makeTeams();
    const wf: WorkflowDefinitionRecord = {
      id: 1,
      name: "全字段",
      defaultTeamId: 1,
      templateKey: "fullstack",
      isDefault: true,
      nodes: [
        makeNode({
          id: "n1",
          name: "一步",
          nodeType: "interactive",
          teamMemberId: null,
        }),
        makeNode({
          id: "n2",
          name: "二步",
          nodeType: "approval",
          teamMemberId: 101,
          rejectToNodeId: "n1",
        }),
      ],
      boundProjectNames: [],
      createdAt: 1,
      updatedAt: 1,
    };

    invokeCommandMock.mockImplementation(async (command) => {
      switch (command) {
        case "list_workflow_definitions":
          return { workflows: [wf] };
        case "list_workflow_templates":
          return { templates: [] };
        case "list_agent_teams":
          return { teams };
        case "list_agent_profiles":
          return { profiles: [] };
        case "save_workflow_definition":
        case "duplicate_workflow_definition":
          throw new Error("rpc fail");
        default:
          return undefined;
      }
    });

    const panel = render(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowsPanel pendingTarget={{ workflowId: 9999, nonce: 1 }} />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "查看工作流 全字段" }),
    );
    const n1Card = document.querySelector('[data-node-id="n1"]')!;
    fireEvent.dragStart(n1Card);
    fireEvent.dragOver(n1Card);
    fireEvent.dragLeave(n1Card);
    fireEvent.drop(n1Card);
    fireEvent.dragEnd(n1Card);

    await user.click(screen.getByRole("button", { name: "选择节点 二步" }));
    // 开启 optional 勾选，再切回 false
    const optCheckbox = screen.getByRole("checkbox", {
      name: "允许在启动时跳过（可选节点）",
    });
    await user.click(optCheckbox);
    expect(optCheckbox).toBeChecked();

    await user.type(screen.getByLabelText("人工确认检查项"), "核对回滚");
    await user.clear(screen.getByLabelText("返工上限"));
    await user.type(screen.getByLabelText("返工上限"), "3");
    expect(screen.getByLabelText("返工上限")).toHaveValue(3);

    await selectShadcnOption(
      user,
      screen,
      "不通过打回（仅限严格上游）",
      "不打回（失败直接挂起或重试）",
    );
    await selectShadcnOption(
      user,
      screen,
      "不通过打回（仅限严格上游）",
      "打回至：一步",
    );
    await user.type(
      screen.getByRole("textbox", { name: "节点任务指令（Markdown）" }),
      "新指令",
    );

    await selectShadcnOption(user, screen, "节点类型", "脚本门禁");
    await user.type(
      screen.getByLabelText("门禁命令（退出码 0 通过）"),
      "pnpm test",
    );
    await user.clear(screen.getByLabelText("超时（秒）"));
    await user.type(screen.getByLabelText("超时（秒）"), "120");

    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("rpc fail");
    await user.click(screen.getByRole("button", { name: "复制" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("rpc fail");

    await user.click(screen.getByRole("button", { name: "下移 一步" }));
    panel.unmount();

    // 空节点工作流渲染 + hook 边界防护
    const emptyPanel = render(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowsPanel pendingTarget={{ workflowId: 1, nonce: 10 }} />
      </I18nProvider>,
    );
    emptyPanel.unmount();

    const { result } = renderHook(() => {
      const [draft, setDraft] = useState<WorkflowDraft | null>(null);
      return useWorkflowNodeDraft({ draft, setDraft, teams });
    });
    act(() => {
      result.current.appendNode();
      result.current.reorderNodes(0, 1);
      result.current.removeNodeFromDraft("x");
      result.current.changeDefaultTeam(1);
    });
    expect(result.current.selectedNode).toBeNull();

    // draft 非空但团队无成员/未知团队/选中非删节点/selectedNodeId未命中回退
    const { result: draftHook } = renderHook(() => {
      const [draft, setDraft] = useState<WorkflowDraft | null>({
        id: 1,
        name: "d",
        defaultTeamId: 999,
        templateKey: null,
        isDefault: false,
        nodes: [makeNode({ id: "k1" }), makeNode({ id: "k2" })],
      });
      return useWorkflowNodeDraft({ draft, setDraft, teams });
    });
    act(() => {
      draftHook.current.setSelectedNodeId("missing-id");
      draftHook.current.changeDefaultTeam(999);
      draftHook.current.appendNode();
    });
    act(() => {
      draftHook.current.setSelectedNodeId("k2");
    });
    act(() => {
      draftHook.current.removeNodeFromDraft("k1");
    });
    expect(draftHook.current.selectedNode?.id).toBe("k2");
  });
});
