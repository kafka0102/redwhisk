import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { describe, expect, it, vi } from "vitest";

import { listAgentSessions } from "../../agents/agent-session-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import "../../../shared/styles/issue-detail.css";
import "../../../shared/styles/session-side-panel.css";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import { IssueDetailSideCards } from "./issue-detail-side-cards";
import type {
  IssueDetailProjection,
  LinkedChangeRequestSummary,
} from "./issue-detail-commands";

vi.mock("../../agents/agent-session-commands", () => ({
  listAgentSessions: vi.fn(),
}));

const listAgentSessionsMock = vi.mocked(listAgentSessions);
const openUrlMock = vi.mocked(openUrl);

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(),
}));

const hostLabels = ["编号", "仓库", "远端状态", "作者", "指派"] as const;

function projection(): IssueDetailProjection {
  return {
    provider: "github",
    repo: "kafka0102/rumengling",
    externalUrl: "https://github.com/kafka0102/rumengling/issues/1",
    remoteState: "open",
    authorLogin: "kafka0102",
    assignees: [],
    labels: [],
  };
}

function linkedRequest(): LinkedChangeRequestSummary {
  return {
    provider: "github",
    url: "https://github.com/acme/redwhisk/pull/12",
    number: 12,
    state: "closed",
    checksOk: 2,
    checksFailed: 1,
    checksPending: 0,
    title: "Fix login",
    sourceBranch: "feat/login",
    targetBranch: "main",
  };
}

function renderHostCard(): void {
  render(
    <I18nProvider fixedLocale="zh">
      <IssueDetailSideCards
        canOpenSession={false}
        issueStatus="todo"
        linkedChangeRequests={[]}
        linkedSessionId={null}
        projectId={1}
        projection={projection()}
        writebackError={null}
        writebackPending={false}
        onOpenSession={vi.fn()}
        onRetryWriteback={vi.fn()}
      />
    </I18nProvider>,
  );
}

function rowFor(label: string): HTMLElement {
  const host = screen.getByRole("region", { name: "GitHub Issue" });
  const row = withinHostRow(host, label);
  if (row == null) {
    throw new Error(`${label} 没有和值放在同一行`);
  }
  return row;
}

function withinHostRow(host: HTMLElement, label: string): HTMLElement | null {
  const match = Array.from(host.querySelectorAll("div")).find(
    (item) =>
      item.firstElementChild?.tagName === "DT" &&
      item.firstElementChild.textContent === label,
  );
  return match ?? null;
}

function localMetaRowStyle(): CSSStyleDeclaration {
  const reference = document.createElement("div");
  reference.className = "session-issue-panel__meta-row";
  document.body.appendChild(reference);
  return window.getComputedStyle(reference);
}

