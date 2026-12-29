import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { AgentProfileRecord } from "../../../../shared/commands/agent-profile-commands";
import { I18nProvider } from "../../../../shared/i18n/i18n";
import { selectShadcnOption } from "../../../../test/select-helpers";
import { WorkflowWizardStepSkills } from "./workflow-wizard-step-skills";
import type {
  WizardLocalCandidate,
  WizardSkillEvaluation,
  WizardSkillRequirementItem,
} from "./workflow-wizard-utils";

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

function makeSkillItem(
  overrides: Partial<WizardSkillRequirementItem> = {},
): WizardSkillRequirementItem {
  return {
    skillName: "tdd",
    summary: "测试驱动开发",
    gitUrl: "https://example.com/tdd.git",
    status: "ready",
    savedSkill: {
      id: 10,
      name: "tdd",
      scope: "global",
      projectId: null,
      skillPaths: [],
      sourceKind: "managed",
      sourceOrigin: "git",
      sourceUrl: "https://example.com/tdd.git",
      managedPath: "/managed/tdd",
      contentSha256: "abc",
      summary: "测试驱动开发",
    },
    sourceKind: "managed",
    affectedNodes: [
      {
        nodeId: "dev",
        nodeName: "开发",
        optional: false,
        agentType: "codex",
      },
    ],
    missingAgentTypes: [],
    ...overrides,
  };
}

function makeEvaluation(
  items: WizardSkillRequirementItem[],
): WizardSkillEvaluation {
  const readyCount = items.filter((item) => item.status === "ready").length;
  const missingCount = items.filter((item) => item.status === "missing").length;
  const incompatibleCount = items.filter(
    (item) => item.status === "incompatible",
  ).length;
  return {
    items,
    readyCount,
    missingCount,
    incompatibleCount,
    allReady: missingCount === 0 && incompatibleCount === 0,
  };
}

function renderZh(ui: React.ReactElement) {
  return render(<I18nProvider fixedLocale="zh">{ui}</I18nProvider>);
}

