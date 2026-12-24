import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeIssueBoardRecord } from "../../../test/issue-fixture";
import { EMPTY_FORM } from "../issue-activity-types";
import type { IssueRecord, IssueStatus } from "../issue-commands";
import { IssueDetailSideCards } from "./issue-detail-side-cards";
import type { IssuePropertiesCardData } from "./issue-properties-card";
import { IssueReadOnlyPage } from "./issue-read-only-page";

vi.mock("./issue-detail-commands", () => ({
  applyIssueRecovery: vi.fn(),
  getIssueDetail: vi.fn(async () => ({
    projection: null,
    linkedChangeRequests: [],
    writebackPending: false,
    writebackError: null,
    unavailableBanner: null,
    links: [],
    availableSources: [],
  })),
  refreshIssueRemoteAvailability: vi.fn(() => new Promise(() => {})),
  retryIssueCompletionWriteback: vi.fn(),
}));

vi.mock("../issue-commands", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../issue-commands")>();
  return {
    ...actual,
    getIssueTimeline: vi.fn(async () => ({ entries: [] })),
  };
});

const SAMPLE_PROPERTIES: IssuePropertiesCardData = {
  createdAt: 1_700_000_000_000,
  statusChangedAt: 1_700_003_600_000,
  sourceLabel: "本地",
  labels: [],
};

function renderSideCards(
  overrides: Partial<Parameters<typeof IssueDetailSideCards>[0]> = {},
) {
  return render(
    <I18nProvider initialLocale="zh">
      <IssueDetailSideCards
        canOpenSession={false}
        issueId={101}
        issueStatus="backlog"
        linkedChangeRequests={[]}
        linkedSessionId={null}
        projectId={1}
        projectName="RedWhisk"
        projection={null}
        writebackError={null}
        writebackPending={false}
        onOpenSession={vi.fn()}
        onRetryWriteback={vi.fn()}
        {...overrides}
      />
    </I18nProvider>,
  );
}

function renderReadOnlyPage(
  overrides: {
    selectedIssue?: IssueRecord | null;
    isSaving?: boolean;
    onEditIssue?: () => void;
    onRunIssue?: (trigger: HTMLElement | null) => void;
  } = {},
) {
  const selectedIssue =
    overrides.selectedIssue === undefined
      ? makeIssueBoardRecord({ status: "backlog" })
      : overrides.selectedIssue;
  const onEditIssue = overrides.onEditIssue ?? vi.fn();
  const onRunIssue = overrides.onRunIssue ?? vi.fn();
  const rendered = render(
    <I18nProvider initialLocale="zh">
      <IssueReadOnlyPage
        canOpenAgentsActivity
        errorMessage={null}
        form={{
          ...EMPTY_FORM,
          title: selectedIssue?.title ?? "",
          description: selectedIssue?.description ?? "",
        }}
        hasLinkedSession={selectedIssue?.linkedSessionId != null}
        isSaving={overrides.isSaving ?? false}
        projectName="RedWhisk"
        selectedIssue={selectedIssue}
        onAdvanceStatus={vi.fn()}
        onBack={vi.fn()}
        onDeleteIssue={vi.fn()}
        onDownloadAttachment={vi.fn()}
        onEditIssue={onEditIssue}
        onOpenLinkedSession={vi.fn()}
        onPreviewAttachment={vi.fn()}
        onRunIssue={onRunIssue}
      />
    </I18nProvider>,
  );
  return { ...rendered, onEditIssue, onRunIssue };
}

