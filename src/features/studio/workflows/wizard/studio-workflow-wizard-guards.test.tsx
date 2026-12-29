import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SavedAgentSkillRecord } from "../../../../shared/agent-skills/managed-skill-commands";
import type { AgentProfileRecord } from "../../../../shared/commands/agent-profile-commands";
import type { AgentTeamRecord } from "../../../../shared/commands/agent-team-commands";
import { invokeCommand } from "../../../../shared/commands/command-client";
import type {
  CreateWorkflowFromWizardResult,
  WorkflowDefinitionRecord,
  WorkflowTemplateSuiteDescriptor,
  WorkflowTemplateSuiteNode,
} from "../../../../shared/commands/workflow-commands";
import { I18nProvider } from "../../../../shared/i18n/i18n";
import { selectShadcnOption } from "../../../../test/select-helpers";
import { StudioWorkflowsPanel } from "../studio-workflows-panel";
import { StudioWorkflowWizard } from "./studio-workflow-wizard";
import { WorkflowWizardStepReview } from "./workflow-wizard-step-review";

vi.mock("../../../../shared/commands/command-client", () => ({
  invokeCommand: vi.fn(),
}));
vi.mock("../../../../shared/toast", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const invokeMock = vi.mocked(invokeCommand);

function makeTeam(id: number, name: string): AgentTeamRecord {
  return {
    id,
    name,
    description: "",
    isDefault: id === 1,
    enableLeader: false,
    leaderMemberId: null,
    maxDispatchRounds: 6,
    members: [],
    createdAt: 1,
    updatedAt: 1,
  };
}

function makeProfile(id = 10, name = "Codex"): AgentProfileRecord {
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

function makeNode(
  overrides: Partial<WorkflowTemplateSuiteNode> = {},
): WorkflowTemplateSuiteNode {
  return {
    id: "impl",
    name: "TDD 实现",
    nodeType: "agent",
    optional: true,
    rejectToNodeId: null,
    maxReworks: 1,
    reportMode: "card",
    instruction: "默认指令",
    command: "",
    timeoutSec: 300,
    recommendedAgentType: "codex",
    requiredSkillName: "tdd",
    ...overrides,
  };
}

function makeSuite(
  workflows: WorkflowTemplateSuiteDescriptor["workflows"],
): WorkflowTemplateSuiteDescriptor {
  return {
    key: "matt",
    name: "Matt Skills",
    tag: "推荐",
    description: "套件",
    defaultTeamName: "Matt 小队",
    repoBaseUrl: "https://example.com/matt",
    skills: [
      {
        name: "tdd",
        summary: "TDD",
        gitUrl: "https://example.com/tdd.git",
      },
      {
        name: "extra",
        summary: "Extra",
        gitUrl: "https://example.com/extra.git",
      },
    ],
    workflows,
  };
}

function makeManagedSkill(name = "tdd"): SavedAgentSkillRecord {
  return {
    id: 70,
    name,
    scope: "global",
    projectId: null,
    skillPaths: [],
    sourceKind: "managed",
    sourceOrigin: "git",
    sourceUrl: "https://example.com/tdd.git",
    managedPath: "/m",
    contentSha256: null,
    summary: "",
  };
}

function makeWorkflow(
  id: number,
  name: string,
  teamId = 1,
): WorkflowDefinitionRecord {
  return {
    id,
    name,
    defaultTeamId: teamId,
    templateKey: "matt_standard",
    isDefault: id === 1,
    nodes: [],
    boundProjectNames: [],
    createdAt: 1,
    updatedAt: 1,
  };
}

const btn = (name: string | RegExp) => screen.getByRole("button", { name });
const box = (name: string) => screen.getByRole("textbox", { name });

describe("StudioWorkflowWizard 门禁、样式状态与边界隔离", () => {
  beforeEach(() => vi.clearAllMocks());

  it("覆盖加载失败重试、步骤回跳样式与完成态、门禁提示隔离、提交中禁点、报错隔离、更新多小队/多工作流", async () => {
    const user = userEvent.setup();
    let failSuites = true;
    let rejectSubmit = true;
    let resolveSubmit!: (res: CreateWorkflowFromWizardResult) => void;
    const suite = makeSuite([
      {
        key: "standard",
        name: "默认标准",
        defaultWorkflowName: "默认流",
        description: "desc",
        nodes: [
          makeNode(),
          makeNode({
            id: "extra",
            name: "附加节点",
            requiredSkillName: "extra",
          }),
        ],
      },
    ]);

    invokeMock.mockImplementation(async (command) => {
      if (command === "list_workflow_definitions") {
        return {
          workflows: [
            makeWorkflow(1, "既有流一", 1),
            makeWorkflow(2, "既有流二", 2),
          ],
        };
      }
      if (command === "list_workflow_templates") return { templates: [] };
      if (command === "list_agent_teams") {
        return { teams: [makeTeam(1, "一队"), makeTeam(2, "二队")] };
      }
      if (command === "list_agent_profiles") {
        return { profiles: [makeProfile()] };
      }
      if (command === "list_workflow_template_suites") {
        if (failSuites) throw new Error("suite load failed");
        return { suites: [suite] };
      }
      if (command === "discover_local_agent_clis") {
        return {
          profileStatuses: [
            {
              profileId: 10,
              available: true,
              version: "1.0",
              errorMessage: null,
            },
          ],
          unconfiguredClis: [],
        };
      }
      if (command === "list_saved_agent_skills") {
        return { skills: [makeManagedSkill("tdd")] };
      }
      if (command === "list_agent_skills") return { skills: [] };
      if (command === "create_workflow_from_wizard") {
        if (rejectSubmit) throw new Error("wizard save failed");
        return new Promise<CreateWorkflowFromWizardResult>((resolve) => {
          resolveSubmit = resolve;
        });
      }
      return undefined;
    });

    render(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowsPanel />
      </I18nProvider>,
    );

    await user.click(await screen.findByRole("button", { name: "新建工作流" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "suite load failed",
    );
    failSuites = false;
    await user.click(btn("重试"));
    expect(await screen.findByText("保留 2 个节点")).toBeInTheDocument();

    // 验证 Step 1 激活样式 / Step 2 锁定样式（且 Step 2 未解锁不显示勾选图标）
    expect(btn(/1\. 选择模板与节点/)).toHaveClass("font-semibold");
    expect(btn(/2\. 配置 Agent/)).toHaveClass("cursor-not-allowed");
    expect(within(btn(/2\. 配置 Agent/)).getByText("2")).toBeInTheDocument();
    expect(btn(/1\. 选择模板与节点/).querySelector("span")).toHaveClass(
      "text-primary-foreground",
    );

    // 取消全部节点 → 阻断 Step 1 并显示门禁提示
    await user.click(screen.getByRole("checkbox", { name: "TDD 实现" }));
    await user.click(screen.getByRole("checkbox", { name: "附加节点" }));
    expect(btn("下一步：检查 Agent")).toBeDisabled();
    expect(
      screen.getByText("请至少保留一个节点后再继续。"),
    ).toBeInTheDocument();

    // 仅保留 TDD 实现 → 测试「上一步」回跳后推进到 Step 4
    await user.click(screen.getByRole("checkbox", { name: "TDD 实现" }));
    await user.click(btn("下一步：检查 Agent"));
    await user.click(btn("上一步"));
    expect(btn(/1\. 选择模板与节点/)).toHaveClass("font-semibold");
    await user.click(btn(/2\. 配置 Agent/));
    await user.click(btn("下一步：检查 Skill"));
    await user.click(btn("下一步：预览与修改"));
    expect(screen.queryByText(/请填写工作流名称/)).toBeNull();

    // Step 1 已解锁且已完成（显示 Check 图标与成功圆圈），Step 4 激活
    const step1 = btn(/1\. 选择模板与节点/);
    expect(step1).toHaveClass("text-foreground");
    expect(step1).not.toHaveClass("font-semibold");
    expect(step1.querySelector("span")).toHaveClass(
      "text-[var(--color-success)]",
    );
    expect(within(step1).queryByText("1")).toBeNull();

    // 空名称禁用提交并展示 Step 4 门禁提示
    await user.clear(box("工作流名称"));
    expect(btn("保存并生成工作流")).toBeDisabled();
    expect(
      screen.getByText("请填写工作流名称与配套小队名后再生成。"),
    ).toBeInTheDocument();
    await user.type(box("工作流名称"), "覆盖既有小队流");
    await user.clear(box("同步生成的配套小队名"));
    expect(btn("保存并生成工作流")).toBeDisabled();
    await user.type(box("同步生成的配套小队名"), "已更新一队");

    // 跳回 Step 1 勾回缺少 skill 的附加节点再直跳 Step 4 → 禁提交（隔离 skillEvaluation.allReady）
    // 跳回 Step 1 时 stepNum(1) < unlockedStep(4) 但 isActive=true，仍显示数字 "1" 而非成功勾选
    await user.click(step1);
    expect(within(step1).getByText("1")).toBeInTheDocument();
    expect(step1.querySelector("span")).not.toHaveClass(
      "text-[var(--color-success)]",
    );
    await user.click(screen.getByRole("checkbox", { name: "附加节点" }));
    await user.click(btn(/4\. 预览与保存/));
    expect(btn("保存并生成工作流")).toBeDisabled();
    await user.click(btn(/1\. 选择模板与节点/));
    await user.click(screen.getByRole("checkbox", { name: "附加节点" }));
    await user.click(btn(/4\. 预览与保存/));
    expect(btn("保存并生成工作流")).toBeEnabled();

    // 跳回 Step 1 取消全部节点再直跳 Step 4 → 不得误显 Step 1 门禁提示，且禁用提交
    await user.click(btn(/1\. 选择模板与节点/));
    await user.click(screen.getByRole("checkbox", { name: "TDD 实现" }));
    await user.click(btn(/4\. 预览与保存/));
    expect(screen.queryByText("请至少保留一个节点后再继续。")).toBeNull();
    expect(btn("保存并生成工作流")).toBeDisabled();
    await user.click(btn(/1\. 选择模板与节点/));
    await user.click(screen.getByRole("checkbox", { name: "TDD 实现" }));
    await user.click(btn(/4\. 预览与保存/));

    // 提交报错仅在 Step 4 展示，跳回 Step 1 不泄漏 alert
    await user.click(btn("保存并生成工作流"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "wizard save failed",
    );
    await user.click(btn(/1\. 选择模板与节点/));
    expect(screen.queryByRole("alert")).toBeNull();
    await user.click(btn(/4\. 预览与保存/));

    // 重试进入生成中态：步骤按钮、返回、取消均禁用
    rejectSubmit = false;
    await user.click(btn("保存并生成工作流"));
    expect(btn("生成中...")).toBeDisabled();
    expect(btn(/1\. 选择模板与节点/)).toBeDisabled();
    expect(btn("返回")).toBeDisabled();
    expect(btn("取消")).toBeDisabled();
    await act(async () => {
      resolveSubmit({
        workflow: makeWorkflow(1, "覆盖既有小队流", 1),
        team: makeTeam(1, "已更新一队"),
      });
    });

    await user.click(await screen.findByRole("button", { name: "返回" }));
    expect(await screen.findByText("已更新一队")).toBeInTheDocument();
    expect(screen.getByText("既有流二")).toBeInTheDocument();
    expect(screen.getByText("二队")).toBeInTheDocument();
  });

  it("覆盖无 activeWorkflow 顶栏、generic teamId/teams 独立门禁及 StepReview 回退/未分配/提交中禁重置", async () => {
    const user = userEvent.setup();
    invokeMock.mockImplementation(async (command) => {
      if (command === "list_workflow_template_suites") {
        return { suites: [makeSuite([])] };
      }
      if (command === "discover_local_agent_clis") {
        return { profileStatuses: [], unconfiguredClis: [] };
      }
      if (command === "list_saved_agent_skills") return { skills: [] };
      if (command === "list_agent_skills") return { skills: [] };
      return undefined;
    });

    // teams=[team1] → 选模板后按钮启用；rerender teams=[]（genericTeamId 仍非 null）→ 禁提交
    const view = render(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowWizard
          teams={[makeTeam(1, "一队")]}
          profiles={[]}
          templates={[]}
          onBack={vi.fn()}
          onCreated={vi.fn()}
          onGenericCreated={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByText("Matt Skills", {
        selector: "[data-slot='badge']",
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText("默认标准")).toBeNull();
    await user.click(btn(/通用 \/ 空白模板/));
    expect(btn("创建工作流")).toBeDisabled();
    await user.click(screen.getByRole("radio", { name: /标准研发交付/ }));
    expect(btn("创建工作流")).toBeEnabled();
    view.rerender(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowWizard
          teams={[]}
          profiles={[]}
          templates={[]}
          onBack={vi.fn()}
          onCreated={vi.fn()}
          onGenericCreated={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(btn("创建工作流")).toBeDisabled();
    view.unmount();

    // teams=[] 初始挂载（genericTeamId === null）→ rerender teams=[team1] 仍禁提交
    const view2 = render(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowWizard
          teams={[]}
          profiles={[]}
          templates={[]}
          onBack={vi.fn()}
          onCreated={vi.fn()}
          onGenericCreated={vi.fn()}
        />
      </I18nProvider>,
    );
    await user.click(
      await screen.findByRole("button", { name: /通用 \/ 空白模板/ }),
    );
    await user.click(
      within(view2.container).getByRole("radio", { name: /标准研发交付/ }),
    );
    view2.rerender(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowWizard
          teams={[makeTeam(1, "一队")]}
          profiles={[]}
          templates={[]}
          onBack={vi.fn()}
          onCreated={vi.fn()}
          onGenericCreated={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(
      within(view2.container).getByRole("button", { name: "创建工作流" }),
    ).toBeDisabled();
    view2.unmount();

    // StepReview：selectedReviewNodeId 不匹配回退首节点、未分配 Agent 文案、已修改且 isSubmitting 禁重置、空节点
    const review = render(
      <I18nProvider fixedLocale="zh">
        <WorkflowWizardStepReview
          workflowName="审"
          teamName="队"
          enabledNodes={[makeNode()]}
          assignments={{}}
          profiles={[]}
          selectedReviewNodeId="not-found"
          instructionOverrides={{ impl: "已改动" }}
          commandOverrides={{}}
          isSubmitting
          onChangeWorkflowName={vi.fn()}
          onChangeTeamName={vi.fn()}
          onSelectReviewNode={vi.fn()}
          onUpdateNodePrompt={vi.fn()}
          onResetNodePrompt={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(
      within(review.container).getAllByText("未分配 Agent").length,
    ).toBeGreaterThan(0);
    expect(
      within(review.container).getByRole("button", { name: "恢复模板默认" }),
    ).toBeDisabled();
    review.rerender(
      <I18nProvider fixedLocale="zh">
        <WorkflowWizardStepReview
          workflowName="空"
          teamName="队"
          enabledNodes={[]}
          assignments={{}}
          profiles={[]}
          selectedReviewNodeId={null}
          instructionOverrides={{}}
          commandOverrides={{}}
          isSubmitting={false}
          onChangeWorkflowName={vi.fn()}
          onChangeTeamName={vi.fn()}
          onSelectReviewNode={vi.fn()}
          onUpdateNodePrompt={vi.fn()}
          onResetNodePrompt={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByText("当前无保留节点可预览。")).toBeInTheDocument();
  });

  it("仅 agentEvaluation.ok 为 false 时 Step 4 保存按钮保持禁用（隔离向导提交门禁 [4/5]）", async () => {
    const user = userEvent.setup();
    const suite = makeSuite([
      {
        key: "standard",
        name: "默认标准",
        defaultWorkflowName: "默认流",
        description: "desc",
        nodes: [
          makeNode(),
          makeNode({
            id: "review",
            name: "补充节点",
            requiredSkillName: null,
          }),
        ],
      },
    ]);

    invokeMock.mockImplementation(async (command) => {
      if (command === "list_workflow_template_suites") {
        return { suites: [suite] };
      }
      if (command === "discover_local_agent_clis") {
        return {
          profileStatuses: [
            {
              profileId: 10,
              available: true,
              version: "1.0",
              errorMessage: null,
            },
          ],
          unconfiguredClis: [],
        };
      }
      if (command === "list_saved_agent_skills") {
        return { skills: [makeManagedSkill("tdd")] };
      }
      if (command === "list_agent_skills") return { skills: [] };
      return undefined;
    });

    render(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowWizard
          teams={[makeTeam(1, "一队")]}
          profiles={[makeProfile(10, "Codex")]}
          templates={[]}
          onBack={vi.fn()}
          onCreated={vi.fn()}
          onGenericCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(await screen.findByText("保留 2 个节点")).toBeInTheDocument();

    // Step 1 先关闭可选且无 skill 依赖的补充节点，使 Step 2 一键统一应用只写回已启用节点
    await user.click(screen.getByRole("checkbox", { name: "补充节点" }));
    await user.click(btn("下一步：检查 Agent"));
    await selectShadcnOption(user, screen, "一键统一应用", "Codex");
    await user.click(btn("下一步：检查 Skill"));
    await user.click(btn("下一步：预览与修改"));
    expect(btn("保存并生成工作流")).toBeEnabled();

    // 跳回 Step 1 重开补充节点后直跳 Step 4：
    // enabledNodes.length > 0、名称均非空、skillEvaluation.allReady === true，唯独 agentEvaluation.ok === false
    await user.click(btn(/1\. 选择模板与节点/));
    await user.click(screen.getByRole("checkbox", { name: "补充节点" }));
    await user.click(btn(/4\. 预览与保存/));
    expect(btn("保存并生成工作流")).toBeDisabled();
    expect(
      screen.getByText("请填写工作流名称与配套小队名后再生成。"),
    ).toBeInTheDocument();

    // 恢复模板推荐补齐 Agent 分配后，同一状态即刻恢复可提交
    await user.click(btn(/2\. 配置 Agent/));
    await user.click(btn("恢复模板推荐"));
    await user.click(btn(/4\. 预览与保存/));
    expect(btn("保存并生成工作流")).toBeEnabled();
  });
});
