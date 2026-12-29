import { render, screen, within } from "@testing-library/react";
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

function setupBackend(nodes: WorkflowNodeConfig[]) {
  const workflow: WorkflowDefinitionRecord = {
    id: 1,
    name: "徽标隔离流",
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

  invokeCommandMock.mockImplementation(async (command) => {
    switch (command) {
      case "list_workflow_definitions":
        return { workflows: [workflow] };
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

describe("StudioWorkflowPipelineTrack 条件徽标隔离测试", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("带上游打回目标的 agent 节点勾选完成后人工确认并切换为 script 时，仅保留打回徽标且隐藏人工确认徽标", async () => {
    const user = userEvent.setup();
    setupBackend([
      makeNode({ id: "n1", name: "需求澄清", nodeType: "interactive" }),
      makeNode({
        id: "n2",
        name: "开发实现",
        nodeType: "agent",
        rejectToNodeId: "n1",
        maxReworks: 2,
        requireConfirmAfter: false,
      }),
    ]);

    render(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowsPanel />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "查看工作流 徽标隔离流" }),
    );
    await user.click(screen.getByRole("button", { name: "选择节点 开发实现" }));

    await user.click(
      screen.getByRole("checkbox", {
        name: "完成后需人工确认才流转到下一节点",
      }),
    );

    const nodeCard = document.querySelector<HTMLElement>('[data-node-id="n2"]');
    expect(nodeCard).not.toBeNull();
    expect(
      within(nodeCard!).getByText("↺ 不通过 → 需求澄清 (≤2)"),
    ).toBeInTheDocument();
    expect(within(nodeCard!).getByText("⏸ 完成后人工确认")).toBeInTheDocument();

    await selectShadcnOption(user, screen, "节点类型", "脚本门禁");

    expect(
      within(nodeCard!).getByText("↺ 不通过 → 需求澄清 (≤2)"),
    ).toBeInTheDocument();
    expect(within(nodeCard!).queryByText("⏸ 完成后人工确认")).toBeNull();
  });
});