describe("IssueDetailSideCards pre-execution & properties", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("does not render Issue 属性 region when issueProperties is omitted or null", () => {
    const { rerender } = renderSideCards();
    expect(screen.queryByRole("region", { name: "Issue 属性" })).toBeNull();

    rerender(
      <I18nProvider initialLocale="zh">
        <IssueDetailSideCards
          canOpenSession={false}
          issueId={101}
          issueProperties={null}
          issueStatus="backlog"
          linkedChangeRequests={[]}
          linkedSessionId={null}
          projectId={1}
          projectName="RedWhisk"
          projection={null}
          writebackError={null}
          writebackPending={false}
          onOpenSession={vi.fn()}
          onRetryWriteback={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("region", { name: "Issue 属性" })).toBeNull();
  });

  it("renders Issue 属性 between card 1 and 远端 Issue when issueProperties is provided", () => {
    renderSideCards({
      issueStatus: "backlog",
      issueProperties: SAMPLE_PROPERTIES,
      onRunIssue: vi.fn(),
    });

    const readyCard = screen.getByRole("region", { name: "准备执行" });
    const propertiesCard = screen.getByRole("region", { name: "Issue 属性" });
    const linksCard = screen.getByRole("region", { name: "远端 Issue" });

    expect(
      readyCard.compareDocumentPosition(propertiesCard) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      propertiesCard.compareDocumentPosition(linksCard) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it.each(["backlog", "planning"] as const)(
    "renders ready-to-execute card with not-started badge and full-width launch button for %s when onRunIssue is provided",
    async (status) => {
      const user = userEvent.setup();
      const onRunIssue = vi.fn();
      renderSideCards({ issueStatus: status, onRunIssue });

      const readyCard = screen.getByRole("region", { name: "准备执行" });
      expect(
        within(readyCard).getByRole("heading", { name: "准备执行" }),
      ).toBeTruthy();
      expect(within(readyCard).getByText("未启动")).toBeTruthy();
      expect(
        within(readyCard).getByText(
          "尚未启动 AI 执行会话，可直接选择工作流或单 Agent 运行。",
        ),
      ).toBeTruthy();
      expect(
        within(readyCard).queryByText("当前尚未启动 AI 执行任务。"),
      ).toBeNull();

      const launchButton = within(readyCard).getByRole("button", {
        name: "启动执行",
      });
      expect(launchButton.className).toContain("w-full");
      expect(launchButton.classList.contains("h-auto")).toBe(true);
      expect(launchButton.classList.contains("min-h-[33px]")).toBe(true);
      expect(launchButton.classList.contains("py-[4px]")).toBe(true);
      expect(launchButton.classList.contains("h-7")).toBe(false);
      await user.click(launchButton);
      expect(onRunIssue).toHaveBeenCalledTimes(1);
      expect(onRunIssue).toHaveBeenCalledWith(launchButton);
    },
  );

  it("renders ready-to-execute card without launch button when onRunIssue is omitted", () => {
    renderSideCards({ issueStatus: "backlog", onRunIssue: undefined });

    const readyCard = screen.getByRole("region", { name: "准备执行" });
    expect(within(readyCard).getByText("未启动")).toBeTruthy();
    expect(
      within(readyCard).queryByRole("button", { name: "启动执行" }),
    ).toBeNull();
  });

  it.each(["running", "review", "blocked", "completed", "cancelled"] as const)(
    "keeps legacy execution status card without launch button for %s even when onRunIssue is provided",
    (status) => {
      renderSideCards({
        issueStatus: status,
        onRunIssue: vi.fn(),
      });

      const statusCard = screen.getByRole("region", { name: "执行状态" });
      expect(
        within(statusCard).getByText("当前尚未启动 AI 执行任务。"),
      ).toBeTruthy();
      expect(screen.queryByRole("region", { name: "准备执行" })).toBeNull();
      expect(screen.queryByText("未启动")).toBeNull();
      expect(screen.queryByRole("button", { name: "启动执行" })).toBeNull();
    },
  );

  it("renders both session panel and Issue 属性 when hasSession is true even for backlog with onRunIssue", () => {
    renderSideCards({
      canOpenSession: true,
      issueProperties: SAMPLE_PROPERTIES,
      issueStatus: "backlog",
      linkedSessionId: 77,
      onRunIssue: vi.fn(),
    });

    expect(
      screen.getByRole("complementary", { name: "会话信息" }),
    ).toBeTruthy();
    expect(screen.getByRole("region", { name: "Issue 属性" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "准备执行" })).toBeNull();
    expect(screen.queryByRole("button", { name: "启动执行" })).toBeNull();
  });
});

describe("IssueReadOnlyPage Scheme A edit button and properties card", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it.each(["backlog", "planning"] as const)(
    "shows prominent edit button on header left of status menu and omits edit item from more menu for %s",
    async (status) => {
      const user = userEvent.setup();
      const onEditIssue = vi.fn();
      renderReadOnlyPage({
        selectedIssue: makeIssueBoardRecord({
          status,
          source: "remote",
          provider: "github",
        }),
        onEditIssue,
      });

      const editButton = screen.getByRole("button", { name: "编辑" });
      const statusButton = screen.getByRole("button", { name: "打开状态选项" });
      expect(editButton.className).toContain("issue-page__edit-button");
      expect(
        editButton.compareDocumentPosition(statusButton) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();

      await user.click(editButton);
      expect(onEditIssue).toHaveBeenCalledTimes(1);

      await user.click(screen.getByRole("button", { name: "更多 issue 操作" }));
      const menu = await screen.findByRole("menu");
      const items = within(menu)
        .getAllByRole("menuitem")
        .map((el) => el.textContent);
      expect(items).toEqual(["删除"]);

      const propertiesCard = screen.getByRole("region", { name: "Issue 属性" });
      expect(within(propertiesCard).getByText("GitHub")).toBeTruthy();
      const readyCard = screen.getByRole("region", { name: "准备执行" });
      expect(within(readyCard).getByText("未启动")).toBeTruthy();
      expect(
        within(readyCard).getByRole("button", { name: "启动执行" }),
      ).toBeTruthy();
    },
  );

  it("renders selectedIssue labels inside Issue 属性 below 来源 and keeps main description free of tags", () => {
    renderReadOnlyPage({
      selectedIssue: makeIssueBoardRecord({
        status: "backlog",
        labels: [
          {
            id: 1,
            name: "bug",
            scope: "project",
            projectId: 1,
            color: "#E11D48",
            workflowSkill: null,
            workflowIds: [],
            skillIds: [],
          },
          {
            id: 2,
            name: "ui",
            scope: "project",
            projectId: 1,
            color: "#2563EB",
            workflowSkill: null,
            workflowIds: [],
            skillIds: [],
          },
        ],
      }),
    });

    const propertiesCard = screen.getByRole("region", { name: "Issue 属性" });
    const dts = Array.from(propertiesCard.querySelectorAll("dt")).map(
      (node) => node.textContent,
    );
    expect(dts).toEqual(["创建时间", "阶段进入", "来源", "标签"]);
    const labelGroup = within(propertiesCard).getByRole("group", {
      name: "标签",
    });
    expect(within(labelGroup).getByText("bug")).toBeTruthy();
    expect(within(labelGroup).getByText("ui")).toBeTruthy();
    expect(
      document.querySelector(
        ".issue-page__main--readonly .issue-detail__readonly-labels",
      ),
    ).toBeNull();
  });

  it("disables prominent edit button while saving", () => {
    renderReadOnlyPage({
      isSaving: true,
      selectedIssue: makeIssueBoardRecord({ status: "backlog" }),
    });

    const editButton = screen.getByRole("button", {
      name: "编辑",
    }) as HTMLButtonElement;
    expect(editButton.disabled).toBe(true);
  });

  it.each([
    "running",
    "review",
    "blocked",
    "completed",
    "cancelled",
  ] as IssueStatus[])(
    "hides prominent edit button and includes Edit Issue in more menu for %s",
    async (status) => {
      const user = userEvent.setup();
      const onEditIssue = vi.fn();
      renderReadOnlyPage({
        selectedIssue: makeIssueBoardRecord({ status }),
        onEditIssue,
      });

      expect(screen.queryByRole("button", { name: "编辑" })).toBeNull();

      await user.click(screen.getByRole("button", { name: "更多 issue 操作" }));
      const menu = await screen.findByRole("menu");
      const menuItems = within(menu).getAllByRole("menuitem");
      expect(menuItems.map((el) => el.textContent)).toEqual([
        "编辑 Issue",
        "删除",
      ]);

      await user.click(menuItems[0]);
      expect(onEditIssue).toHaveBeenCalledTimes(1);
    },
  );

  it("renders safely without prominent edit button or Issue 属性 when selectedIssue is null", () => {
    renderReadOnlyPage({ selectedIssue: null });

    expect(screen.queryByRole("button", { name: "编辑" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Issue 属性" })).toBeNull();
  });
});
