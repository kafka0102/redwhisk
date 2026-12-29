import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SavedAgentSkillRecord } from "../../../../shared/agent-skills/managed-skill-commands";
import type { AgentProfileRecord } from "../../../../shared/commands/agent-profile-commands";
import type { AgentTeamRecord } from "../../../../shared/commands/agent-team-commands";
import { invokeCommand } from "../../../../shared/commands/command-client";
import type {
  WorkflowDefinitionRecord,
  WorkflowTemplateSuiteDescriptor,
} from "../../../../shared/commands/workflow-commands";
import { I18nProvider } from "../../../../shared/i18n/i18n";
import { toast } from "../../../../shared/toast";
import { StudioWorkflowsPanel } from "../studio-workflows-panel";

vi.mock("../../../../shared/commands/command-client", () => ({
  invokeCommand: vi.fn(),
}));
vi.mock("../../../../shared/toast", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const invokeMock = vi.mocked(invokeCommand);
const toastSuccessMock = vi.mocked(toast.success);
const baseMember = {
  abbr: "开",
  avatarColor: "#0f766e",
  summary: "",
  agentProfileId: 10,
  defaultModel: null,
  toolPermission: "read_write" as const,
  instructions: "",
  sortOrder: 0,
  requiredSkillIds: [] as number[],
  availableSkillIds: [] as number[],
  createdAt: 1,
  updatedAt: 1,
};

function makeTeam(id = 1, name = "默认研发小队"): AgentTeamRecord {
  return {
    id,
    name,
    description: "",
    isDefault: id === 1,
    enableLeader: false,
    leaderMemberId: null,
    maxDispatchRounds: 6,
    members: [
      { ...baseMember, id: id * 100 + 1, teamId: id, name: "开发实现" },
    ],
    createdAt: 1,
    updatedAt: 1,
  };
}

function makeProfile(id = 10, name = "Codex 主力"): AgentProfileRecord {
  return {
    id,
    name,
    agentType: "codex",
    command: "codex",
    scope: "global",
    projectId: null,
    mode: "json",
    dangerous: false,
    defaultSkill: "",
    promptTemplate: "",
    del: 0,
    displayMode: "json",
    enabled: true,
    displayOrder: id,
  };
}

function makeSkill(
  overrides: Partial<SavedAgentSkillRecord> = {},
): SavedAgentSkillRecord {
  return {
    id: 70,
    name: "tdd",
    scope: "global",
    projectId: null,
    skillPaths: [{ agentType: "claude", path: "/skills/tdd" }],
    sourceKind: "local",
    sourceOrigin: "local",
    sourceUrl: null,
    managedPath: null,
    contentSha256: null,
    summary: "TDD 技能",
    ...overrides,
  };
}

const baseNode = {
  maxReworks: 1,
  reportMode: "card" as const,
  instruction: "",
  command: "",
  timeoutSec: 300,
  recommendedAgentType: "codex" as const,
  requiredSkillName: null as string | null,
};

function makeSuite(): WorkflowTemplateSuiteDescriptor {
  return {
    key: "matt",
    name: "Matt Skills",
    tag: "推荐",
    description: "TDD 与评审套件",
    defaultTeamName: "Matt 研发小队",
    repoBaseUrl: "https://example.com/matt",
    skills: [
      {
        name: "tdd",
        summary: "测试驱动开发",
        gitUrl: "https://example.com/matt/tdd.git",
      },
    ],
    workflows: [
      {
        key: "standard",
        name: "默认标准",
        defaultWorkflowName: "Matt 标准交付流",
        description: "完整流程",
        nodes: [
          {
            ...baseNode,
            id: "impl",
            name: "TDD 实现",
            nodeType: "agent",
            optional: false,
            rejectToNodeId: null,
            maxReworks: 2,
            instruction: "默认实现指令",
            requiredSkillName: "tdd",
          },
          {
            ...baseNode,
            id: "gate",
            name: "门禁脚本",
            nodeType: "script",
            optional: true,
            rejectToNodeId: "impl",
            reportMode: "none",
            command: "pnpm test",
            recommendedAgentType: null,
          },
          {
            ...baseNode,
            id: "review",
            name: "双轴评审",
            nodeType: "interactive",
            optional: true,
            rejectToNodeId: "gate",
            reportMode: "comment",
            instruction: "默认评审指令",
          },
        ],
      },
    ],
  };
}

function makeWorkflow(
  id: number,
  name: string,
  defaultTeamId = 1,
): WorkflowDefinitionRecord {
  return {
    id,
    name,
    defaultTeamId,
    templateKey: "matt_standard",
    isDefault: id === 1,
    nodes: [
      {
        id: "impl",
        name: "TDD 实现",
        nodeType: "agent",
        enabled: true,
        optional: false,
        rejectToNodeId: null,
        maxReworks: 2,
        reportMode: "card",
        instruction: "默认实现指令",
        teamMemberId: defaultTeamId * 100 + 1,
        modelOverride: null,
        requireConfirmAfter: false,
        command: "",
        timeoutSec: 300,
        approvalChecklist: "",
        subWorkflowId: null,
      },
    ],
    boundProjectNames: [],
    createdAt: 1,
    updatedAt: 1,
  };
}

const btn = (name: string | RegExp) => screen.getByRole("button", { name });
const box = (name: string) => screen.getByRole("textbox", { name });

describe("StudioWorkflowWizard 端到端全页向导与 Step 4 方案 A", () => {
  beforeEach(() => vi.clearAllMocks());

  it("列表不拉 skills；完成 4 步裁剪/补 Agent/Git 转托管/Step 4 分栏编辑恢复默认/落库返列表", async () => {
    const user = userEvent.setup();
    const suites = [makeSuite()];
    const teams = [makeTeam(1)];
    let profiles: AgentProfileRecord[] = [];
    const savedSkills = [makeSkill()];
    const workflows = [makeWorkflow(1, "既有工作流", 1)];
    const cli = {
      agentType: "codex" as const,
      displayName: "Codex CLI",
      command: "codex",
      version: "1.0",
    };

    invokeMock.mockImplementation(async (command, args) => {
      const input = ((args as Record<string, unknown> | undefined)?.input ??
        {}) as Record<string, unknown>;
      if (command === "list_workflow_definitions") return { workflows };
      if (command === "list_workflow_templates") return { templates: [] };
      if (command === "list_agent_teams") return { teams };
      if (command === "list_agent_profiles") return { profiles };
      if (command === "list_workflow_template_suites") return { suites };
      if (command === "discover_local_agent_clis") {
        const profileStatuses = profiles.map((p) => ({
          profileId: p.id,
          available: true,
          version: "1.0",
          errorMessage: null,
        }));
        return { profileStatuses, unconfiguredClis: [cli] };
      }
      if (command === "list_saved_agent_skills") return { skills: savedSkills };
      if (command === "list_agent_skills") return { skills: [] };
      if (command === "save_agent_profile") {
        const added = makeProfile(20, String(input.name ?? "Codex CLI"));
        profiles = [...profiles, added];
        return added;
      }
      if (command === "install_skill_from_git") {
        const skill = makeSkill({
          sourceKind: "managed",
          sourceUrl: String(input.sourceUrl ?? ""),
        });
        return { outcome: "overwritten", skill, message: null };
      }
      if (command === "create_workflow_from_wizard") {
        const team = makeTeam(99, String(input.teamName));
        return {
          workflow: makeWorkflow(88, String(input.workflowName), team.id),
          team,
        };
      }
      return undefined;
    });

    render(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowsPanel />
      </I18nProvider>,
    );

    await screen.findByText("既有工作流");
    expect(invokeMock).not.toHaveBeenCalledWith(
      "list_saved_agent_skills",
      expect.anything(),
    );
    expect(invokeMock).not.toHaveBeenCalledWith(
      "list_agent_skills",
      expect.anything(),
    );

    await user.click(btn("新建工作流"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      await screen.findByRole("heading", { name: "从模板新建工作流" }),
    ).toBeInTheDocument();
    const badgeOpts = { selector: "[data-slot='badge']" };
    expect(screen.getByText("Matt Skills", badgeOpts)).toBeInTheDocument();
    expect(screen.getByText("默认标准", badgeOpts)).toBeInTheDocument();
    expect(btn("返回").textContent?.trim()).toBe("返回");
    expect(screen.queryByRole("button", { name: "上一步" })).toBeNull();

    await user.click(screen.getByRole("checkbox", { name: "双轴评审" }));
    expect(btn(/3\. 检查 Skill/)).toBeDisabled();
    await user.click(btn("下一步：检查 Agent"));

    expect(btn("下一步：检查 Skill")).toBeDisabled();
    expect(screen.getByText(/请先确保存在可用 Agent/)).toBeInTheDocument();
    await user.click(btn("添加"));
    await waitFor(() => expect(btn("下一步：检查 Skill")).toBeEnabled());
    expect(screen.queryByText(/请先确保存在可用 Agent/)).toBeNull();
    await user.click(btn("下一步：检查 Skill"));

    expect(btn("下一步：预览与修改")).toBeDisabled();
    expect(screen.getByText(/请先解决全部缺失或未覆盖/)).toBeInTheDocument();
    await user.click(btn("转为官方托管"));
    await waitFor(() => expect(btn("下一步：预览与修改")).toBeEnabled());
    expect(screen.queryByText(/请先解决全部缺失或未覆盖/)).toBeNull();
    await user.click(btn("下一步：预览与修改"));

    await user.clear(box("工作流名称"));
    await user.type(box("工作流名称"), "Matt 定制交付流");
    await user.clear(box("同步生成的配套小队名"));
    await user.type(box("同步生成的配套小队名"), "Matt 定制小队");

    const resetBtn = btn("恢复模板默认");
    expect(resetBtn).toBeDisabled();
    const editor = box("TDD 实现 节点提示词");
    await user.clear(editor);
    await user.type(editor, "自定义实现指令");
    expect(screen.getByText("已修改")).toBeInTheDocument();
    expect(resetBtn).toBeEnabled();
    await user.click(resetBtn);
    expect(editor).toHaveValue("默认实现指令");
    expect(resetBtn).toBeDisabled();
    await user.clear(editor);
    await user.type(editor, "最终实现指令");

    const nav = screen.getByRole("navigation", { name: "保留节点列表" });
    const implBtn = within(nav).getByRole("button", { name: /TDD 实现/ });
    const gateBtn = within(nav).getByRole("button", { name: /门禁脚本/ });
    expect(implBtn).toHaveClass("ring-1");
    expect(gateBtn).not.toHaveClass("ring-1");
    await user.click(gateBtn);
    expect(gateBtn).toHaveClass("ring-1");
    expect(implBtn).not.toHaveClass("ring-1");
    await user.clear(box("脚本命令"));
    await user.type(box("脚本命令"), "pnpm test:ci");
    expect(within(gateBtn).getByText("已修改")).toBeInTheDocument();

    await user.click(btn("保存并生成工作流"));
    const nodes = [
      {
        nodeId: "impl",
        agentProfileId: 20,
        requiredSkillIds: [70],
        instruction: "最终实现指令",
      },
      { nodeId: "gate", command: "pnpm test:ci" },
    ];
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("create_workflow_from_wizard", {
        input: {
          suiteKey: "matt",
          workflowTypeKey: "standard",
          workflowName: "Matt 定制交付流",
          teamName: "Matt 定制小队",
          nodes,
        },
      }),
    );

    const detailName = await screen.findByRole("textbox", {
      name: "工作流名称",
    });
    expect(detailName).toHaveValue("Matt 定制交付流");
    expect(toastSuccessMock).toHaveBeenCalledWith(
      "已生成配套小队并创建工作流。",
    );
    await user.click(btn("返回"));
    expect(await screen.findByText("Matt 定制交付流")).toBeInTheDocument();
    expect(screen.getByText("Matt 定制小队")).toBeInTheDocument();
  });
});