describe("IssueDetailSideCards GitHub 仓库信息", () => {
  it("标签和值与本地会话信息一样排在同一行", () => {
    renderHostCard();
    const localStyle = localMetaRowStyle();
    expect(localStyle.display).toBe("grid");
    expect(localStyle.gridTemplateColumns.match(/minmax\(/g)).toHaveLength(2);

    for (const label of hostLabels) {
      const row = rowFor(label);
      const style = window.getComputedStyle(row);
      expect(row.querySelector("dd")).not.toBeNull();
      expect(style.display).toBe(localStyle.display);
      expect(style.gridTemplateColumns).toBe(localStyle.gridTemplateColumns);
    }
    document
      .querySelectorAll("body > .session-issue-panel__meta-row")
      .forEach((node) => node.remove());
  });
});

describe("Issue 详情标签与远程侧栏", () => {
  it("彩色标签文字与看板芯片一样是白色", () => {
    render(
      <I18nProvider fixedLocale="zh">
        <IssueDetailSideCards
          canOpenSession={false}
          issueProperties={{
            createdAt: 1_700_000_000_000,
            statusChangedAt: 1_700_003_600_000,
            sourceLabel: "GitHub",
            labels: [{ name: "think-feature", color: "#2563EB" }],
          }}
          issueStatus="todo"
          linkedChangeRequests={[]}
          linkedSessionId={null}
          projectId={1}
          projection={projection()}
          writebackError={null}
          writebackPending={false}
          onOpenSession={vi.fn()}
          onRetryWriteback={vi.fn()}
        />
      </I18nProvider>,
    );

    const propertiesCard = screen.getByRole("region", { name: "Issue 属性" });
    const labelGroup = within(propertiesCard).getByRole("group", {
      name: "标签",
    });
    expect(
      window.getComputedStyle(within(labelGroup).getByText("think-feature"))
        .color,
    ).toBe("rgb(255, 255, 255)");
  });

  it("远程详情的会话卡片和 GitHub 卡片共用同一侧栏，不再多一条左边线", async () => {
    listAgentSessionsMock.mockResolvedValue({
      sessions: [makeAgentSession({ sessionId: 12, projectId: 1 })],
    });
    render(
      <I18nProvider fixedLocale="zh">
        <IssueDetailSideCards
          canOpenSession
          issueStatus="running"
          linkedChangeRequests={[]}
          linkedSessionId={12}
          projectId={1}
          projection={projection()}
          writebackError={null}
          writebackPending={false}
          onOpenSession={vi.fn()}
          onRetryWriteback={vi.fn()}
        />
      </I18nProvider>,
    );

    const github = screen.getByRole("region", { name: "GitHub Issue" });
    const sessionHeading = await screen.findByRole("heading", {
      name: "会话信息",
    });
    const sessionRegion = screen.getByRole("complementary", {
      name: "会话信息",
    });
    const panel = sessionRegion.querySelector(".issue-readonly-session-panel");

    expect(sessionHeading.closest(".issue-page__side")).toBe(
      github.closest(".issue-page__side"),
    );
    expect(document.querySelectorAll(".issue-page__side")).toHaveLength(1);
    const regionStyle = window.getComputedStyle(sessionRegion);
    expect(regionStyle.borderLeftStyle).toBe("none");
    expect(regionStyle.paddingLeft).toMatch(/^0(px)?$/);
    expect(panel).not.toBeNull();
    const panelStyle = window.getComputedStyle(panel as Element);
    expect(panelStyle.paddingTop).toMatch(/^0(px)?$/);
    expect(panelStyle.paddingLeft).toMatch(/^0(px)?$/);
  });

  it("关联 PR 使用新行结构卡片与右上角 Split Button 菜单（应用内查看 / 打开宿主 / 重新打开 Issue）", async () => {
    const user = userEvent.setup();
    openUrlMock.mockClear();
    const onOpenChangeRequest = vi.fn();
    const onReopenIssue = vi.fn();
    render(
      <I18nProvider fixedLocale="zh">
        <IssueDetailSideCards
          canOpenSession={false}
          issueStatus="completed"
          linkedChangeRequests={[linkedRequest()]}
          linkedSessionId={null}
          projectId={1}
          projection={projection()}
          writebackError={null}
          writebackPending={false}
          onOpenSession={vi.fn()}
          onOpenChangeRequest={onOpenChangeRequest}
          onReopenIssue={onReopenIssue}
          onRetryWriteback={vi.fn()}
        />
      </I18nProvider>,
    );

    const card = screen.getByRole("region", { name: "关联 PR #12" });
    const hostCard = screen.getByRole("region", { name: "GitHub Issue" });
    const cardStyle = window.getComputedStyle(card);
    const hostCardStyle = window.getComputedStyle(hostCard);
    expect(card).toHaveClass("session-issue-panel__card");
    expect(cardStyle.display).toBe("grid");
    expect(cardStyle.padding).toBe("12px");
    expect(cardStyle.borderStyle).toBe("solid");
    expect(cardStyle.borderWidth).toBe("1px");
    expect(cardStyle.borderRadius).toBe(hostCardStyle.borderRadius);
    expect(cardStyle.borderColor).toBe(hostCardStyle.borderColor);
    expect(cardStyle.backgroundColor).toBe(hostCardStyle.backgroundColor);

    const prNameRow = withinHostRow(card, "PR 名称");
    const checksRow = withinHostRow(card, "检查状态");
    const mergeRow = withinHostRow(card, "合并状态");
    const noteRow = withinHostRow(card, "说明");
    expect(prNameRow?.querySelector("dd")).toHaveTextContent("Fix login");
    const checksValue = checksRow?.querySelector("dd");
    expect(checksValue).toHaveTextContent("2/3 通过");
    expect(checksValue).toHaveClass("issue-linked-pr-card__checks--danger");
    const statePill = mergeRow?.querySelector(
      ".issue-linked-pr-card__state-pill",
    );
    expect(statePill).toHaveTextContent("已关闭");
    expect(statePill).toHaveClass("issue-linked-pr-card__state-pill--closed");
    expect(noteRow?.querySelector("dd")).toHaveTextContent(
      "PR/MR 已关闭未合并",
    );
    expect(
      within(card).queryByRole("button", { name: "重新打开 Issue" }),
    ).toBeNull();

    await user.click(within(card).getByRole("button", { name: "应用内查看" }));
    expect(onOpenChangeRequest).toHaveBeenCalledWith({
      provider: "github",
      number: 12,
    });

    const toggle = within(card).getByRole("button", {
      name: "打开关联 PR 选项",
    });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");

    const menu = within(card).getByRole("menu");
    expect(
      within(menu).getByRole("menuitem", { name: "应用内查看" }),
    ).toBeInTheDocument();
    expect(
      within(menu).getByRole("menuitem", { name: "打开 GitHub" }),
    ).toBeInTheDocument();
    expect(
      within(menu).getByRole("menuitem", { name: "重新打开 Issue" }),
    ).toBeInTheDocument();

    await user.click(
      within(menu).getByRole("menuitem", { name: "应用内查看" }),
    );
    expect(onOpenChangeRequest).toHaveBeenCalledTimes(2);
    expect(within(card).queryByRole("menu")).toBeNull();

    await user.click(toggle);
    await user.click(
      within(within(card).getByRole("menu")).getByRole("menuitem", {
        name: "打开 GitHub",
      }),
    );
    expect(openUrlMock).toHaveBeenCalledWith(
      "https://github.com/acme/redwhisk/pull/12",
    );
    expect(within(card).queryByRole("menu")).toBeNull();

    await user.click(toggle);
    await user.click(
      within(within(card).getByRole("menu")).getByRole("menuitem", {
        name: "重新打开 Issue",
      }),
    );
    expect(onReopenIssue).toHaveBeenCalledTimes(1);
    expect(within(card).queryByRole("menu")).toBeNull();
  });

  it("关联 PR 字段处理 title 空态回退、state 空态省略与检查状态分支", async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider fixedLocale="zh">
        <IssueDetailSideCards
          canOpenSession={false}
          issueStatus="running"
          linkedChangeRequests={[
            {
              provider: "gitlab",
              url: "https://gitlab.com/acme/redwhisk/-/merge_requests/19",
              number: 19,
              state: null,
              checksOk: 2,
              checksFailed: 0,
              checksPending: 1,
              title: "   ",
              sourceBranch: null,
              targetBranch: null,
            },
            {
              provider: "github",
              url: "https://github.com/acme/redwhisk/pull/check",
              number: null,
              state: "",
              checksOk: null,
              checksFailed: null,
              checksPending: null,
              title: null,
              sourceBranch: null,
              targetBranch: null,
            },
          ]}
          linkedSessionId={null}
          projectId={1}
          projection={projection()}
          writebackError={null}
          writebackPending={false}
          onOpenSession={vi.fn()}
          onRetryWriteback={vi.fn()}
        />
      </I18nProvider>,
    );

    const gitlabCard = screen.getByRole("region", { name: "关联 PR #19" });
    expect(
      withinHostRow(gitlabCard, "PR 名称")?.querySelector("dd"),
    ).toHaveTextContent("#19");
    const gitlabChecks = withinHostRow(gitlabCard, "检查状态")?.querySelector(
      "dd",
    );
    expect(gitlabChecks).toHaveTextContent("2 通过 · 1 运行中");
    expect(gitlabChecks).toHaveClass("issue-linked-pr-card__checks--warning");
    expect(withinHostRow(gitlabCard, "合并状态")).toBeNull();
    expect(withinHostRow(gitlabCard, "说明")).toBeNull();

    await user.click(
      within(gitlabCard).getByRole("button", { name: "打开关联 PR 选项" }),
    );
    const gitlabMenu = within(gitlabCard).getByRole("menu");
    expect(
      within(gitlabMenu).getByRole("menuitem", { name: "打开 GitLab" }),
    ).toBeInTheDocument();
    expect(
      within(gitlabMenu).queryByRole("menuitem", { name: "重新打开 Issue" }),
    ).toBeNull();

    const fallbackCard = screen.getByRole("region", { name: "关联 PR" });
    expect(
      withinHostRow(fallbackCard, "PR 名称")?.querySelector("dd"),
    ).toHaveTextContent("-");
    const fallbackChecks = withinHostRow(
      fallbackCard,
      "检查状态",
    )?.querySelector("dd");
    expect(fallbackChecks).toHaveTextContent("未知");
    expect(fallbackChecks).toHaveClass("issue-linked-pr-card__checks--muted");
    expect(withinHostRow(fallbackCard, "合并状态")).toBeNull();
  });

  it("number == null 时按 closedUnmerged 门控单按钮或 Split Button，并支持外部点击与 Escape 关闭菜单", async () => {
    const user = userEvent.setup();
    openUrlMock.mockClear();
    const onReopenIssue = vi.fn();
    render(
      <I18nProvider fixedLocale="zh">
        <IssueDetailSideCards
          canOpenSession={false}
          issueStatus="completed"
          linkedChangeRequests={[
            {
              provider: "gitlab",
              url: "https://gitlab.com/acme/redwhisk/-/merge_requests/open",
              number: null,
              state: "open",
              checksOk: 3,
              checksFailed: 0,
              checksPending: 0,
              title: "Open MR",
              sourceBranch: null,
              targetBranch: null,
            },
            {
              provider: "github",
              url: "https://github.com/acme/redwhisk/pull/closed",
              number: null,
              state: "closed",
              checksOk: 1,
              checksFailed: 2,
              checksPending: 0,
              title: "Closed PR",
              sourceBranch: null,
              targetBranch: null,
            },
          ]}
          linkedSessionId={null}
          projectId={1}
          projection={projection()}
          writebackError={null}
          writebackPending={false}
          onOpenSession={vi.fn()}
          onReopenIssue={onReopenIssue}
          onRetryWriteback={vi.fn()}
        />
      </I18nProvider>,
    );

    const [openCard, closedCard] = screen.getAllByRole("region", {
      name: "关联 PR",
    });
    const openChecks = withinHostRow(openCard, "检查状态")?.querySelector("dd");
    expect(openChecks).toHaveTextContent("3/3 通过");
    expect(openChecks).toHaveClass("issue-linked-pr-card__checks--success");
    expect(
      withinHostRow(openCard, "合并状态")?.querySelector(
        ".issue-linked-pr-card__state-pill",
      ),
    ).toHaveClass("issue-linked-pr-card__state-pill--open");
    await user.click(
      within(openCard).getByRole("button", { name: "打开 GitLab" }),
    );
    expect(openUrlMock).toHaveBeenCalledWith(
      "https://gitlab.com/acme/redwhisk/-/merge_requests/open",
    );
    expect(
      within(openCard).queryByRole("button", { name: "应用内查看" }),
    ).toBeNull();
    expect(
      within(openCard).queryByRole("button", { name: "打开关联 PR 选项" }),
    ).toBeNull();

    const closedChecks = withinHostRow(closedCard, "检查状态")?.querySelector(
      "dd",
    );
    expect(closedChecks).toHaveTextContent("1/3 通过");
    expect(closedChecks).toHaveClass("issue-linked-pr-card__checks--danger");
    const closedMainBtn = within(closedCard).getByRole("button", {
      name: "打开 GitHub",
    });
    const closedToggle = within(closedCard).getByRole("button", {
      name: "打开关联 PR 选项",
    });
    await user.click(closedMainBtn);
    expect(openUrlMock).toHaveBeenCalledWith(
      "https://github.com/acme/redwhisk/pull/closed",
    );

    await user.click(closedToggle);
    const closedMenu = within(closedCard).getByRole("menu");
    expect(
      within(closedMenu).queryByRole("menuitem", { name: "应用内查看" }),
    ).toBeNull();
    expect(
      within(closedMenu).getByRole("menuitem", { name: "打开 GitHub" }),
    ).toBeInTheDocument();
    expect(
      within(closedMenu).getByRole("menuitem", { name: "重新打开 Issue" }),
    ).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(within(closedCard).queryByRole("menu")).toBeNull();

    await user.click(closedToggle);
    expect(within(closedCard).getByRole("menu")).toBeInTheDocument();
    await user.click(document.body);
    expect(within(closedCard).queryByRole("menu")).toBeNull();
  });

  it("英文环境下展示完整英文标签、胶囊与 Split Button 菜单文案", async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider fixedLocale="en">
        <IssueDetailSideCards
          canOpenSession={false}
          issueStatus="completed"
          linkedChangeRequests={[
            {
              provider: "github",
              url: "https://github.com/acme/redwhisk/pull/22",
              number: 22,
              state: "merged",
              checksOk: 3,
              checksFailed: 0,
              checksPending: 0,
              title: "ebook-writing-candidate",
              sourceBranch: null,
              targetBranch: null,
            },
          ]}
          linkedSessionId={null}
          projectId={1}
          projection={null}
          writebackError={null}
          writebackPending={false}
          onOpenSession={vi.fn()}
          onRetryWriteback={vi.fn()}
        />
      </I18nProvider>,
    );

    const card = screen.getByRole("region", { name: "Linked PR #22" });
    expect(within(card).getByText("PR title")).toBeInTheDocument();
    expect(within(card).getByText("Checks")).toBeInTheDocument();
    expect(within(card).getByText("Merge status")).toBeInTheDocument();
    const pill = within(card).getByText("Merged");
    expect(pill).toHaveClass("issue-linked-pr-card__state-pill--merged");
    expect(
      within(card).getByRole("button", { name: "View in app" }),
    ).toBeInTheDocument();

    await user.click(
      within(card).getByRole("button", { name: "Open linked PR options" }),
    );
    const menu = within(card).getByRole("menu");
    expect(
      within(menu).getByRole("menuitem", { name: "View in app" }),
    ).toBeInTheDocument();
    expect(
      within(menu).getByRole("menuitem", { name: "Open GitHub" }),
    ).toBeInTheDocument();
  });

  it("PR 为 closed 但本地 Issue 未处于 completed 时不显示说明行和重新打开选项，且支持 draft 状态胶囊", async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider fixedLocale="zh">
        <IssueDetailSideCards
          canOpenSession={false}
          issueStatus="review"
          linkedChangeRequests={[
            {
              provider: "github",
              url: "https://github.com/acme/redwhisk/pull/31",
              number: 31,
              state: "closed",
              checksOk: 1,
              checksFailed: 0,
              checksPending: 0,
              title: "Closed while in review",
              sourceBranch: null,
              targetBranch: null,
            },
            {
              provider: "gitlab",
              url: "https://gitlab.com/acme/redwhisk/-/merge_requests/32",
              number: 32,
              state: "draft",
              checksOk: 1,
              checksFailed: 0,
              checksPending: 0,
              title: "Draft MR",
              sourceBranch: null,
              targetBranch: null,
            },
          ]}
          linkedSessionId={null}
          projectId={1}
          projection={null}
          writebackError={null}
          writebackPending={false}
          onOpenSession={vi.fn()}
          onRetryWriteback={vi.fn()}
        />
      </I18nProvider>,
    );

    const closedInReviewCard = screen.getByRole("region", {
      name: "关联 PR #31",
    });
    expect(withinHostRow(closedInReviewCard, "说明")).toBeNull();
    await user.click(
      within(closedInReviewCard).getByRole("button", {
        name: "打开关联 PR 选项",
      }),
    );
    expect(
      within(within(closedInReviewCard).getByRole("menu")).queryByRole(
        "menuitem",
        { name: "重新打开 Issue" },
      ),
    ).toBeNull();

    const draftCard = screen.getByRole("region", { name: "关联 PR #32" });
    const draftPill = withinHostRow(draftCard, "合并状态")?.querySelector(
      ".issue-linked-pr-card__state-pill",
    );
    expect(draftPill).toHaveTextContent("草稿");
    expect(draftPill).toHaveClass("issue-linked-pr-card__state-pill--draft");
  });
});

