import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { AgentTeamRecord } from "../../../../shared/commands/agent-team-commands";
import type {
  WorkflowTemplateDescriptor,
  WorkflowTemplateSuiteDescriptor,
  WorkflowTemplateSuiteNode,
  WorkflowTemplateSuiteWorkflow,
} from "../../../../shared/commands/workflow-commands";
import { I18nProvider } from "../../../../shared/i18n/i18n";
import { selectShadcnOption } from "../../../../test/select-helpers";
import { WorkflowWizardStepTemplate } from "./workflow-wizard-step-template";

function makeNode(
  overrides: Partial<WorkflowTemplateSuiteNode> = {},
): WorkflowTemplateSuiteNode {
  return {
    id: "plan",
    name: "规划",
    nodeType: "agent",
    optional: false,
    rejectToNodeId: null,
    maxReworks: 1,
    reportMode: "card",
    instruction: "默认指令",
    command: "",
    timeoutSec: 300,
    recommendedAgentType: "codex",
    requiredSkillName: null,
    ...overrides,
  };
}

function makeWorkflow(
  overrides: Partial<WorkflowTemplateSuiteWorkflow> = {},
): WorkflowTemplateSuiteWorkflow {
  return {
    key: "standard",
    name: "默认标准",
    defaultWorkflowName: "Matt 标准流",
    description: "覆盖规划、开发、评审与验证",
    nodes: [
      makeNode({ id: "plan", name: "规划", requiredSkillName: "spec" }),
      makeNode({
        id: "review",
        name: "代码评审",
        nodeType: "interactive",
        optional: true,
        rejectToNodeId: "plan",
        recommendedAgentType: "claude",
        requiredSkillName: "review",
      }),
      makeNode({
        id: "verify",
        name: "集成验证",
        nodeType: "script",
        rejectToNodeId: "review",
        recommendedAgentType: null,
        requiredSkillName: null,
        command: "pnpm test",
      }),
    ],
    ...overrides,
  };
}

function makeSuite(
  overrides: Partial<WorkflowTemplateSuiteDescriptor> = {},
): WorkflowTemplateSuiteDescriptor {
  return {
    key: "matt",
    name: "Matt Skills",
    tag: "推荐",
    description: "Matt 工程化工作流套件",
    defaultTeamName: "Matt 小队",
    repoBaseUrl: "https://example.com/matt.git",
    skills: [],
    workflows: [
      makeWorkflow(),
      makeWorkflow({
        key: "bugfix",
        name: "Bug 修复",
        defaultWorkflowName: "Matt Bug 修复",
        description: "快速复现与回归修复",
      }),
      makeWorkflow({
        key: "normal",
        name: "普通",
        defaultWorkflowName: "Matt 普通流",
        description: "常规开发流程",
      }),
    ],
    ...overrides,
  };
}

