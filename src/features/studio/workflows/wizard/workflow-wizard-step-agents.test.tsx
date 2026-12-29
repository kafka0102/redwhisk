import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { AgentProfileRecord } from "../../../../shared/commands/agent-profile-commands";
import type {
  AgentProfileProbeStatus,
  DiscoveredLocalAgentCli,
} from "../../../../shared/commands/studio-agent-commands";
import type { WorkflowTemplateSuiteNode } from "../../../../shared/commands/workflow-commands";
import { I18nProvider } from "../../../../shared/i18n/i18n";
import {
  openShadcnSelect,
  selectShadcnOption,
} from "../../../../test/select-helpers";
import { WorkflowWizardStepAgents } from "./workflow-wizard-step-agents";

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

function makeProfile(
  overrides: Partial<AgentProfileRecord> = {},
): AgentProfileRecord {
  return {
    id: 1,
    name: "Codex 主力",
    agentType: "codex",
    command: "codex",
    scope: "global",
    projectId: null,
    mode: "full-access",
    dangerous: true,
    defaultSkill: "",
    promptTemplate: "",
    del: 0,
    displayMode: "json",
    enabled: true,
    displayOrder: 0,
    ...overrides,
  };
}

function renderZh(ui: React.ReactElement) {
  return render(<I18nProvider fixedLocale="zh">{ui}</I18nProvider>);
}

