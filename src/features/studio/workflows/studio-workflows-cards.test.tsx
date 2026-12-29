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
    name: "节点一",
    nodeType: "interactive",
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

function makeTeam(id: number, name: string): AgentTeamRecord {
  return {
    id,
    name,
    description: "",
    isDefault: id === 1,
    enableLeader: false,
    leaderMemberId: null,
    maxDispatchRounds: 6,
    members: [
      {
        id: 101,
        teamId: id,
        name: "成员甲",
        abbr: "甲",
        avatarColor: "#0f766e",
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
  };
}

function makeWorkflow(
  overrides: Partial<WorkflowDefinitionRecord> = {},
): WorkflowDefinitionRecord {
  return {
    id: 1,
    name: "标准研发交付",
    defaultTeamId: 1,
    templateKey: "fullstack",
    isDefault: false,
    nodes: [makeNode({ id: "n1", name: "需求澄清" })],
    boundProjectNames: [],
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function setupBackend(
  workflows: WorkflowDefinitionRecord[],
  teams: AgentTeamRecord[] = [makeTeam(1, "核心研发队")],
) {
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
        return { profiles: [] };
      case "list_agent_profile_models":
        return {
          models: [],
          isReadOnly: true,
          capabilities: {
            modelTypeLabel: "Model",
            canShowModel: true,
            supportsModelSwitching: false,
            supportsReasoningEffort: false,
            supportsModes: false,
            supportsTuiResume: false,
          },
        };
      case "get_workflow_delete_impact":
        return {
          workflowId: input.id as number,
          isLastWorkflow: workflows.length <= 1,
          isDefault: Boolean(
            workflows.find((w) => w.id === input.id)?.isDefault,
          ),
          boundProjectNames:
            workflows.find((w) => w.id === input.id)?.boundProjectNames ?? [],
          boundLabelNames: [],
        };
      default:
        return undefined;
    }
  });
}

function renderPanel() {
  return render(
    <I18nProvider fixedLocale="zh">
      <StudioWorkflowsPanel />
    </I18nProvider>,
  );
}

function getCard(name: string): HTMLElement {
  const trigger = screen.getByRole("button", { name: `查看工作流 ${name}` });
  const card = trigger.closest("article");
  expect(card).not.toBeNull();
  return card!;
}

describe("StudioWorkflowsPanel 卡片网格视图", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("空列表显示 emptyTitle 与总数 0，不显示筛选无匹配文案", async () => {
    setupBackend([]);
    const { container } = renderPanel();

    expect(await screen.findByText("暂无工作流")).toBeInTheDocument();
    expect(screen.queryByText("无匹配工作流")).toBeNull();
    const headerLeft = container.querySelector(".studio-section__header-left");
    expect(headerLeft).not.toBeNull();
    expect(
      within(headerLeft as HTMLElement).getByText("0"),
    ).toBeInTheDocument();
  });

  it("支持按工作流名、默认小队名、绑定项目名（含溢出项目）忽略大小写过滤，并保留全量总数徽标", async () => {
    const user = userEvent.setup();
    setupBackend(
      [
        makeWorkflow({
          id: 1,
          name: "Alpha Pipeline",
          defaultTeamId: 1,
          boundProjectNames: ["ProjOne", "ProjTwo", "HiddenGamma"],
        }),
        makeWorkflow({
          id: 2,
          name: "Beta Flow",
          defaultTeamId: 2,
          boundProjectNames: ["OmegaApp"],
        }),
        makeWorkflow({
          id: 3,
          name: "Orphan Flow",
          defaultTeamId: 999,
          boundProjectNames: [],
        }),
      ],
      [makeTeam(1, "CoreSquad"), makeTeam(2, "QaCrew")],
    );

    const { container } = renderPanel();
    await screen.findByRole("button", { name: "查看工作流 Alpha Pipeline" });
    const headerLeft = container.querySelector(
      ".studio-section__header-left",
    ) as HTMLElement;
    const searchInput = screen.getByRole("searchbox", {
      name: "搜索工作流、小队或项目…",
    });

    // 纯空白不过滤
    await user.type(searchInput, "   ");
    expect(container.querySelectorAll(".studio-entity-card")).toHaveLength(3);

    // 按工作流名忽略大小写
    await user.clear(searchInput);
    await user.type(searchInput, "alpha");
    expect(container.querySelectorAll(".studio-entity-card")).toHaveLength(1);
    expect(
      screen.getByRole("button", { name: "查看工作流 Alpha Pipeline" }),
    ).toBeInTheDocument();
    expect(within(headerLeft).getByText("3")).toBeInTheDocument();

    // 按默认小队名忽略大小写
    await user.clear(searchInput);
    await user.type(searchInput, "qacrew");
    expect(container.querySelectorAll(".studio-entity-card")).toHaveLength(1);
    expect(
      screen.getByRole("button", { name: "查看工作流 Beta Flow" }),
    ).toBeInTheDocument();

    // 按溢出绑定项目名忽略大小写
    await user.clear(searchInput);
    await user.type(searchInput, "hiddengamma");
    expect(container.querySelectorAll(".studio-entity-card")).toHaveLength(1);
    expect(
      screen.getByRole("button", { name: "查看工作流 Alpha Pipeline" }),
    ).toBeInTheDocument();

    // 回落文案“未关联小队”不参与默认小队名过滤，并显示无匹配空态
    await user.clear(searchInput);
    await user.type(searchInput, "未关联小队");
    expect(container.querySelectorAll(".studio-entity-card")).toHaveLength(0);
    expect(screen.getByText("无匹配工作流")).toBeInTheDocument();
    expect(screen.queryByText("暂无工作流")).toBeNull();
    expect(within(headerLeft).getByText("3")).toBeInTheDocument();
  });

  it("头部展示标题 title、默认徽标条件渲染以及默认小队名/未关联小队回落", async () => {
    setupBackend([
      makeWorkflow({
        id: 1,
        name: "默认流水线",
        defaultTeamId: 1,
        isDefault: true,
      }),
      makeWorkflow({
        id: 2,
        name: "孤立流水线",
        defaultTeamId: 999,
        isDefault: false,
      }),
    ]);

    renderPanel();
    await screen.findByRole("button", { name: "查看工作流 默认流水线" });

    const defaultCard = getCard("默认流水线");
    const defaultTitle = defaultCard.querySelector(
      ".studio-entity-card__title",
    ) as HTMLElement;
    expect(defaultTitle).toHaveAttribute("title", "默认流水线");
    expect(within(defaultCard).getByText("默认")).toBeInTheDocument();
    const teamBadge = within(defaultCard).getByText("核心研发队");
    expect(teamBadge).toHaveAttribute("title", "核心研发队");

    const orphanCard = getCard("孤立流水线");
    expect(within(orphanCard).queryByText("默认")).toBeNull();
    const unknownBadge = within(orphanCard).getByText("未关联小队");
    expect(unknownBadge).not.toHaveAttribute("title");
  });

  it("流水线胶囊轨覆盖 6 种节点短标、可选虚线与 ?、打回 ↺、禁用节点过滤与 4/5+ 溢出", async () => {
    setupBackend([
      makeWorkflow({
        id: 1,
        name: "六类型溢出流",
        nodes: [
          makeNode({ id: "n1", name: "澄清", nodeType: "interactive" }),
          makeNode({
            id: "n2",
            name: "实现",
            nodeType: "agent",
            optional: true,
            rejectToNodeId: "n1",
          }),
          makeNode({ id: "n3", name: "单测", nodeType: "script" }),
          makeNode({ id: "n4", name: "审批", nodeType: "approval" }),
          makeNode({
            id: "n-disabled",
            name: "已禁用",
            nodeType: "script",
            enabled: false,
          }),
          makeNode({ id: "n5", name: "子流程", nodeType: "sub_workflow" }),
          makeNode({ id: "n6", name: "汇总屏障", nodeType: "child_issues" }),
        ],
      }),
      makeWorkflow({
        id: 2,
        name: "四启用边界流",
        nodes: [
          makeNode({ id: "b1", name: "子流程", nodeType: "sub_workflow" }),
          makeNode({ id: "b2", name: "屏障", nodeType: "child_issues" }),
          makeNode({
            id: "b-off",
            name: "禁用项",
            nodeType: "agent",
            enabled: false,
          }),
          makeNode({ id: "b3", name: "检查", nodeType: "script" }),
          makeNode({ id: "b4", name: "关口", nodeType: "approval" }),
        ],
      }),
      makeWorkflow({
        id: 3,
        name: "全禁用流",
        nodes: [
          makeNode({
            id: "d1",
            name: "关掉",
            nodeType: "agent",
            enabled: false,
          }),
        ],
      }),
    ]);

    renderPanel();
    await screen.findByRole("button", { name: "查看工作流 六类型溢出流" });

    // 6 种启用节点中的前 4 个 + "+2" 溢出 + 悬停 title 全链汇总
    const overflowCard = getCard("六类型溢出流");
    const overflowRail = overflowCard.querySelector(
      ".studio-pipeline-preview",
    ) as HTMLElement;
    expect(overflowRail).toHaveAttribute(
      "title",
      "澄清 → 实现?↺ → 单测 → 审批 → 子流程 → 汇总屏障",
    );
    const overflowPills = overflowRail.querySelectorAll(".studio-node-pill");
    expect(overflowPills).toHaveLength(4);
    expect(overflowPills[0]).not.toHaveClass("studio-node-pill--opt");
    expect(overflowPills[0].textContent).toContain("交互");
    expect(overflowPills[0].textContent).toContain("澄清");
    expect(overflowPills[0].textContent).not.toContain("?");
    expect(overflowPills[0].textContent).not.toContain("↺");

    expect(overflowPills[1]).toHaveClass("studio-node-pill--opt");
    expect(overflowPills[1].textContent).toContain("AI");
    expect(overflowPills[1].textContent).toContain("实现?↺");

    expect(overflowPills[2].textContent).toContain("脚本");
    expect(overflowPills[3].textContent).toContain("关口");
    expect(overflowRail.querySelectorAll(".studio-node-arrow")).toHaveLength(4);
    expect(within(overflowRail).getByText("+2")).toBeInTheDocument();
    expect(within(overflowRail).queryByText(/已禁用/)).toBeNull();
    // 节点指标 = 6（不含禁用节点）
    const overflowStatCells =
      overflowCard.querySelectorAll(".studio-stat-cell");
    expect(overflowStatCells[0].textContent).toContain("6");

    // 4 个启用 + 1 个禁用：展示后两种类型短标（子流 / 屏障），无溢出徽标
    const boundaryCard = getCard("四启用边界流");
    const boundaryRail = boundaryCard.querySelector(
      ".studio-pipeline-preview",
    ) as HTMLElement;
    const boundaryPills = boundaryRail.querySelectorAll(".studio-node-pill");
    expect(boundaryPills).toHaveLength(4);
    expect(boundaryPills[0].textContent).toContain("子流");
    expect(boundaryPills[1].textContent).toContain("屏障");
    expect(boundaryRail.querySelectorAll(".studio-node-arrow")).toHaveLength(3);
    expect(within(boundaryRail).queryByText(/^\+/)).toBeNull();
    expect(
      boundaryCard.querySelectorAll(".studio-stat-cell")[0].textContent,
    ).toContain("4");

    // 0 启用节点：空提示且无 title
    const disabledCard = getCard("全禁用流");
    const disabledRail = disabledCard.querySelector(
      ".studio-pipeline-preview",
    ) as HTMLElement;
    expect(disabledRail).not.toHaveAttribute("title");
    expect(within(disabledRail).getByText("无启用节点")).toBeInTheDocument();
    expect(
      disabledCard.querySelectorAll(".studio-stat-cell")[0].textContent,
    ).toContain("0");
  });

  it("绑定项目行覆盖 0、2 与 3+ 截断 +N 三态", async () => {
    setupBackend([
      makeWorkflow({ id: 1, name: "零项目", boundProjectNames: [] }),
      makeWorkflow({
        id: 2,
        name: "两项目",
        boundProjectNames: ["Alpha", "Beta"],
      }),
      makeWorkflow({
        id: 3,
        name: "四项目",
        boundProjectNames: ["P1", "P2", "P3", "P4"],
      }),
    ]);

    renderPanel();
    await screen.findByRole("button", { name: "查看工作流 零项目" });

    const zeroRow = getCard("零项目").querySelector(
      ".studio-card-meta-row",
    ) as HTMLElement;
    expect(within(zeroRow).getByText("绑定项目")).toBeInTheDocument();
    expect(within(zeroRow).getByText("未绑定")).toBeInTheDocument();

    const twoRow = getCard("两项目").querySelector(
      ".studio-card-meta-row",
    ) as HTMLElement;
    expect(within(twoRow).getByText("Alpha")).toBeInTheDocument();
    expect(within(twoRow).getByText("Beta")).toBeInTheDocument();
    expect(within(twoRow).queryByText(/^\+/)).toBeNull();

    const fourRow = getCard("四项目").querySelector(
      ".studio-card-meta-row",
    ) as HTMLElement;
    expect(within(fourRow).getByText("P1")).toBeInTheDocument();
    expect(within(fourRow).getByText("P2")).toBeInTheDocument();
    expect(within(fourRow).queryByText("P3")).toBeNull();
    expect(within(fourRow).getByText("+2")).toBeInTheDocument();
  });

  it("4 格指标条与底栏三态覆盖 runStats 缺省、null、全零、0% 与 0 分边界、无在途、有在途", async () => {
    setupBackend([
      makeWorkflow({ id: 1, name: "缺省统计", runStats: undefined }),
      makeWorkflow({ id: 2, name: "空统计", runStats: null }),
      makeWorkflow({
        id: 3,
        name: "全零统计",
        runStats: {
          runTotal: 0,
          runActive: 0,
          successRate: null,
          avgScore: null,
        },
      }),
      makeWorkflow({
        id: 4,
        name: "零值评估",
        runStats: {
          runTotal: 3,
          runActive: 0,
          successRate: 0,
          avgScore: 0,
        },
      }),
      makeWorkflow({
        id: 5,
        name: "在途评估",
        runStats: {
          runTotal: 6,
          runActive: 2,
          successRate: 67,
          avgScore: 91,
        },
      }),
    ]);

    renderPanel();
    await screen.findByRole("button", { name: "查看工作流 缺省统计" });

    for (const name of ["缺省统计", "空统计", "全零统计"]) {
      const card = getCard(name);
      const cells = card.querySelectorAll(".studio-stat-cell");
      expect(
        cells[1].querySelector(".studio-stat-cell__val")?.textContent,
      ).toBe("0");
      expect(cells[1].querySelector(".studio-status-dot--running")).toBeNull();
      expect(
        cells[2].querySelector(".studio-stat-cell__val")?.textContent,
      ).toBe("—");
      expect(
        cells[3].querySelector(".studio-stat-cell__val")?.textContent,
      ).toBe("—");
      const foot = card.querySelector(".studio-card-foot-bar") as HTMLElement;
      expect(within(foot).getByText("尚未运行")).toBeInTheDocument();
      expect(foot.querySelector(".studio-status-dot--running")).toBeNull();
    }

    const zeroEvalCard = getCard("零值评估");
    const zeroCells = zeroEvalCard.querySelectorAll(".studio-stat-cell");
    expect(
      zeroCells[1].querySelector(".studio-stat-cell__val")?.textContent,
    ).toBe("3");
    expect(
      zeroCells[1].querySelector(".studio-status-dot--running"),
    ).toBeNull();
    expect(
      zeroCells[2].querySelector(".studio-stat-cell__val")?.textContent,
    ).toBe("0%");
    expect(
      zeroCells[3].querySelector(".studio-stat-cell__val")?.textContent,
    ).toBe("0");
    const zeroFoot = zeroEvalCard.querySelector(
      ".studio-card-foot-bar",
    ) as HTMLElement;
    expect(within(zeroFoot).getByText("无在途任务")).toBeInTheDocument();
    expect(zeroFoot.querySelector(".studio-status-dot--running")).toBeNull();

    const activeCard = getCard("在途评估");
    const activeCells = activeCard.querySelectorAll(".studio-stat-cell");
    expect(
      activeCells[1].querySelector(".studio-stat-cell__val")?.textContent,
    ).toContain("6");
    expect(
      activeCells[1].querySelector(".studio-status-dot--running"),
    ).not.toBeNull();
    expect(
      activeCells[1].querySelector(".studio-stat-cell__sub")?.textContent,
    ).toBe("2");
    expect(
      activeCells[2].querySelector(".studio-stat-cell__val")?.textContent,
    ).toBe("67%");
    expect(
      activeCells[3].querySelector(".studio-stat-cell__val")?.textContent,
    ).toBe("91");
    const activeFoot = activeCard.querySelector(
      ".studio-card-foot-bar",
    ) as HTMLElement;
    expect(within(activeFoot).getByText("2 个任务进行中")).toBeInTheDocument();
    expect(
      activeFoot.querySelector(".studio-status-dot--running"),
    ).not.toBeNull();
  });

  it("卡片底栏无编排与删除按钮、无嵌套 button，底栏状态文案位于可点击主体内且点击/Enter/Space 打开详情、其他键忽略", async () => {
    const user = userEvent.setup();
    setupBackend([makeWorkflow({ id: 1, name: "交互测试流" })]);

    const { container } = renderPanel();
    await screen.findByRole("button", { name: "查看工作流 交互测试流" });

    // 严禁 button 嵌套 button（含 role="button"）
    expect(
      container.querySelector(
        "button button, [role='button'] button, [role='button'] [role='button']",
      ),
    ).toBeNull();

    const trigger = screen.getByRole("button", {
      name: "查看工作流 交互测试流",
    });
    expect(trigger).toHaveClass("studio-entity-card__main--full");

    // 卡片底栏不再渲染「编排」「删除」按钮及操作容器
    expect(
      screen.queryByRole("button", { name: "编排 交互测试流" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "删除 交互测试流" }),
    ).toBeNull();
    expect(container.querySelector(".studio-entity-card__actions")).toBeNull();

    // 底栏状态文案位于整卡可点击区域内
    const foot = container.querySelector(
      ".studio-card-foot-bar",
    ) as HTMLElement;
    expect(trigger.contains(foot)).toBe(true);

    // 其它键不触发打开
    trigger.focus();
    await user.keyboard("a");
    expect(screen.queryByRole("textbox", { name: "工作流名称" })).toBeNull();

    // Enter 打开详情
    await user.keyboard("{Enter}");
    expect(
      await screen.findByRole("textbox", { name: "工作流名称" }),
    ).toHaveValue("交互测试流");
    await user.click(screen.getByRole("button", { name: "返回" }));

    // Space 打开详情
    const triggerAfterBack = await screen.findByRole("button", {
      name: "查看工作流 交互测试流",
    });
    triggerAfterBack.focus();
    await user.keyboard(" ");
    expect(
      await screen.findByRole("textbox", { name: "工作流名称" }),
    ).toHaveValue("交互测试流");
    await user.click(screen.getByRole("button", { name: "返回" }));

    // 鼠标点击主体打开详情
    await user.click(
      await screen.findByRole("button", { name: "查看工作流 交互测试流" }),
    );
    expect(
      await screen.findByRole("textbox", { name: "工作流名称" }),
    ).toHaveValue("交互测试流");
    await user.click(screen.getByRole("button", { name: "返回" }));

    // 点击底栏状态文案也可打开详情
    const footAfterBack = (await screen.findByText("尚未运行")).closest(
      ".studio-card-foot-bar",
    ) as HTMLElement;
    expect(footAfterBack).not.toBeNull();
    await user.click(within(footAfterBack).getByText("尚未运行"));
    expect(
      await screen.findByRole("textbox", { name: "工作流名称" }),
    ).toHaveValue("交互测试流");
  });
});