function makeTeam(overrides: Partial<AgentTeamRecord> = {}): AgentTeamRecord {
  return {
    id: 1,
    name: "核心小队",
    description: "",
    isDefault: true,
    enableLeader: false,
    leaderMemberId: null,
    maxDispatchRounds: 3,
    members: [],
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

function renderZh(ui: React.ReactElement) {
  return render(<I18nProvider fixedLocale="zh">{ui}</I18nProvider>);
}

describe("WorkflowWizardStepTemplate (Step 1)", () => {
  it("渲染三张套件卡并支持切换套件与工作流类型", async () => {
    const user = userEvent.setup();
    const mattSuite = makeSuite();
    const gstackSuite = makeSuite({
      key: "gstack",
      name: "gstack",
      tag: "角色化",
      description: "gstack 交付套件",
    });
    const activeWorkflow = mattSuite.workflows[0];
    const onSelectSuite = vi.fn();
    const onSelectWorkflowType = vi.fn();

    renderZh(
      <WorkflowWizardStepTemplate
        suites={[mattSuite, gstackSuite]}
        selectedSuiteKey="matt"
        selectedWorkflowTypeKey="standard"
        activeSuite={mattSuite}
        activeWorkflow={activeWorkflow}
        enabledNodeIds={{}}
        enabledNodes={activeWorkflow.nodes}
        templates={[]}
        teams={[makeTeam()]}
        genericTemplateKey=""
        genericWorkflowName=""
        genericTeamId={1}
        genericError={null}
        isSubmittingGeneric={false}
        onSelectSuite={onSelectSuite}
        onSelectWorkflowType={onSelectWorkflowType}
        onToggleOptionalNode={vi.fn()}
        onSelectGenericTemplate={vi.fn()}
        onChangeGenericWorkflowName={vi.fn()}
        onChangeGenericTeamId={vi.fn()}
      />,
    );

    const mattBtn = screen.getByRole("button", { name: /Matt Skills/ });
    const gstackBtn = screen.getByRole("button", { name: /gstack/ });
    const genericBtn = screen.getByRole("button", { name: /通用 \/ 空白模板/ });

    expect(mattBtn).toHaveAttribute("aria-pressed", "true");
    expect(mattBtn).toHaveClass("studio-wf-tpl-card--selected");
    expect(gstackBtn).toHaveAttribute("aria-pressed", "false");
    expect(gstackBtn).not.toHaveClass("studio-wf-tpl-card--selected");
    expect(genericBtn).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("保留 3 个节点")).toBeInTheDocument();
    expect(screen.getByText("需 2 个 Skill")).toBeInTheDocument();

    await user.click(gstackBtn);
    expect(onSelectSuite).toHaveBeenCalledWith("gstack");

    await user.click(genericBtn);
    expect(onSelectSuite).toHaveBeenCalledWith("generic");

    const stdBtn = screen.getByRole("button", { name: /默认标准/ });
    const bugfixBtn = screen.getByRole("button", { name: /Bug 修复/ });
    expect(stdBtn).toHaveClass("studio-wf-tpl-card--selected");
    expect(bugfixBtn).not.toHaveClass("studio-wf-tpl-card--selected");
    expect(bugfixBtn).toHaveAttribute("aria-pressed", "false");
    await user.click(bugfixBtn);
    expect(onSelectWorkflowType).toHaveBeenCalledWith("bugfix");
  });

  it(" suites 为空时套件卡回退 i18n 文案且必选锁定/可选可裁剪并显示打回绕行与清空提示", async () => {
    const user = userEvent.setup();
    const workflow = makeWorkflow({
      nodes: [
        makeNode({
          id: "n1",
          name: "需求",
          nodeType: "approval",
          optional: true,
          rejectToNodeId: "trimmed-root",
          recommendedAgentType: null,
          requiredSkillName: "spec",
        }),
        makeNode({
          id: "n2",
          name: "实现",
          nodeType: "sub_workflow",
          optional: false,
          rejectToNodeId: "n1",
          recommendedAgentType: "codex",
          requiredSkillName: "spec",
        }),
        makeNode({
          id: "n3",
          name: "屏障",
          nodeType: "child_issues",
          optional: true,
          rejectToNodeId: "n1",
          recommendedAgentType: null,
          requiredSkillName: null,
        }),
      ],
    });
    const onToggleOptionalNode = vi.fn();

    renderZh(
      <WorkflowWizardStepTemplate
        suites={[]}
        selectedSuiteKey="matt"
        selectedWorkflowTypeKey="standard"
        activeSuite={makeSuite({ workflows: [workflow] })}
        activeWorkflow={workflow}
        enabledNodeIds={{ n1: false, n2: false }}
        enabledNodes={[workflow.nodes[1], workflow.nodes[2]]}
        templates={[]}
        teams={[]}
        genericTemplateKey=""
        genericWorkflowName=""
        genericTeamId={null}
        genericError={null}
        isSubmittingGeneric={false}
        onSelectSuite={vi.fn()}
        onSelectWorkflowType={vi.fn()}
        onToggleOptionalNode={onToggleOptionalNode}
        onSelectGenericTemplate={vi.fn()}
        onChangeGenericWorkflowName={vi.fn()}
        onChangeGenericTeamId={vi.fn()}
      />,
    );

    expect(
      screen.getByRole("button", { name: /Matt Skills/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /gstack/ })).toBeInTheDocument();
    expect(screen.getByText("保留 2 个节点")).toBeInTheDocument();
    expect(screen.getByText("需 1 个 Skill")).toBeInTheDocument();

    const requiredCheckbox = screen.getByRole("checkbox", { name: "实现" });
    expect(requiredCheckbox).toHaveAttribute("aria-disabled", "true");
    expect(requiredCheckbox).toBeChecked();
    expect(requiredCheckbox.closest(".flex-wrap")).not.toHaveClass(
      "opacity-60",
    );
    await user.click(requiredCheckbox);
    expect(onToggleOptionalNode).not.toHaveBeenCalled();

    const trimmedCheckbox = screen.getByRole("checkbox", { name: "需求" });
    expect(trimmedCheckbox).not.toHaveAttribute("aria-disabled", "true");
    expect(trimmedCheckbox).not.toBeChecked();
    expect(trimmedCheckbox.closest(".flex-wrap")).toHaveClass("opacity-60");
    await user.click(trimmedCheckbox);
    expect(onToggleOptionalNode).toHaveBeenCalledWith("n1", true);

    const optionalEnabled = screen.getByRole("checkbox", { name: "屏障" });
    expect(optionalEnabled).toBeChecked();
    await user.click(optionalEnabled);
    expect(onToggleOptionalNode).toHaveBeenCalledWith("n3", false);

    expect(screen.getAllByText(/↺/)).toHaveLength(2);
    expect(
      screen.getAllByText("↺ 上游打回目标已裁剪，失败将挂起"),
    ).toHaveLength(2);
  });

  it("显示直指打回目标与上游裁剪后的改道提示", () => {
    const workflow = makeWorkflow({
      nodes: [
        makeNode({ id: "plan", name: "规划" }),
        makeNode({
          id: "review",
          name: "评审",
          optional: true,
          rejectToNodeId: "plan",
        }),
        makeNode({
          id: "verify",
          name: "验证",
          nodeType: "script",
          rejectToNodeId: "review",
          recommendedAgentType: null,
        }),
        makeNode({
          id: "fix",
          name: "修复",
          rejectToNodeId: "plan",
        }),
      ],
    });

    renderZh(
      <WorkflowWizardStepTemplate
        suites={[makeSuite({ workflows: [workflow] })]}
        selectedSuiteKey="matt"
        selectedWorkflowTypeKey="standard"
        activeSuite={makeSuite({ workflows: [workflow] })}
        activeWorkflow={workflow}
        enabledNodeIds={{ review: false }}
        enabledNodes={[workflow.nodes[0], workflow.nodes[2], workflow.nodes[3]]}
        templates={[]}
        teams={[]}
        genericTemplateKey=""
        genericWorkflowName=""
        genericTeamId={null}
        genericError={null}
        isSubmittingGeneric={false}
        onSelectSuite={vi.fn()}
        onSelectWorkflowType={vi.fn()}
        onToggleOptionalNode={vi.fn()}
        onSelectGenericTemplate={vi.fn()}
        onChangeGenericWorkflowName={vi.fn()}
        onChangeGenericTeamId={vi.fn()}
      />,
    );

    const rerouted = screen.getByText("↺ 上游已裁剪，改打回至：规划");
    const direct = screen.getByText("↺ 打回至：规划");
    expect(screen.getAllByText(/↺/)).toHaveLength(2);
    expect(rerouted).toHaveClass("text-[var(--color-warning)]");
    expect(direct).not.toHaveClass("text-[var(--color-warning)]");
  });

  it("activeSuite/activeWorkflow 为空时不渲染工作流和节点区，打回目标缺名回退 ID", () => {
    const { rerender } = renderZh(
      <WorkflowWizardStepTemplate
        suites={[]}
        selectedSuiteKey="matt"
        selectedWorkflowTypeKey="standard"
        activeSuite={null}
        activeWorkflow={null}
        enabledNodeIds={{}}
        enabledNodes={[]}
        templates={[]}
        teams={[]}
        genericTemplateKey=""
        genericWorkflowName=""
        genericTeamId={null}
        genericError={null}
        isSubmittingGeneric={false}
        onSelectSuite={vi.fn()}
        onSelectWorkflowType={vi.fn()}
        onToggleOptionalNode={vi.fn()}
        onSelectGenericTemplate={vi.fn()}
        onChangeGenericWorkflowName={vi.fn()}
        onChangeGenericTeamId={vi.fn()}
      />,
    );

    expect(screen.queryByText("工作流类型")).not.toBeInTheDocument();
    expect(screen.queryByText("节点预览与裁剪")).not.toBeInTheDocument();

    const workflow = makeWorkflow({
      nodes: [
        makeNode({
          id: "fix",
          name: "修复",
          rejectToNodeId: "ghost",
        }),
      ],
    });
    const ghostNode = makeNode({ id: "ghost", name: "幽灵节点" });
    rerender(
      <I18nProvider fixedLocale="zh">
        <WorkflowWizardStepTemplate
          suites={[]}
          selectedSuiteKey="matt"
          selectedWorkflowTypeKey="standard"
          activeSuite={makeSuite({ workflows: [workflow] })}
          activeWorkflow={workflow}
          enabledNodeIds={{}}
          enabledNodes={[ghostNode, workflow.nodes[0]]}
          templates={[]}
          teams={[]}
          genericTemplateKey=""
          genericWorkflowName=""
          genericTeamId={null}
          genericError={null}
          isSubmittingGeneric={false}
          onSelectSuite={vi.fn()}
          onSelectWorkflowType={vi.fn()}
          onToggleOptionalNode={vi.fn()}
          onSelectGenericTemplate={vi.fn()}
          onChangeGenericWorkflowName={vi.fn()}
          onChangeGenericTeamId={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("↺ 打回至：ghost")).toBeInTheDocument();
  });

  it("通用套件无后端模板时回退内置 4 模板，并处理空小队提示与错误告警", async () => {
    const user = userEvent.setup();
    const onSelectGenericTemplate = vi.fn();
    const onChangeGenericWorkflowName = vi.fn();

    renderZh(
      <WorkflowWizardStepTemplate
        suites={[]}
        selectedSuiteKey="generic"
        selectedWorkflowTypeKey=""
        activeSuite={null}
        activeWorkflow={null}
        enabledNodeIds={{}}
        enabledNodes={[]}
        templates={[]}
        teams={[]}
        genericTemplateKey="fullstack"
        genericWorkflowName=""
        genericTeamId={null}
        genericError="创建失败：小队不存在"
        isSubmittingGeneric={false}
        onSelectSuite={vi.fn()}
        onSelectWorkflowType={vi.fn()}
        onToggleOptionalNode={vi.fn()}
        onSelectGenericTemplate={onSelectGenericTemplate}
        onChangeGenericWorkflowName={onChangeGenericWorkflowName}
        onChangeGenericTeamId={vi.fn()}
      />,
    );

    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(4);
    const fullstackRadio = screen.getByRole("radio", { name: /标准研发交付/ });
    const blankRadio = screen.getByRole("radio", { name: /空白流水线/ });
    expect(fullstackRadio).toHaveAttribute("aria-checked", "true");
    expect(fullstackRadio).toHaveClass("studio-wf-tpl-card--selected");
    expect(blankRadio).not.toHaveClass("studio-wf-tpl-card--selected");
    expect(
      screen.getByRole("radio", { name: /Bug 快速修复/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /单步直出/ })).toBeInTheDocument();
    expect(
      screen.getByRole("radio", { name: /空白流水线/ }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: /空白流水线/ }));
    expect(onSelectGenericTemplate).toHaveBeenCalledWith("blank");

    await user.type(screen.getByLabelText("工作流名称"), "A");
    expect(onChangeGenericWorkflowName).toHaveBeenCalledWith("A");

    expect(screen.getByRole("combobox", { name: "默认小队" })).toBeDisabled();
    expect(
      screen.getByText("当前暂无可用小队，请先创建小队后再使用通用模板。"),
    ).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("创建失败：小队不存在");
  });

  it("通用套件使用后端模板并支持选择小队与提交中禁用", async () => {
    const user = userEvent.setup();
    const templates: WorkflowTemplateDescriptor[] = [
      {
        key: "custom-a",
        name: "自定义模板 A",
        description: "自定义描述",
        nodes: [],
      },
    ];
    const teams = [
      makeTeam({ id: 1, name: "甲队" }),
      makeTeam({ id: 2, name: "乙队" }),
    ];
    const onChangeGenericTeamId = vi.fn();

    const { rerender } = renderZh(
      <WorkflowWizardStepTemplate
        suites={[]}
        selectedSuiteKey="generic"
        selectedWorkflowTypeKey=""
        activeSuite={null}
        activeWorkflow={null}
        enabledNodeIds={{}}
        enabledNodes={[]}
        templates={templates}
        teams={teams}
        genericTemplateKey="custom-a"
        genericWorkflowName="我的流程"
        genericTeamId={1}
        genericError={null}
        isSubmittingGeneric={false}
        onSelectSuite={vi.fn()}
        onSelectWorkflowType={vi.fn()}
        onToggleOptionalNode={vi.fn()}
        onSelectGenericTemplate={vi.fn()}
        onChangeGenericWorkflowName={vi.fn()}
        onChangeGenericTeamId={onChangeGenericTeamId}
      />,
    );

    expect(
      screen.getByRole("radio", { name: /自定义模板 A/ }),
    ).toBeInTheDocument();
    await selectShadcnOption(user, screen, "默认小队", "乙队");
    expect(onChangeGenericTeamId).toHaveBeenCalledWith(2);

    rerender(
      <I18nProvider fixedLocale="zh">
        <WorkflowWizardStepTemplate
          suites={[]}
          selectedSuiteKey="generic"
          selectedWorkflowTypeKey=""
          activeSuite={null}
          activeWorkflow={null}
          enabledNodeIds={{}}
          enabledNodes={[]}
          templates={templates}
          teams={teams}
          genericTemplateKey="custom-a"
          genericWorkflowName="我的流程"
          genericTeamId={1}
          genericError={null}
          isSubmittingGeneric={true}
          onSelectSuite={vi.fn()}
          onSelectWorkflowType={vi.fn()}
          onToggleOptionalNode={vi.fn()}
          onSelectGenericTemplate={vi.fn()}
          onChangeGenericWorkflowName={vi.fn()}
          onChangeGenericTeamId={onChangeGenericTeamId}
        />
      </I18nProvider>,
    );

    expect(screen.getByRole("radio", { name: /自定义模板 A/ })).toBeDisabled();
    expect(screen.getByLabelText("工作流名称")).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "默认小队" })).toBeDisabled();
  });
});