describe("WorkflowWizardStepAgents (Step 2)", () => {
  it("无可用 Agent 时自动展开发现 CLI 与手动表单，支持一键添加、测试与提交", async () => {
    const user = userEvent.setup();
    const discovered: DiscoveredLocalAgentCli[] = [
      {
        agentType: "claude",
        displayName: "Claude Code",
        command: "claude",
        version: "2.1.0",
      },
      {
        agentType: "grok",
        displayName: "Grok CLI",
        command: "grok",
        version: null,
      },
    ];
    const onAddDiscoveredCli = vi.fn().mockResolvedValue(null);
    const onTestManualAgentCommand = vi.fn().mockResolvedValue(null);
    const onCreateManualAgent = vi
      .fn()
      .mockResolvedValue(makeProfile({ id: 9 }));

    renderZh(
      <WorkflowWizardStepAgents
        profiles={[]}
        probeByProfileId={new Map()}
        unconfiguredClis={discovered}
        isRecheckingClis={false}
        enabledNodes={[makeNode({ id: "plan", name: "规划" })]}
        assignments={{}}
        hasAnyProfile={false}
        manualTestResult={{ command: "claude", versionOutput: "claude 2.1" }}
        manualTestError={null}
        manualAgentError="保存失败：名称重复"
        onRecheckLocalClis={vi.fn().mockResolvedValue(undefined)}
        onAddDiscoveredCli={onAddDiscoveredCli}
        onTestManualAgentCommand={onTestManualAgentCommand}
        onCreateManualAgent={onCreateManualAgent}
        onAssignNodeAgent={vi.fn()}
        onApplyAgentToAllNodes={vi.fn()}
        onRestoreRecommendedAgents={vi.fn()}
      />,
    );

    expect(
      screen.getByText("暂未配置任何 Agent，请添加本机 CLI 或手动创建。"),
    ).toBeInTheDocument();
    expect(screen.getByText("发现本机未配置 CLI")).toBeInTheDocument();
    expect(screen.getByText("2.1.0")).toBeInTheDocument();

    const addButtons = screen.getAllByRole("button", { name: "添加" });
    await user.click(addButtons[0]);
    expect(onAddDiscoveredCli).toHaveBeenCalledWith(discovered[0]);

    expect(screen.getByText("命令检测通过：claude 2.1")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("保存失败：名称重复");

    await openShadcnSelect(user, screen, "Agent 类型");
    expect(
      await screen.findByRole("option", { name: "Codex" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: "DeepSeek" }),
    ).not.toBeInTheDocument();
    for (const visibleLabel of ["Claude", "OpenCode", "Grok", "Antigravity"]) {
      expect(
        screen.getByRole("option", { name: visibleLabel }),
      ).toBeInTheDocument();
    }
    await user.click(screen.getByRole("option", { name: "Claude" }));
    expect(screen.getByRole("combobox", { name: "展示形式" })).toBeEnabled();

    await user.type(screen.getByLabelText("名称"), "Claude 主力");
    await user.type(screen.getByLabelText("启动命令"), "claude");
    await user.click(screen.getByRole("button", { name: "测试命令" }));
    expect(onTestManualAgentCommand).toHaveBeenCalledWith({
      agentType: "claude",
      command: "claude",
    });

    await user.click(screen.getByRole("button", { name: "添加 Agent" }));
    expect(onCreateManualAgent).toHaveBeenCalledWith({
      agentType: "claude",
      name: "Claude 主力",
      command: "claude",
      displayMode: "json",
    });
    expect(screen.getByLabelText("名称")).toHaveValue("");
    expect(screen.getByLabelText("启动命令")).toHaveValue("");
  });

  it("手动创建返回 null 时不清空表单，且显示测试错误与无发现项提示", async () => {
    const user = userEvent.setup();
    const onCreateManualAgent = vi.fn().mockResolvedValue(null);

    renderZh(
      <WorkflowWizardStepAgents
        profiles={[]}
        probeByProfileId={new Map()}
        unconfiguredClis={[]}
        isRecheckingClis={false}
        enabledNodes={[]}
        assignments={{}}
        hasAnyProfile={false}
        manualTestResult={null}
        manualTestError="命令不存在"
        manualAgentError={null}
        onRecheckLocalClis={vi.fn().mockResolvedValue(undefined)}
        onAddDiscoveredCli={vi.fn().mockResolvedValue(null)}
        onTestManualAgentCommand={vi.fn().mockResolvedValue(null)}
        onCreateManualAgent={onCreateManualAgent}
        onAssignNodeAgent={vi.fn()}
        onApplyAgentToAllNodes={vi.fn()}
        onRestoreRecommendedAgents={vi.fn()}
      />,
    );

    expect(screen.getByText("未发现新的未配置本机 CLI。")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("命令不存在");
    expect(
      screen.getByText("当前保留节点中没有需要分配 Agent 的 AI 节点。"),
    ).toBeInTheDocument();

    await selectShadcnOption(user, screen, "展示形式", "终端 (TUI)");
    await user.type(screen.getByLabelText("名称"), "Codex TUI");
    await user.type(screen.getByLabelText("启动命令"), "codex");
    await user.click(screen.getByRole("button", { name: "添加 Agent" }));
    expect(onCreateManualAgent).toHaveBeenCalledWith({
      agentType: "codex",
      name: "Codex TUI",
      command: "codex",
      displayMode: "tui",
    });
    expect(screen.getByLabelText("名称")).toHaveValue("Codex TUI");
  });

  it("手动表单空名称或空命令禁提交且阻断回车提交，并展示测试中与保存中禁用态", async () => {
    const user = userEvent.setup();
    let resolveTest: ((value: null) => void) | undefined;
    let resolveCreate: ((value: null) => void) | undefined;
    const onTestManualAgentCommand = vi.fn(
      () =>
        new Promise<null>((resolve) => {
          resolveTest = resolve;
        }),
    );
    const onCreateManualAgent = vi.fn(
      () =>
        new Promise<null>((resolve) => {
          resolveCreate = resolve;
        }),
    );

    renderZh(
      <WorkflowWizardStepAgents
        profiles={[]}
        probeByProfileId={new Map()}
        unconfiguredClis={[]}
        isRecheckingClis={false}
        enabledNodes={[]}
        assignments={{}}
        hasAnyProfile={false}
        manualTestResult={null}
        manualTestError={null}
        manualAgentError={null}
        onRecheckLocalClis={vi.fn().mockResolvedValue(undefined)}
        onAddDiscoveredCli={vi.fn().mockResolvedValue(null)}
        onTestManualAgentCommand={onTestManualAgentCommand}
        onCreateManualAgent={onCreateManualAgent}
        onAssignNodeAgent={vi.fn()}
        onApplyAgentToAllNodes={vi.fn()}
        onRestoreRecommendedAgents={vi.fn()}
      />,
    );

    const submitBtn = screen.getByRole("button", { name: "添加 Agent" });
    const testBtn = screen.getByRole("button", { name: "测试命令" });
    const nameInput = screen.getByLabelText("名称");
    const commandInput = screen.getByLabelText("启动命令");
    const form = submitBtn.closest("form");
    expect(form).not.toBeNull();

    await user.type(nameInput, "只有名称");
    expect(submitBtn).toBeDisabled();
    expect(testBtn).toBeDisabled();
    if (form) fireEvent.submit(form);
    expect(onCreateManualAgent).not.toHaveBeenCalled();

    await user.clear(nameInput);
    await user.type(commandInput, "codex");
    expect(submitBtn).toBeDisabled();
    expect(testBtn).toBeEnabled();
    if (form) fireEvent.submit(form);
    expect(onCreateManualAgent).not.toHaveBeenCalled();

    await user.click(testBtn);
    expect(screen.getByRole("button", { name: "测试中..." })).toBeDisabled();
    resolveTest?.(null);
    expect(
      await screen.findByRole("button", { name: "测试命令" }),
    ).toBeEnabled();

    await user.type(nameInput, "完整名称");
    expect(submitBtn).toBeEnabled();
    await user.click(submitBtn);
    expect(submitBtn).toBeDisabled();
    resolveCreate?.(null);
    expect(
      await screen.findByRole("button", { name: "添加 Agent" }),
    ).toBeEnabled();
  });

  it("有可用 Agent 时展示三态探针、样式类、重新检测、展开添加面板、节点分配与批量应用", async () => {
    const user = userEvent.setup();
    const codex = makeProfile({
      id: 1,
      name: "Codex 主力",
      agentType: "codex",
    });
    const claude = makeProfile({
      id: 2,
      name: "Claude 评审",
      agentType: "claude",
      command: "claude",
    });
    const disabled = makeProfile({
      id: 3,
      name: "停用节点",
      agentType: "grok",
      enabled: false,
    });
    const probes = new Map<number, AgentProfileProbeStatus>([
      [
        1,
        { profileId: 1, available: true, version: "0.99", errorMessage: null },
      ],
      [
        2,
        {
          profileId: 2,
          available: false,
          version: null,
          errorMessage: "未找到可执行文件",
        },
      ],
    ]);
    const onRecheckLocalClis = vi.fn().mockResolvedValue(undefined);
    const onAssignNodeAgent = vi.fn();
    const onApplyAgentToAllNodes = vi.fn();
    const onRestoreRecommendedAgents = vi.fn();

    renderZh(
      <WorkflowWizardStepAgents
        profiles={[codex, claude, disabled]}
        probeByProfileId={probes}
        unconfiguredClis={[]}
        isRecheckingClis={false}
        enabledNodes={[
          makeNode({
            id: "plan",
            name: "规划",
            requiredSkillName: "spec",
            recommendedAgentType: "codex",
          }),
          makeNode({
            id: "impl",
            name: "实现",
            requiredSkillName: null,
            recommendedAgentType: null,
          }),
          makeNode({ id: "test", name: "脚本", nodeType: "script" }),
        ]}
        assignments={{ plan: 1 }}
        hasAnyProfile={true}
        manualTestResult={{ command: "codex" }}
        manualTestError={null}
        manualAgentError={null}
        onRecheckLocalClis={onRecheckLocalClis}
        onAddDiscoveredCli={vi.fn().mockResolvedValue(null)}
        onTestManualAgentCommand={vi.fn().mockResolvedValue(null)}
        onCreateManualAgent={vi.fn().mockResolvedValue(null)}
        onAssignNodeAgent={onAssignNodeAgent}
        onApplyAgentToAllNodes={onApplyAgentToAllNodes}
        onRestoreRecommendedAgents={onRestoreRecommendedAgents}
      />,
    );

    const availableLabel = screen.getByText("CLI 可用");
    const unavailableLabel = screen.getByText("CLI 异常");
    const disabledLabel = screen.getByText("已停用");
    expect(availableLabel).not.toHaveClass("text-[var(--color-danger)]");
    expect(unavailableLabel).toHaveClass("text-[var(--color-danger)]");
    expect(screen.getByText("0.99")).toBeInTheDocument();
    expect(screen.getByText("未找到可执行文件")).toBeInTheDocument();
    expect(disabledLabel.closest(".grid")).toHaveClass("opacity-65");
    expect(availableLabel.closest(".grid")).not.toHaveClass("opacity-65");
    expect(screen.queryByText("脚本")).not.toBeInTheDocument();
    expect(screen.queryByText("手动新建 Agent")).not.toBeInTheDocument();

    const recheckBtn = screen.getByRole("button", { name: "重新检测 CLI" });
    expect(recheckBtn.querySelector("svg")).not.toHaveClass("animate-spin");
    await user.click(recheckBtn);
    expect(onRecheckLocalClis).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "发现 / 添加 Agent" }));
    expect(screen.getByText("手动新建 Agent")).toBeInTheDocument();
    expect(screen.getByText("命令检测通过：codex")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "恢复模板推荐" }));
    expect(onRestoreRecommendedAgents).toHaveBeenCalledTimes(1);

    await selectShadcnOption(user, screen, "一键统一应用", "Claude 评审");
    expect(onApplyAgentToAllNodes).toHaveBeenCalledWith(2);

    await selectShadcnOption(user, screen, "规划", "Claude 评审");
    expect(onAssignNodeAgent).toHaveBeenCalledWith("plan", 2);
  });

  it("检测中禁用重新检测按钮并旋转图标", () => {
    renderZh(
      <WorkflowWizardStepAgents
        profiles={[makeProfile()]}
        probeByProfileId={new Map()}
        unconfiguredClis={[]}
        isRecheckingClis={true}
        enabledNodes={[]}
        assignments={{}}
        hasAnyProfile={true}
        manualTestResult={null}
        manualTestError={null}
        manualAgentError={null}
        onRecheckLocalClis={vi.fn().mockResolvedValue(undefined)}
        onAddDiscoveredCli={vi.fn().mockResolvedValue(null)}
        onTestManualAgentCommand={vi.fn().mockResolvedValue(null)}
        onCreateManualAgent={vi.fn().mockResolvedValue(null)}
        onAssignNodeAgent={vi.fn()}
        onApplyAgentToAllNodes={vi.fn()}
        onRestoreRecommendedAgents={vi.fn()}
      />,
    );

    const recheckingBtn = screen.getByRole("button", { name: "检测中..." });
    expect(recheckingBtn).toBeDisabled();
    expect(recheckingBtn.querySelector("svg")).toHaveClass("animate-spin");
    expect(screen.getByText("CLI 可用")).toBeInTheDocument();
  });

  it("已停用节点即使探针 unavailable 仍显示已停用，异常无 errorMessage 时不显示空错误", () => {
    const probes = new Map<number, AgentProfileProbeStatus>([
      [
        1,
        {
          profileId: 1,
          available: false,
          version: null,
          errorMessage: "应被停用态覆盖",
        },
      ],
      [
        2,
        {
          profileId: 2,
          available: false,
          version: null,
          errorMessage: null,
        },
      ],
    ]);

    renderZh(
      <WorkflowWizardStepAgents
        profiles={[
          makeProfile({ id: 1, name: "停用但异常", enabled: false }),
          makeProfile({ id: 2, name: "启用但异常无详", enabled: true }),
        ]}
        probeByProfileId={probes}
        unconfiguredClis={[]}
        isRecheckingClis={false}
        enabledNodes={[]}
        assignments={{}}
        hasAnyProfile={true}
        manualTestResult={null}
        manualTestError={null}
        manualAgentError={null}
        onRecheckLocalClis={vi.fn().mockResolvedValue(undefined)}
        onAddDiscoveredCli={vi.fn().mockResolvedValue(null)}
        onTestManualAgentCommand={vi.fn().mockResolvedValue(null)}
        onCreateManualAgent={vi.fn().mockResolvedValue(null)}
        onAssignNodeAgent={vi.fn()}
        onApplyAgentToAllNodes={vi.fn()}
        onRestoreRecommendedAgents={vi.fn()}
      />,
    );

    expect(screen.getByText("已停用")).toBeInTheDocument();
    expect(screen.queryByText("应被停用态覆盖")).not.toBeInTheDocument();
    const unavailableCard = screen.getByText("CLI 异常").closest(".grid");
    expect(unavailableCard?.querySelector("p")).toBeNull();
  });
});