describe("WorkflowWizardStepSkills (Step 3)", () => {
  it("无所需 Skill 时展示放行提示且不显示阻断告警", () => {
    renderZh(
      <WorkflowWizardStepSkills
        evaluation={makeEvaluation([])}
        profiles={[makeProfile()]}
        assignments={{}}
        skillErrors={{}}
        busySkillKeys={{}}
        isBatchImportingSkills={false}
        onImportSkillFromGit={vi.fn().mockResolvedValue(true)}
        onImportAllUnreadySkillsFromGit={vi.fn().mockResolvedValue(true)}
        onImportSkillFromZip={vi.fn().mockResolvedValue(true)}
        onScanLocalSkillsForPrompt={vi.fn().mockResolvedValue(null)}
        onImportLocalSkillRef={vi.fn().mockResolvedValue(true)}
        onAssignNodeAgent={vi.fn()}
        onTrimNodeAndJumpToStep1={vi.fn()}
      />,
    );

    expect(
      screen.getByText("当前保留节点无需额外 Skill，可直接进入下一步。"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("全部就绪时显示托管与本机来源徽章及放行提示", () => {
    const items = [
      makeSkillItem({ skillName: "tdd", sourceKind: "managed" }),
      makeSkillItem({
        skillName: "spec",
        sourceKind: "local",
        savedSkill: {
          id: 11,
          name: "spec",
          scope: "global",
          projectId: null,
          skillPaths: [{ agentType: "codex", path: "/skills/spec" }],
          sourceKind: "local",
          sourceOrigin: "local",
          sourceUrl: null,
          managedPath: null,
          contentSha256: null,
          summary: "",
        },
        summary: "",
      }),
    ];

    renderZh(
      <WorkflowWizardStepSkills
        evaluation={makeEvaluation(items)}
        profiles={[makeProfile()]}
        assignments={{ dev: 1 }}
        skillErrors={{}}
        busySkillKeys={{}}
        isBatchImportingSkills={false}
        onImportSkillFromGit={vi.fn().mockResolvedValue(true)}
        onImportAllUnreadySkillsFromGit={vi.fn().mockResolvedValue(true)}
        onImportSkillFromZip={vi.fn().mockResolvedValue(true)}
        onScanLocalSkillsForPrompt={vi.fn().mockResolvedValue(null)}
        onImportLocalSkillRef={vi.fn().mockResolvedValue(true)}
        onAssignNodeAgent={vi.fn()}
        onTrimNodeAndJumpToStep1={vi.fn()}
      />,
    );

    expect(
      screen.getByText("全部所需 Skill 已就绪，可进入下一步预览。"),
    ).toBeInTheDocument();
    expect(screen.getByText("已就绪 2")).toBeInTheDocument();
    expect(screen.getByText("官方托管")).toBeInTheDocument();
    expect(screen.getByText("本机引用")).toBeInTheDocument();
    const readyBadge = screen.getAllByText("已就绪")[0];
    expect(readyBadge).toHaveClass(
      "border-[var(--color-success)]",
      "bg-[var(--color-success-muted)]",
      "text-[var(--color-success)]",
    );
    expect(readyBadge).not.toHaveClass("text-[var(--color-danger)]");
    expect(readyBadge).not.toHaveClass("text-[var(--color-warning)]");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText(/改选 .* 的 Agent/)).not.toBeInTheDocument();
  });

  it("缺失态支持批量/单个 Git 导入、ZIP 导入、本机扫描引用、裁剪可选节点与错误渲染", async () => {
    const user = userEvent.setup();
    const candidate: WizardLocalCandidate = {
      name: "tdd",
      paths: [{ agentType: "codex", path: "/home/u/.codex/skills/tdd" }],
      supportedAgents: ["codex"],
      preferredPaths: [
        { agentType: "codex", path: "/home/u/.codex/skills/tdd" },
      ],
    };
    const items = [
      makeSkillItem({
        skillName: "TDD",
        status: "missing",
        savedSkill: null,
        sourceKind: null,
        affectedNodes: [
          {
            nodeId: "dev",
            nodeName: "开发",
            optional: false,
            agentType: "codex",
          },
          {
            nodeId: "review",
            nodeName: "可选评审",
            optional: true,
            agentType: "claude",
          },
        ],
      }),
      makeSkillItem({
        skillName: "nogit",
        gitUrl: "",
        status: "missing",
        savedSkill: null,
        sourceKind: null,
      }),
    ];
    const onImportSkillFromGit = vi.fn().mockResolvedValue(true);
    const onImportAllUnreadySkillsFromGit = vi.fn().mockResolvedValue(true);
    const onImportSkillFromZip = vi.fn().mockResolvedValue(true);
    const onScanLocalSkillsForPrompt = vi
      .fn()
      .mockResolvedValueOnce(candidate)
      .mockResolvedValueOnce(null);
    const onImportLocalSkillRef = vi.fn().mockResolvedValue(true);
    const onTrimNodeAndJumpToStep1 = vi.fn();

    renderZh(
      <WorkflowWizardStepSkills
        evaluation={makeEvaluation(items)}
        profiles={[makeProfile()]}
        assignments={{}}
        skillErrors={{ tdd: "网络超时" }}
        busySkillKeys={{ nogit: true }}
        isBatchImportingSkills={false}
        onImportSkillFromGit={onImportSkillFromGit}
        onImportAllUnreadySkillsFromGit={onImportAllUnreadySkillsFromGit}
        onImportSkillFromZip={onImportSkillFromZip}
        onScanLocalSkillsForPrompt={onScanLocalSkillsForPrompt}
        onImportLocalSkillRef={onImportLocalSkillRef}
        onAssignNodeAgent={vi.fn()}
        onTrimNodeAndJumpToStep1={onTrimNodeAndJumpToStep1}
      />,
    );

    expect(screen.getByText("缺失 2")).toBeInTheDocument();
    expect(
      screen.getByText(
        "存在未就绪或未覆盖所选 Agent 的 Skill，完成修复或裁剪后方可继续。",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("网络超时")).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "一键托管导入全部未就绪项" }),
    );
    expect(onImportAllUnreadySkillsFromGit).toHaveBeenCalledTimes(1);

    const tddCard = screen.getByTestId("wizard-skill-card-tdd");
    expect(
      within(tddCard).getByText("引用节点：开发、可选评审"),
    ).toBeInTheDocument();
    const missingBadge = within(tddCard).getByText("缺失");
    expect(missingBadge).toHaveClass(
      "border-[var(--color-danger-border)]",
      "bg-[var(--color-danger-muted)]",
      "text-[var(--color-danger)]",
    );
    expect(missingBadge).not.toHaveClass("text-[var(--color-success)]");
    expect(missingBadge).not.toHaveClass("text-[var(--color-warning)]");
    expect(
      within(tddCard).queryByText(/改选 .* 的 Agent/),
    ).not.toBeInTheDocument();
    await user.click(
      within(tddCard).getByRole("button", { name: "官方 Git 导入" }),
    );
    expect(onImportSkillFromGit).toHaveBeenCalledWith(
      "TDD",
      "https://example.com/tdd.git",
    );

    await user.click(
      within(tddCard).getByRole("button", { name: "上传 .zip / .skill" }),
    );
    expect(onImportSkillFromZip).toHaveBeenCalledWith("TDD");

    await user.click(
      within(tddCard).getByRole("button", { name: "刷新本机扫描" }),
    );
    expect(
      await within(tddCard).findByText("/home/u/.codex/skills/tdd"),
    ).toBeInTheDocument();
    await user.click(
      within(tddCard).getByRole("button", { name: "添加为本机引用" }),
    );
    expect(onImportLocalSkillRef).toHaveBeenCalledWith("TDD", candidate.paths);

    await user.click(
      within(tddCard).getByRole("button", { name: "刷新本机扫描" }),
    );
    expect(
      await within(tddCard).findByText("本机未扫描到匹配目录。"),
    ).toBeInTheDocument();

    await user.click(
      within(tddCard).getByRole("button", { name: "裁剪可选节点：可选评审" }),
    );
    expect(onTrimNodeAndJumpToStep1).toHaveBeenCalledWith("review");
    expect(
      within(tddCard).queryByRole("button", { name: "裁剪可选节点：开发" }),
    ).not.toBeInTheDocument();

    const nogitCard = screen.getByTestId("wizard-skill-card-nogit");
    expect(
      within(nogitCard).queryByRole("button", { name: "官方 Git 导入" }),
    ).not.toBeInTheDocument();
    expect(
      within(nogitCard).getByRole("button", { name: "上传 .zip / .skill" }),
    ).toBeDisabled();
  });

  it("未覆盖态支持转官方托管、行内改选兼容 Agent、无兼容提示与无批量导入条件", async () => {
    const user = userEvent.setup();
    const codex = makeProfile({ id: 1, name: "Codex", agentType: "codex" });
    const claude = makeProfile({ id: 2, name: "Claude", agentType: "claude" });
    const disabledCodex = makeProfile({
      id: 3,
      name: "停用 Codex",
      agentType: "codex",
      enabled: false,
    });
    const onImportSkillFromGit = vi.fn().mockResolvedValue(true);
    const onAssignNodeAgent = vi.fn();
    const onTrimNodeAndJumpToStep1 = vi.fn();
    const items = [
      makeSkillItem({
        skillName: "review",
        status: "incompatible",
        sourceKind: "local",
        savedSkill: {
          id: 21,
          name: "review",
          scope: "global",
          projectId: null,
          skillPaths: [{ agentType: "codex", path: "/codex/review" }],
          sourceKind: "local",
          sourceOrigin: "local",
          sourceUrl: null,
          managedPath: null,
          contentSha256: null,
          summary: "评审",
        },
        affectedNodes: [
          {
            nodeId: "rev",
            nodeName: "评审",
            optional: true,
            agentType: "claude",
          },
          {
            nodeId: "dev",
            nodeName: "开发",
            optional: false,
            agentType: "codex",
          },
          {
            nodeId: "unassigned",
            nodeName: "未分配节点",
            optional: false,
            agentType: null,
          },
        ],
        missingAgentTypes: ["claude"],
      }),
      makeSkillItem({
        skillName: "nullsaved",
        gitUrl: "",
        status: "incompatible",
        sourceKind: "local",
        savedSkill: null,
        affectedNodes: [
          {
            nodeId: "ghost",
            nodeName: "幽灵",
            optional: false,
            agentType: "claude",
          },
        ],
        missingAgentTypes: ["claude"],
      }),
      makeSkillItem({
        skillName: "lonely",
        gitUrl: "",
        status: "incompatible",
        sourceKind: "local",
        savedSkill: {
          id: 22,
          name: "lonely",
          scope: "global",
          projectId: null,
          skillPaths: [{ agentType: "grok", path: "/grok/lonely" }],
          sourceKind: "local",
          sourceOrigin: "local",
          sourceUrl: null,
          managedPath: null,
          contentSha256: null,
          summary: "",
        },
        affectedNodes: [
          {
            nodeId: "qa",
            nodeName: "验收",
            optional: false,
            agentType: "claude",
          },
        ],
        missingAgentTypes: ["claude"],
      }),
    ];

    const { rerender } = renderZh(
      <WorkflowWizardStepSkills
        evaluation={makeEvaluation(items)}
        profiles={[codex, claude, disabledCodex]}
        assignments={{ rev: 2, dev: 1, qa: 2 }}
        skillErrors={{}}
        busySkillKeys={{}}
        isBatchImportingSkills={false}
        onImportSkillFromGit={onImportSkillFromGit}
        onImportAllUnreadySkillsFromGit={vi.fn().mockResolvedValue(true)}
        onImportSkillFromZip={vi.fn().mockResolvedValue(true)}
        onScanLocalSkillsForPrompt={vi.fn().mockResolvedValue(null)}
        onImportLocalSkillRef={vi.fn().mockResolvedValue(true)}
        onAssignNodeAgent={onAssignNodeAgent}
        onTrimNodeAndJumpToStep1={onTrimNodeAndJumpToStep1}
      />,
    );

    expect(screen.getByText("未覆盖 3")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "一键托管导入全部未就绪项" }),
    ).toBeEnabled();

    const reviewCard = screen.getByTestId("wizard-skill-card-review");
    const incompatibleBadge =
      within(reviewCard).getByText("本机未覆盖所选 Agent");
    expect(incompatibleBadge).toHaveClass(
      "border-[var(--color-warning)]",
      "bg-[var(--color-warning-muted)]",
      "text-[var(--color-warning)]",
    );
    expect(incompatibleBadge).not.toHaveClass("text-[var(--color-success)]");
    expect(incompatibleBadge).not.toHaveClass("text-[var(--color-danger)]");
    expect(
      within(reviewCard).queryByText("改选 开发 的 Agent"),
    ).not.toBeInTheDocument();
    expect(
      within(reviewCard).queryByText("改选 未分配节点 的 Agent"),
    ).not.toBeInTheDocument();
    expect(
      within(screen.getByTestId("wizard-skill-card-nullsaved")).queryByText(
        /改选 .* 的 Agent/,
      ),
    ).not.toBeInTheDocument();
    expect(
      within(reviewCard).getByText("缺少覆盖：Claude"),
    ).toBeInTheDocument();
    await user.click(
      within(reviewCard).getByRole("button", { name: "转为官方托管" }),
    );
    expect(onImportSkillFromGit).toHaveBeenCalledWith(
      "review",
      "https://example.com/tdd.git",
    );

    await user.click(
      within(reviewCard).getByRole("button", { name: "裁剪可选节点：评审" }),
    );
    expect(onTrimNodeAndJumpToStep1).toHaveBeenCalledWith("rev");

    await selectShadcnOption(
      user,
      within(reviewCard),
      "改选 评审 的 Agent",
      "Codex",
    );
    expect(onAssignNodeAgent).toHaveBeenCalledWith("rev", 1);

    const lonelyCard = screen.getByTestId("wizard-skill-card-lonely");
    expect(
      within(lonelyCard).queryByRole("button", { name: "转为官方托管" }),
    ).not.toBeInTheDocument();
    expect(
      within(lonelyCard).getByText("暂无覆盖此 Skill 的可用 Agent"),
    ).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <WorkflowWizardStepSkills
          evaluation={makeEvaluation(items)}
          profiles={[codex, claude, disabledCodex]}
          assignments={{ rev: 1, dev: 1, qa: 2 }}
          skillErrors={{}}
          busySkillKeys={{}}
          isBatchImportingSkills={true}
          onImportSkillFromGit={onImportSkillFromGit}
          onImportAllUnreadySkillsFromGit={vi.fn().mockResolvedValue(true)}
          onImportSkillFromZip={vi.fn().mockResolvedValue(true)}
          onScanLocalSkillsForPrompt={vi.fn().mockResolvedValue(null)}
          onImportLocalSkillRef={vi.fn().mockResolvedValue(true)}
          onAssignNodeAgent={onAssignNodeAgent}
          onTrimNodeAndJumpToStep1={onTrimNodeAndJumpToStep1}
        />
      </I18nProvider>,
    );

    expect(
      within(screen.getByTestId("wizard-skill-card-review")).getByRole(
        "combobox",
        { name: "改选 评审 的 Agent" },
      ),
    ).toHaveTextContent("Codex");

    expect(
      screen.getByRole("button", { name: "批量导入中..." }),
    ).toBeDisabled();
    expect(
      within(screen.getByTestId("wizard-skill-card-review")).getByRole(
        "button",
        { name: "转为官方托管" },
      ),
    ).toBeDisabled();
  });

  it("未就绪项均无 gitUrl（即使存在含 gitUrl 的 ready 项）时不显示一键批量导入按钮", () => {
    renderZh(
      <WorkflowWizardStepSkills
        evaluation={makeEvaluation([
          makeSkillItem({
            skillName: "ready-with-git",
            gitUrl: "https://example.com/ready.git",
            status: "ready",
          }),
          makeSkillItem({
            skillName: "manual-only",
            gitUrl: "",
            status: "missing",
            savedSkill: null,
            sourceKind: null,
          }),
        ])}
        profiles={[makeProfile()]}
        assignments={{}}
        skillErrors={{}}
        busySkillKeys={{}}
        isBatchImportingSkills={false}
        onImportSkillFromGit={vi.fn().mockResolvedValue(true)}
        onImportAllUnreadySkillsFromGit={vi.fn().mockResolvedValue(true)}
        onImportSkillFromZip={vi.fn().mockResolvedValue(true)}
        onScanLocalSkillsForPrompt={vi.fn().mockResolvedValue(null)}
        onImportLocalSkillRef={vi.fn().mockResolvedValue(true)}
        onAssignNodeAgent={vi.fn()}
        onTrimNodeAndJumpToStep1={vi.fn()}
      />,
    );

    expect(
      screen.queryByRole("button", {
        name: /一键托管导入全部未就绪项|批量导入中/,
      }),
    ).not.toBeInTheDocument();
  });

  it("英文环境下引用节点、缺失覆盖与本机候选 Agent 均以逗号分隔且不含顿号", async () => {
    const user = userEvent.setup();
    const candidate: WizardLocalCandidate = {
      name: "tdd",
      paths: [
        { agentType: "codex", path: "/home/u/.codex/skills/tdd" },
        { agentType: "claude", path: "/home/u/.claude/skills/tdd" },
      ],
      supportedAgents: ["codex", "claude"],
      preferredPaths: [
        { agentType: "codex", path: "/home/u/.codex/skills/tdd" },
      ],
    };
    const items = [
      makeSkillItem({
        skillName: "tdd",
        status: "missing",
        savedSkill: null,
        sourceKind: null,
        affectedNodes: [
          {
            nodeId: "plan",
            nodeName: "Plan",
            optional: false,
            agentType: "codex",
          },
          {
            nodeId: "dev",
            nodeName: "Develop",
            optional: false,
            agentType: "claude",
          },
        ],
      }),
      makeSkillItem({
        skillName: "review",
        status: "incompatible",
        sourceKind: "local",
        savedSkill: {
          id: 30,
          name: "review",
          scope: "global",
          projectId: null,
          skillPaths: [{ agentType: "codex", path: "/codex/review" }],
          sourceKind: "local",
          sourceOrigin: "local",
          sourceUrl: null,
          managedPath: null,
          contentSha256: null,
          summary: "Code review",
        },
        affectedNodes: [
          {
            nodeId: "review",
            nodeName: "Review",
            optional: false,
            agentType: "claude",
          },
          {
            nodeId: "verify",
            nodeName: "Verify",
            optional: false,
            agentType: "grok",
          },
        ],
        missingAgentTypes: ["claude", "grok"],
      }),
    ];

    render(
      <I18nProvider fixedLocale="en">
        <WorkflowWizardStepSkills
          evaluation={makeEvaluation(items)}
          profiles={[makeProfile()]}
          assignments={{}}
          skillErrors={{}}
          busySkillKeys={{}}
          isBatchImportingSkills={false}
          onImportSkillFromGit={vi.fn().mockResolvedValue(true)}
          onImportAllUnreadySkillsFromGit={vi.fn().mockResolvedValue(true)}
          onImportSkillFromZip={vi.fn().mockResolvedValue(true)}
          onScanLocalSkillsForPrompt={vi.fn().mockResolvedValue(candidate)}
          onImportLocalSkillRef={vi.fn().mockResolvedValue(true)}
          onAssignNodeAgent={vi.fn()}
          onTrimNodeAndJumpToStep1={vi.fn()}
        />
      </I18nProvider>,
    );

    const tddCard = screen.getByTestId("wizard-skill-card-tdd");
    expect(
      within(tddCard).getByText("Used by: Plan, Develop"),
    ).toBeInTheDocument();
    await user.click(
      within(tddCard).getByRole("button", { name: "Refresh Local Scan" }),
    );
    expect(
      await within(tddCard).findByText("Covers: Codex, Claude"),
    ).toBeInTheDocument();
    expect(tddCard.textContent).not.toContain("、");

    const reviewCard = screen.getByTestId("wizard-skill-card-review");
    expect(
      within(reviewCard).getByText("Used by: Review, Verify"),
    ).toBeInTheDocument();
    expect(
      within(reviewCard).getByText("Missing coverage: Claude, Grok"),
    ).toBeInTheDocument();
    expect(reviewCard.textContent).not.toContain("、");
  });
});
