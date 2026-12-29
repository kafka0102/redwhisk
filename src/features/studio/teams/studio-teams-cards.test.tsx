import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type {
  AgentTeamRecord,
  TeamMemberRecord,
} from "@/shared/commands/agent-team-commands";
import type { WorkflowDefinitionRecord } from "@/shared/commands/workflow-commands";
import { I18nProvider } from "@/shared/i18n/i18n";
import { StudioTeamsList } from "./studio-teams-list";

function makeMember(
  overrides: Partial<TeamMemberRecord> = {},
): TeamMemberRecord {
  return {
    id: 101,
    teamId: 1,
    name: "架构师",
    abbr: "架",
    avatarColor: "#0f766e",
    summary: "负责架构评审",
    agentProfileId: 11,
    defaultModel: null,
    toolPermission: "read_only",
    instructions: "",
    sortOrder: 0,
    requiredSkillIds: [],
    availableSkillIds: [],
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function makeTeam(overrides: Partial<AgentTeamRecord> = {}): AgentTeamRecord {
  return {
    id: 1,
    name: "核心研发小队",
    description: "",
    isDefault: false,
    enableLeader: false,
    leaderMemberId: null,
    maxDispatchRounds: 6,
    members: [makeMember()],
    runCount: 0,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function makeWorkflow(
  overrides: Partial<WorkflowDefinitionRecord> = {},
): WorkflowDefinitionRecord {
  return {
    id: 1,
    name: "默认交付流",
    defaultTeamId: 1,
    templateKey: "fullstack",
    isDefault: true,
    nodes: [],
    boundProjectNames: [],
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function renderList(props?: {
  teams?: AgentTeamRecord[];
  workflows?: WorkflowDefinitionRecord[];
}) {
  const onOpenDetail = vi.fn<(teamId: number) => void>();
  const onCreateTeam = vi
    .fn<(name: string, description: string) => Promise<unknown>>()
    .mockResolvedValue(null);
  const view = render(
    <I18nProvider fixedLocale="zh">
      <StudioTeamsList
        teams={props?.teams ?? [makeTeam()]}
        workflows={props?.workflows ?? []}
        onOpenDetail={onOpenDetail}
        onCreateTeam={onCreateTeam}
      />
    </I18nProvider>,
  );
  return {
    ...view,
    onOpenDetail,
    onCreateTeam,
  };
}

function getCardByTeamName(name: string): HTMLElement {
  const main = screen.getByRole("button", { name: `查看小队 ${name}` });
  const card = main.closest("article");
  if (!card) {
    throw new Error(`未找到小队卡片 article: ${name}`);
  }
  return card;
}

function readStatValue(card: HTMLElement, label: string): string | null {
  const labelNode = within(card).getByText(label);
  const cell = labelNode.closest(".studio-stat-cell");
  return (
    cell?.querySelector(".studio-stat-cell__val")?.textContent?.trim() ?? null
  );
}

describe("StudioTeamsList 卡片视图", () => {
  it("区分空列表与搜索无匹配空态，且搜索不改变顶栏全量总数徽标", async () => {
    const user = userEvent.setup();
    const emptyView = renderList({ teams: [] });
    const header = emptyView.container.querySelector(".studio-section__header");
    expect(
      within(header as HTMLElement).getByRole("heading", { name: "小队" }),
    ).toBeInTheDocument();
    expect(within(header as HTMLElement).getByText("0")).toBeInTheDocument();
    expect(screen.getByText("暂无小队")).toBeInTheDocument();
    expect(screen.queryByText("无匹配小队")).toBeNull();
    emptyView.unmount();

    renderList({
      teams: [
        makeTeam({ id: 1, name: "甲小队" }),
        makeTeam({ id: 2, name: "乙小队" }),
      ],
    });
    const searchInput = screen.getByRole("searchbox", {
      name: "搜索小队、简介或成员…",
    });
    await user.type(searchInput, "完全不存在");
    expect(screen.getByText("无匹配小队")).toBeInTheDocument();
    expect(screen.queryByText("暂无小队")).toBeNull();
    const nonEmptyHeader = document.querySelector(".studio-section__header");
    expect(
      within(nonEmptyHeader as HTMLElement).getByText("2"),
    ).toBeInTheDocument();
  });

  it("支持按小队名、去 Markdown 纯文本简介、成员名忽略大小写过滤，空白输入不过滤", async () => {
    const user = userEvent.setup();
    const teams = [
      makeTeam({
        id: 1,
        name: "Alpha 小队",
        description: "常规开发",
        members: [makeMember({ id: 1, name: "架构师" })],
      }),
      makeTeam({
        id: 2,
        name: "Beta 小队",
        description:
          "## 核心规则\n\n按 `TDD` 交付，见 [手册](https://hidden.example)",
        members: [makeMember({ id: 2, name: "QA 工程师" })],
      }),
    ];
    renderList({ teams });
    const searchInput = screen.getByRole("searchbox", {
      name: "搜索小队、简介或成员…",
    });

    await user.type(searchInput, "   ");
    expect(getCardByTeamName("Alpha 小队")).toBeInTheDocument();
    expect(getCardByTeamName("Beta 小队")).toBeInTheDocument();

    await user.clear(searchInput);
    await user.type(searchInput, "ALPHA");
    expect(getCardByTeamName("Alpha 小队")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "查看小队 Beta 小队" }),
    ).toBeNull();

    await user.clear(searchInput);
    await user.type(searchInput, "tdd");
    expect(getCardByTeamName("Beta 小队")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "查看小队 Alpha 小队" }),
    ).toBeNull();

    await user.clear(searchInput);
    await user.type(searchInput, "hidden.example");
    expect(screen.getByText("无匹配小队")).toBeInTheDocument();

    await user.clear(searchInput);
    await user.type(searchInput, "qa");
    expect(getCardByTeamName("Beta 小队")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "查看小队 Alpha 小队" }),
    ).toBeNull();
  });

  it("渲染默认徽标、Leader 三态与标题省略 title", () => {
    renderList({
      teams: [
        makeTeam({
          id: 1,
          name: "已指派小队",
          isDefault: true,
          enableLeader: true,
          leaderMemberId: 101,
          members: [makeMember({ id: 101, name: "架构师" })],
        }),
        makeTeam({
          id: 2,
          name: "空Leader小队",
          isDefault: false,
          enableLeader: true,
          leaderMemberId: null,
          members: [],
        }),
        makeTeam({
          id: 3,
          name: "失配Leader小队",
          enableLeader: true,
          leaderMemberId: 999,
          members: [makeMember({ id: 102, name: "开发" })],
        }),
        makeTeam({
          id: 4,
          name: "无Leader小队",
          enableLeader: false,
          leaderMemberId: 103,
          members: [makeMember({ id: 103, name: "测试" })],
        }),
      ],
    });

    const assignedCard = getCardByTeamName("已指派小队");
    expect(within(assignedCard).getByText("默认")).toBeInTheDocument();
    expect(
      within(assignedCard).getByText("Leader · 架构师"),
    ).toBeInTheDocument();
    expect(
      assignedCard.querySelector(".studio-entity-card__title"),
    ).toHaveAttribute("title", "已指派小队");

    const nullLeaderCard = getCardByTeamName("空Leader小队");
    expect(within(nullLeaderCard).queryByText("默认")).toBeNull();
    expect(
      within(nullLeaderCard).getByText("Leader · 未指定"),
    ).toBeInTheDocument();

    const missingLeaderCard = getCardByTeamName("失配Leader小队");
    expect(
      within(missingLeaderCard).getByText("Leader · 未指定"),
    ).toBeInTheDocument();

    const disabledLeaderCard = getCardByTeamName("无Leader小队");
    expect(
      within(disabledLeaderCard).getByText("无 Leader"),
    ).toBeInTheDocument();
    expect(within(disabledLeaderCard).queryByText("Leader · 测试")).toBeNull();
  });

  it("清洗 Markdown 简介为纯文本，空简介或纯符号回落占位文案", () => {
    renderList({
      teams: [
        makeTeam({
          id: 1,
          name: "Markdown小队",
          description:
            "# 规范\n\n**加粗** *斜体* `代码` 见 [文档](https://example.com)",
        }),
        makeTeam({
          id: 2,
          name: "空白小队",
          description: "  \n  ",
        }),
        makeTeam({
          id: 3,
          name: "纯符号小队",
          description: "## *** ``",
        }),
      ],
    });

    const mdCard = getCardByTeamName("Markdown小队");
    const mdDesc = mdCard.querySelector(".studio-entity-card__desc");
    expect(mdDesc?.textContent).toBe("规范 加粗 斜体 代码 见 文档");
    expect(mdDesc).not.toHaveClass("studio-entity-card__desc--empty");

    const emptyCard = getCardByTeamName("空白小队");
    const emptyDesc = emptyCard.querySelector(".studio-entity-card__desc");
    expect(emptyDesc?.textContent).toBe("暂无简介与协作规范");
    expect(emptyDesc).toHaveClass("studio-entity-card__desc--empty");

    const symCard = getCardByTeamName("纯符号小队");
    const symDesc = symCard.querySelector(".studio-entity-card__desc");
    expect(symDesc?.textContent).toBe("暂无简介与协作规范");
    expect(symDesc).toHaveClass("studio-entity-card__desc--empty");
  });

  it("渲染 0/4/6 名成员芯片、+N 折叠、头像色值与 abbr 回退、summary title 与未绑定警告", () => {
    renderList({
      teams: [
        makeTeam({ id: 1, name: "零成员队", members: [] }),
        makeTeam({
          id: 2,
          name: "四成员队",
          members: [
            makeMember({
              id: 1,
              name: "成员一",
              abbr: "一",
              avatarColor: "#0f766e",
              summary: "负责需求",
              agentProfileId: 11,
            }),
            makeMember({
              id: 2,
              name: "成员二",
              abbr: "",
              avatarColor: "bad-color",
              summary: "",
              agentProfileId: null,
            }),
            makeMember({
              id: 3,
              name: "",
              abbr: "",
              avatarColor: "#7c3aed",
              summary: "兜底",
              agentProfileId: 11,
            }),
            makeMember({
              id: 4,
              name: "成员四",
              abbr: "四",
              avatarColor: "#db2777",
              summary: "",
              agentProfileId: 11,
            }),
          ],
        }),
        makeTeam({
          id: 3,
          name: "六成员队",
          members: [
            makeMember({ id: 1, name: "角色一", abbr: "1" }),
            makeMember({ id: 2, name: "角色二", abbr: "2" }),
            makeMember({ id: 3, name: "角色三", abbr: "3" }),
            makeMember({ id: 4, name: "角色四", abbr: "4" }),
            makeMember({ id: 5, name: "角色五", abbr: "5" }),
            makeMember({ id: 6, name: "角色六", abbr: "6" }),
          ],
        }),
      ],
    });

    const zeroCard = getCardByTeamName("零成员队");
    expect(within(zeroCard).getByText("暂无成员")).toBeInTheDocument();
    expect(within(zeroCard).queryByText(/^\+/)).toBeNull();

    const fourCard = getCardByTeamName("四成员队");
    expect(within(fourCard).queryByText(/^\+/)).toBeNull();
    const chip1 = within(fourCard).getByText("成员一").closest("span");
    expect(chip1).toHaveAttribute("title", "负责需求");
    expect(within(chip1 as HTMLElement).queryByText("!")).toBeNull();
    const avatar1 = chip1?.querySelector("span");
    expect(avatar1).toHaveTextContent("一");
    expect(avatar1).toHaveStyle({ backgroundColor: "rgb(15, 118, 110)" });

    const chip2 = within(fourCard).getByText("成员二").closest("span");
    expect(chip2).not.toHaveAttribute("title");
    expect(chip2).toHaveClass("border-[var(--color-warning)]");
    expect(
      within(chip2 as HTMLElement).getByLabelText("未指定智能体"),
    ).toHaveTextContent("!");
    const avatar2 = chip2?.querySelector("span");
    expect(avatar2).toHaveTextContent("成");
    expect(avatar2).toHaveStyle({ backgroundColor: "rgb(37, 99, 235)" });

    expect(within(fourCard).getByText("?")).toBeInTheDocument();

    const sixCard = getCardByTeamName("六成员队");
    expect(within(sixCard).getByText("角色一")).toBeInTheDocument();
    expect(within(sixCard).getByText("角色四")).toBeInTheDocument();
    expect(within(sixCard).queryByText("角色五")).toBeNull();
    expect(within(sixCard).queryByText("角色六")).toBeNull();
    expect(within(sixCard).getByText("+2")).toBeInTheDocument();
  });

  it("4 格统计条正确计算成员数、全队去重技能数、绑定工作流数与 runCount 三态", () => {
    renderList({
      teams: [
        makeTeam({
          id: 1,
          name: "统计队A",
          runCount: undefined,
          members: [
            makeMember({
              id: 1,
              name: "甲",
              requiredSkillIds: [1, 1, 2],
              availableSkillIds: [2, 3],
            }),
            makeMember({
              id: 2,
              name: "乙",
              requiredSkillIds: [3],
              availableSkillIds: [4],
            }),
          ],
        }),
        makeTeam({
          id: 2,
          name: "统计队B",
          runCount: 0,
          members: [],
        }),
        makeTeam({
          id: 3,
          name: "统计队C",
          runCount: 18,
          members: [makeMember({ id: 3, name: "丙" })],
        }),
      ],
      workflows: [
        makeWorkflow({ id: 10, defaultTeamId: 1 }),
        makeWorkflow({ id: 11, defaultTeamId: 1 }),
        makeWorkflow({ id: 12, defaultTeamId: 3 }),
        makeWorkflow({ id: 13, defaultTeamId: 999 }),
      ],
    });

    const cardA = getCardByTeamName("统计队A");
    expect(cardA.querySelector(".studio-stat-strip--4")).not.toBeNull();
    expect(readStatValue(cardA, "成员")).toBe("2");
    expect(readStatValue(cardA, "挂载技能")).toBe("4");
    expect(readStatValue(cardA, "工作流")).toBe("2");
    expect(readStatValue(cardA, "累计运行")).toBe("0");

    const cardB = getCardByTeamName("统计队B");
    expect(readStatValue(cardB, "成员")).toBe("0");
    expect(readStatValue(cardB, "挂载技能")).toBe("0");
    expect(readStatValue(cardB, "工作流")).toBe("0");
    expect(readStatValue(cardB, "累计运行")).toBe("0");

    const cardC = getCardByTeamName("统计队C");
    expect(readStatValue(cardC, "成员")).toBe("1");
    expect(readStatValue(cardC, "工作流")).toBe("1");
    expect(readStatValue(cardC, "累计运行")).toBe("18");
  });

  it("底栏区分熔断上限与主干直推，移除编辑/删除/复制按钮，底栏并入整卡主体且严禁嵌套 button", () => {
    const { container } = renderList({
      teams: [
        makeTeam({
          id: 1,
          name: "仲裁队",
          enableLeader: true,
          maxDispatchRounds: 9,
        }),
        makeTeam({
          id: 2,
          name: "直推队",
          enableLeader: false,
          maxDispatchRounds: 9,
        }),
      ],
    });

    const leaderCard = getCardByTeamName("仲裁队");
    const leaderMain = leaderCard.querySelector(
      ".studio-entity-card__main.studio-entity-card__main--full",
    );
    expect(leaderMain).not.toBeNull();
    expect(leaderMain?.querySelector(".studio-card-foot-bar")).not.toBeNull();
    expect(within(leaderCard).getByText("熔断上限 ≤9 轮")).toBeInTheDocument();
    expect(within(leaderCard).queryByText("主干直推")).toBeNull();
    expect(
      within(leaderCard).queryByRole("button", { name: /复制/ }),
    ).toBeNull();
    expect(
      within(leaderCard).queryByRole("button", { name: /编辑/ }),
    ).toBeNull();
    expect(
      within(leaderCard).queryByRole("button", { name: /删除/ }),
    ).toBeNull();
    expect(leaderCard.querySelector(".studio-entity-card__actions")).toBeNull();

    const directCard = getCardByTeamName("直推队");
    const directMain = directCard.querySelector(
      ".studio-entity-card__main.studio-entity-card__main--full",
    );
    expect(directMain).not.toBeNull();
    expect(directMain?.querySelector(".studio-card-foot-bar")).not.toBeNull();
    expect(within(directCard).getByText("主干直推")).toBeInTheDocument();
    expect(within(directCard).queryByText(/熔断上限/)).toBeNull();
    expect(directCard.querySelector(".studio-entity-card__actions")).toBeNull();

    expect(
      container.querySelectorAll(
        'button button, [role="button"] button, button [role="button"], [role="button"] [role="button"]',
      ),
    ).toHaveLength(0);
  });

  it("支持鼠标点击整卡与底栏状态文案、键盘 Enter/Space 打开详情，忽略无关按键且无编辑/删除操作按钮", async () => {
    const user = userEvent.setup();
    const team = makeTeam({
      id: 7,
      name: "交互队",
      enableLeader: true,
      maxDispatchRounds: 6,
    });
    const { onOpenDetail } = renderList({
      teams: [team],
    });

    const main = screen.getByRole("button", { name: "查看小队 交互队" });
    expect(main).toHaveClass("studio-entity-card__main--full");
    await user.click(main);
    expect(onOpenDetail).toHaveBeenCalledTimes(1);
    expect(onOpenDetail).toHaveBeenCalledWith(7);

    onOpenDetail.mockClear();
    const footStatus = within(main).getByText("熔断上限 ≤6 轮");
    await user.click(footStatus);
    expect(onOpenDetail).toHaveBeenCalledTimes(1);
    expect(onOpenDetail).toHaveBeenCalledWith(7);

    onOpenDetail.mockClear();
    main.focus();
    expect(fireEvent.keyDown(main, { key: "Enter" })).toBe(false);
    expect(onOpenDetail).toHaveBeenCalledTimes(1);
    expect(onOpenDetail).toHaveBeenCalledWith(7);

    onOpenDetail.mockClear();
    expect(fireEvent.keyDown(main, { key: " " })).toBe(false);
    expect(onOpenDetail).toHaveBeenCalledTimes(1);
    expect(onOpenDetail).toHaveBeenCalledWith(7);

    onOpenDetail.mockClear();
    expect(fireEvent.keyDown(main, { key: "a" })).toBe(true);
    expect(onOpenDetail).not.toHaveBeenCalled();

    expect(screen.queryByRole("button", { name: "删除 交互队" })).toBeNull();
    expect(screen.queryByRole("button", { name: "编辑 交互队" })).toBeNull();
    expect(
      main.closest("article")?.querySelector(".studio-entity-card__actions"),
    ).toBeNull();
  });
});