describe("IssueDetailSideCards 常驻卡片与可选 prop 隔离", () => {
  it("纯本地无远端无会话时仍常驻渲染执行状态与远端 Issue 卡片", () => {
    render(
      <I18nProvider fixedLocale="zh">
        <IssueDetailSideCards
          canOpenSession={false}
          issueStatus="review"
          linkedChangeRequests={[]}
          linkedSessionId={null}
          projectId={7}
          projection={null}
          writebackError={null}
          writebackPending={false}
          onOpenSession={vi.fn()}
          onRetryWriteback={vi.fn()}
        />
      </I18nProvider>,
    );

    const execCard = screen.getByRole("region", { name: "执行状态" });
    expect(
      within(execCard).getByText("当前尚未启动 AI 执行任务。"),
    ).toBeInTheDocument();
    expect(
      within(execCard).queryByRole("button", { name: "启动执行" }),
    ).toBeNull();

    const projectCard = screen.getByRole("region", { name: "远端 Issue" });
    expect(within(projectCard).getByText("#7")).toBeInTheDocument();
    expect(
      within(projectCard).getByText("仅本地追踪（尚未关联远端）"),
    ).toBeInTheDocument();
  });

  it("onRunIssue 可选 prop 与状态门控：planning/backlog 传参时渲染唯一启动执行按钮，省略或终态不渲染", async () => {
    const user = userEvent.setup();
    const onRunIssue = vi.fn();

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssueDetailSideCards
          canOpenSession={false}
          issueStatus="planning"
          linkedChangeRequests={[]}
          linkedSessionId={null}
          projectId={1}
          projection={null}
          writebackError={null}
          writebackPending={false}
          onOpenSession={vi.fn()}
          onRetryWriteback={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("button", { name: "启动执行" })).toBeNull();

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueDetailSideCards
          canOpenSession={false}
          issueStatus="planning"
          linkedChangeRequests={[]}
          linkedSessionId={null}
          projectId={1}
          projection={null}
          writebackError={null}
          writebackPending={false}
          onOpenSession={vi.fn()}
          onRetryWriteback={vi.fn()}
          onRunIssue={onRunIssue}
        />
      </I18nProvider>,
    );
    await user.click(screen.getByRole("button", { name: "启动执行" }));
    expect(onRunIssue).toHaveBeenCalledTimes(1);

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueDetailSideCards
          canOpenSession={false}
          issueStatus="backlog"
          linkedChangeRequests={[]}
          linkedSessionId={null}
          projectId={1}
          projection={null}
          writebackError={null}
          writebackPending={false}
          onOpenSession={vi.fn()}
          onRetryWriteback={vi.fn()}
          onRunIssue={onRunIssue}
        />
      </I18nProvider>,
    );
    await user.click(screen.getByRole("button", { name: "启动执行" }));
    expect(onRunIssue).toHaveBeenCalledTimes(2);

    for (const status of [
      "completed",
      "cancelled",
      "blocked",
      "review",
      "running",
    ]) {
      rerender(
        <I18nProvider fixedLocale="zh">
          <IssueDetailSideCards
            canOpenSession={false}
            issueStatus={status}
            linkedChangeRequests={[]}
            linkedSessionId={null}
            projectId={1}
            projection={null}
            writebackError={null}
            writebackPending={false}
            onOpenSession={vi.fn()}
            onRetryWriteback={vi.fn()}
            onRunIssue={onRunIssue}
          />
        </I18nProvider>,
      );
      expect(screen.queryByRole("button", { name: "启动执行" })).toBeNull();
    }
  });

  it("projectName 与 onOpenProjectSettings 可选 prop 隔离，且 + 关联远端 打开 Portal 弹窗", async () => {
    const user = userEvent.setup();
    const onOpenProjectSettings = vi.fn();

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssueDetailSideCards
          canOpenSession={false}
          issueStatus="backlog"
          linkedChangeRequests={[]}
          linkedSessionId={null}
          projectId={9}
          projection={null}
          writebackError={null}
          writebackPending={false}
          onOpenSession={vi.fn()}
          onRetryWriteback={vi.fn()}
        />
      </I18nProvider>,
    );

    const sideRoot = document.querySelector(".issue-page__side");
    expect(
      within(screen.getByRole("region", { name: "远端 Issue" })).getByText(
        "#9",
      ),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "关联远端" }));
    const defaultDialog = await screen.findByRole("dialog");
    expect(sideRoot?.contains(defaultDialog)).toBe(false);
    expect(
      within(defaultDialog).queryByRole("button", {
        name: "前往项目 Issue 设置",
      }),
    ).toBeNull();
    await user.click(
      within(defaultDialog).getByRole("button", { name: "关闭" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueDetailSideCards
          canOpenSession={false}
          issueStatus="backlog"
          linkedChangeRequests={[]}
          linkedSessionId={null}
          projectId={9}
          projectName="RedWhisk"
          projection={null}
          writebackError={null}
          writebackPending={false}
          onOpenProjectSettings={onOpenProjectSettings}
          onOpenSession={vi.fn()}
          onRetryWriteback={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(
      within(screen.getByRole("region", { name: "远端 Issue" })).getByText(
        "RedWhisk",
      ),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "关联远端" }));
    const customDialog = await screen.findByRole("dialog");
    await user.click(
      within(customDialog).getByRole("button", {
        name: "前往项目 Issue 设置",
      }),
    );
    expect(onOpenProjectSettings).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("透传 availableSources 给未关联卡片并在已关联态隐藏关联按钮", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssueDetailSideCards
          availableSources={[
            {
              id: 1,
              trackerKind: "github",
              trackerInstance: "github.com",
              scope: "acme/redwhisk",
              enabled: true,
              defaultProgressMode: "off",
            },
          ]}
          canOpenSession={false}
          issueStatus="backlog"
          linkedChangeRequests={[]}
          linkedSessionId={null}
          projectId={9}
          projection={null}
          writebackError={null}
          writebackPending={false}
          onOpenSession={vi.fn()}
          onRetryWriteback={vi.fn()}
        />
      </I18nProvider>,
    );

    const emptyCard = screen.getByRole("region", { name: "远端 Issue" });
    await user.click(
      within(emptyCard).getByRole("button", { name: "关联 GitHub" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole("tab", { name: "推送到远端" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("tab", { name: "关联已有条目" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).queryByText(/当前项目尚未配置可用的远端 Issue 来源/),
    ).toBeNull();
    await user.click(screen.getByRole("button", { name: "关闭" }));

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueDetailSideCards
          availableSources={[
            {
              id: 1,
              trackerKind: "github",
              trackerInstance: "github.com",
              scope: "acme/redwhisk",
              enabled: true,
              defaultProgressMode: "off",
            },
          ]}
          canOpenSession={false}
          issueStatus="backlog"
          linkedChangeRequests={[]}
          linkedSessionId={null}
          projectId={9}
          projection={projection()}
          writebackError={null}
          writebackPending={false}
          onOpenSession={vi.fn()}
          onRetryWriteback={vi.fn()}
        />
      </I18nProvider>,
    );

    const githubCard = screen.getByRole("region", { name: "GitHub Issue" });
    expect(
      within(githubCard).queryByText("仅本地追踪（尚未关联远端）"),
    ).toBeNull();
    expect(
      within(githubCard).getByText("kafka0102/rumengling"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "关联远端" })).toBeNull();
    expect(screen.queryByRole("button", { name: "关联 GitHub" })).toBeNull();
  });

  it("传入多条 links 且存在 open PR 时显示 PR 待合并", () => {
    render(
      <I18nProvider fixedLocale="zh">
        <IssueDetailSideCards
          canOpenSession={false}
          issueStatus="completed"
          linkedChangeRequests={[
            {
              ...linkedRequest(),
              state: "open",
            },
          ]}
          linkedSessionId={null}
          links={[
            {
              id: 1,
              trackerKind: "github",
              trackerInstance: "github.com",
              scope: "acme/redwhisk",
              externalId: "1",
              externalNumber: 1,
              externalKey: "GH #1",
              externalUrl: "https://github.com/acme/redwhisk/issues/1",
              role: "origin",
              remoteLifecycle: "started",
              remoteStatusRaw: "open",
              remoteRevision: null,
              authorLogin: "lin",
              assignees: [],
              labels: [],
              textSync: "pull",
              progressMode: "off",
              syncStatus: "healthy",
              canWrite: true,
              canEditComment: true,
              pendingOutboxCount: 0,
              failedOutboxCount: 0,
              lastOutboxError: null,
              syncedAt: 1,
            },
          ]}
          projectId={9}
          projection={null}
          writebackError={null}
          writebackPending={false}
          onOpenSession={vi.fn()}
          onRetryWriteback={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      within(screen.getByRole("region", { name: "GitHub Issue" })).getByText(
        "PR 待合并",
      ),
    ).toBeInTheDocument();
  });

  it("completed 且存在 open PR 但 projection 为空且所有 links 均已关闭时不显示 PR 待合并", () => {
    render(
      <I18nProvider fixedLocale="zh">
        <IssueDetailSideCards
          canOpenSession={false}
          issueStatus="completed"
          linkedChangeRequests={[
            {
              ...linkedRequest(),
              state: "open",
            },
          ]}
          linkedSessionId={null}
          links={[
            {
              id: 1,
              trackerKind: "github",
              trackerInstance: "github.com",
              scope: "acme/redwhisk",
              externalId: "1",
              externalNumber: 1,
              externalKey: "GH #1",
              externalUrl: "https://github.com/acme/redwhisk/issues/1",
              role: "origin",
              remoteLifecycle: "closed",
              remoteStatusRaw: "closed",
              remoteRevision: null,
              authorLogin: "lin",
              assignees: [],
              labels: [],
              textSync: "pull",
              progressMode: "off",
              syncStatus: "healthy",
              canWrite: true,
              canEditComment: true,
              pendingOutboxCount: 0,
              failedOutboxCount: 0,
              lastOutboxError: null,
              syncedAt: 1,
            },
            {
              id: 2,
              trackerKind: "gitlab",
              trackerInstance: "gitlab.com",
              scope: "acme/mirror",
              externalId: "2",
              externalNumber: 2,
              externalKey: "GL #2",
              externalUrl: "https://gitlab.com/acme/mirror/-/issues/2",
              role: "mirror",
              remoteLifecycle: "closed",
              remoteStatusRaw: "closed",
              remoteRevision: null,
              authorLogin: "lin",
              assignees: [],
              labels: [],
              textSync: "manual_push",
              progressMode: "off",
              syncStatus: "healthy",
              canWrite: true,
              canEditComment: true,
              pendingOutboxCount: 0,
              failedOutboxCount: 0,
              lastOutboxError: null,
              syncedAt: 1,
            },
          ]}
          projectId={9}
          projection={null}
          writebackError={null}
          writebackPending={false}
          onOpenSession={vi.fn()}
          onRetryWriteback={vi.fn()}
        />
      </I18nProvider>,
    );

    const githubCard = screen.getByRole("region", { name: "GitHub Issue" });
    const gitlabCard = screen.getByRole("region", { name: "GitLab Issue" });
    expect(within(githubCard).queryByText("PR 待合并")).toBeNull();
    expect(within(gitlabCard).queryByText("PR 待合并")).toBeNull();
    expect(within(githubCard).getByText("closed")).toBeInTheDocument();
    expect(within(gitlabCard).getByText("closed")).toBeInTheDocument();
  });
});
