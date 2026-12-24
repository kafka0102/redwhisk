import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, type RefObject } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { getProjectIconColor } from "../../../shared/project/project-icon-color";
import { DEFAULT_ISSUE_BOARD_STAGE_SETTINGS } from "../../../shared/issues/issue-stages";
import { makeIssueBoardRecord } from "../../../test/issue-fixture";
import { openShadcnSelect } from "../../../test/select-helpers";
import type { IssueFormState } from "../issue-activity-types";
import type { IssueLabelRecord, IssueRecord } from "../issue-commands";
import { publishHostAttachmentSource } from "../issue-form/host-attachment-session";
import { IssueEditableInfoCard } from "./issue-editable-info-card";
import { IssueEditablePage } from "./issue-editable-page";

interface MockProjectIssueConnection {
  provider: "github" | "gitlab" | null;
  hostUrl: string | null;
  repoPath: string | null;
  login: string | null;
  cliInstalled: boolean;
  cliAuthenticated: boolean;
  authStatus: "unknown" | "ready" | "unauthenticated" | "cli_missing";
  checkedAt: number;
}

interface MockProjectIssueSourceSettings {
  projectId: number;
  issueSourceMode: "local" | "remote" | "mixed";
  issueDisplayMode: "board" | "list";
  issueSyncScope: "all_open";
  issueSyncLabel: string | null;
  issueSyncEnabled: boolean;
  issueSyncIntervalSeconds: number;
  issueWritebackCloseOnComplete: boolean;
  issueWritebackCloseOnPrMerge: boolean;
  issueWritebackComment: boolean;
  issueCreateSource: "local" | "remote";
  issueProgressMode: "card_plus_milestones";
  localIssueCount: number;
  remoteIssueCount: number;
  connection: MockProjectIssueConnection;
}

const sourceCommandMocks = vi.hoisted(() => ({
  getSettings: vi.fn<() => Promise<MockProjectIssueSourceSettings>>(),
  updateSettings: vi.fn<() => Promise<MockProjectIssueSourceSettings>>(),
}));

vi.mock("../../settings/issue-source-commands", () => ({
  getProjectIssueSourceSettings: sourceCommandMocks.getSettings,
  updateProjectIssueSourceSettings: sourceCommandMocks.updateSettings,
}));

vi.mock("../issue-form/host-attachment-session", () => ({
  publishHostAttachmentSource: vi.fn(),
}));

const getSettings = sourceCommandMocks.getSettings;
const updateSettings = sourceCommandMocks.updateSettings;
const publishSource = vi.mocked(publishHostAttachmentSource);

const SAMPLE_LABEL: IssueLabelRecord = {
  id: 1,
  name: "Bug",
  scope: "project",
  projectId: 7,
  color: "#d93025",
  workflowSkill: null,
  workflowIds: [],
  skillIds: [],
};

function makeSettings(
  overrides: Partial<Omit<MockProjectIssueSourceSettings, "connection">> & {
    connection?: Partial<MockProjectIssueConnection>;
  } = {},
): MockProjectIssueSourceSettings {
  const base: MockProjectIssueSourceSettings = {
    projectId: 7,
    issueSourceMode: "mixed",
    issueDisplayMode: "board",
    issueSyncScope: "all_open",
    issueSyncLabel: null,
    issueSyncEnabled: true,
    issueSyncIntervalSeconds: 90,
    issueWritebackCloseOnComplete: false,
    issueWritebackCloseOnPrMerge: false,
    issueWritebackComment: false,
    issueCreateSource: "local",
    issueProgressMode: "card_plus_milestones",
    localIssueCount: 0,
    remoteIssueCount: 0,
    connection: {
      provider: "github",
      hostUrl: "https://github.com",
      repoPath: "acme/redwhisk",
      login: "lin",
      cliInstalled: true,
      cliAuthenticated: true,
      authStatus: "ready",
      checkedAt: 1,
    },
  };
  return {
    ...base,
    ...overrides,
    connection: {
      ...base.connection,
      ...overrides.connection,
    },
  };
}

function PageHarness({
  mode = "create",
  projectId = 7,
  projectName,
  projectColor,
  selectedIssue = null,
  form = { title: "", description: "", attachments: [], labelIds: [] },
  availableLabels = [],
  stageSettings,
  onFormChange = vi.fn(),
  onOpenProjectSettings = vi.fn(),
  onOpenProjectLabelsSettings = vi.fn(),
}: {
  mode?: "create" | "edit";
  projectId?: number;
  projectName?: string | null;
  projectColor?: string | null;
  selectedIssue?: IssueRecord | null;
  form?: IssueFormState;
  availableLabels?: IssueLabelRecord[];
  stageSettings?: typeof DEFAULT_ISSUE_BOARD_STAGE_SETTINGS;
  onFormChange?: React.Dispatch<React.SetStateAction<IssueFormState>>;
  onOpenProjectSettings?: () => void;
  onOpenProjectLabelsSettings?: () => void;
}) {
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  return (
    <I18nProvider fixedLocale="zh">
      <IssueEditablePage
        availableLabels={availableLabels}
        errorMessage={null}
        form={form}
        isLoadingLabels={false}
        isSaving={false}
        labelsErrorMessage={null}
        mode={mode}
        projectColor={projectColor}
        projectId={projectId}
        projectName={projectName}
        selectedIssue={selectedIssue}
        stageSettings={stageSettings}
        titleError={null}
        titleInputRef={titleInputRef as RefObject<HTMLInputElement | null>}
        onCancel={vi.fn()}
        onDownloadAttachment={vi.fn()}
        onFormChange={onFormChange}
        onOpenProjectLabelsSettings={onOpenProjectLabelsSettings}
        onOpenProjectSettings={onOpenProjectSettings}
        onPreviewAttachment={vi.fn()}
        onRemoveAttachment={vi.fn()}
        onSelectAttachment={async () => null}
        onSubmit={vi.fn()}
      />
    </I18nProvider>
  );
}

describe("IssueEditableInfoCard & IssueEditablePage fullwidth info card", () => {
  beforeEach(() => {
    getSettings.mockReset();
    updateSettings.mockReset();
    publishSource.mockReset();
    getSettings.mockResolvedValue(makeSettings({ issueSourceMode: "local" }));
    updateSettings.mockResolvedValue(makeSettings());
  });

  afterEach(() => {
    cleanup();
  });

  it("renders project fallback name/color and trims explicit values", () => {
    const { container, rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssueEditableInfoCard
          availableLabels={[]}
          enablePlanningStage
          initialStatus="backlog"
          isLoadingLabels={false}
          isSaving={false}
          labelIds={[]}
          labelsErrorMessage={null}
          mode="create"
          projectId={7}
          projectName="  AlphaRepo  "
          projectColor="  #16a34a  "
          selectedIssue={null}
          sourceControl={null}
          onInitialStatusChange={vi.fn()}
          onLabelsChange={vi.fn()}
          onOpenProjectLabelsSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    const card = screen.getByRole("region", { name: "Issue 信息" });
    expect(within(card).getByText("Issue 信息").tagName).toBe("H3");
    const projectNameEl = container.querySelector(
      ".issue-info-card__project-name",
    );
    const projectDotEl = container.querySelector(
      ".issue-info-card__project-dot",
    );
    expect(projectNameEl).toHaveTextContent("AlphaRepo");
    expect(projectNameEl).toHaveAttribute("title", "AlphaRepo");
    expect(projectDotEl).toHaveStyle({ backgroundColor: "#16a34a" });

    for (const [nameProp, colorProp] of [
      ["   ", "   "],
      [undefined, undefined],
      [null, null],
    ] as const) {
      rerender(
        <I18nProvider fixedLocale="zh">
          <IssueEditableInfoCard
            availableLabels={[]}
            enablePlanningStage
            initialStatus="backlog"
            isLoadingLabels={false}
            isSaving={false}
            labelIds={[]}
            labelsErrorMessage={null}
            mode="create"
            projectColor={colorProp}
            projectId={7}
            projectName={nameProp}
            selectedIssue={null}
            sourceControl={null}
            onInitialStatusChange={vi.fn()}
            onLabelsChange={vi.fn()}
            onOpenProjectLabelsSettings={vi.fn()}
          />
        </I18nProvider>,
      );

      const fallbackColor = getProjectIconColor({
        id: 7,
        name: "#7",
        path: "",
      });
      const nameNode = container.querySelector(
        ".issue-info-card__project-name",
      );
      const dotNode = container.querySelector(".issue-info-card__project-dot");
      expect(nameNode).toHaveTextContent("#7");
      expect(nameNode).toHaveAttribute("title", "#7");
      expect(dotNode).toHaveStyle({ backgroundColor: fallbackColor });
    }
  });

  it("keeps project name out of the header and places a single info card with fixed field order", async () => {
    getSettings.mockResolvedValue(makeSettings({ issueSourceMode: "mixed" }));
    const { container } = render(
      <PageHarness
        availableLabels={[SAMPLE_LABEL]}
        mode="create"
        projectColor="#16a34a"
        projectName="AlphaRepo"
      />,
    );

    const header = container.querySelector("header.issue-surface-header")!;
    expect(header).not.toHaveTextContent("AlphaRepo");
    expect(
      within(header as HTMLElement).getByRole("button", { name: "返回" }),
    ).toBeInTheDocument();
    expect(
      within(header as HTMLElement).getByRole("button", { name: "创建 Issue" }),
    ).toBeInTheDocument();
    expect(
      within(header as HTMLElement).queryByRole("combobox", {
        name: "初始阶段",
      }),
    ).toBeNull();
    expect(
      container.querySelector(".issue-page__body--editable-fullscreen"),
    ).toBeInTheDocument();
    expect(container.querySelector(".issue-create-title-row")).toBeNull();
    expect(container.querySelector(".issue-editor-toolbar-shell")).toBeNull();

    const cards = container.querySelectorAll(".session-issue-panel__card");
    expect(cards).toHaveLength(1);
    const card = screen.getByRole("region", { name: "Issue 信息" });
    await within(card).findByRole("combobox", { name: "来源" });

    const labels = Array.from(
      card.querySelectorAll(".issue-info-card__label"),
    ).map((node) => node.textContent);
    expect(labels).toEqual(["项目", "来源", "初始阶段", "标签"]);
  });

  it("renders readonly source marks for local and ready remote projects without combobox", async () => {
    getSettings.mockResolvedValueOnce(
      makeSettings({ issueSourceMode: "local" }),
    );
    const { unmount } = render(<PageHarness mode="create" />);
    const card = screen.getByRole("region", { name: "Issue 信息" });
    const localMark = await within(card).findByText("本地");
    expect(localMark).toBeInTheDocument();
    const localGlyph = card.querySelector(".issue-source-mark");
    expect(localGlyph).toHaveAttribute("data-kind", "local");
    expect(localGlyph).toHaveAttribute("aria-hidden", "true");
    expect(localGlyph).not.toHaveAttribute("role");
    expect(localGlyph).not.toHaveAttribute("aria-label");
    expect(screen.queryByRole("combobox", { name: "来源" })).toBeNull();
    unmount();

    getSettings.mockResolvedValueOnce(
      makeSettings({
        issueSourceMode: "remote",
        connection: {
          provider: "github",
          hostUrl: "https://github.com",
          repoPath: "acme/redwhisk",
          login: "lin",
          cliInstalled: true,
          cliAuthenticated: true,
          authStatus: "ready",
          checkedAt: 1,
        },
      }),
    );
    const githubView = render(<PageHarness mode="create" />);
    const ghCard = screen.getByRole("region", { name: "Issue 信息" });
    expect(await within(ghCard).findByText("GitHub")).toBeInTheDocument();
    const ghMark = ghCard.querySelector(".issue-source-mark");
    expect(ghMark).toHaveAttribute("data-kind", "github");
    expect(ghMark).toHaveAttribute("aria-hidden", "true");
    expect(ghMark).not.toHaveAttribute("role");
    expect(ghMark).not.toHaveAttribute("aria-label");
    expect(screen.queryByRole("combobox", { name: "来源" })).toBeNull();
    expect(screen.getByRole("button", { name: "创建 Issue" })).toBeEnabled();
    expect(publishSource).toHaveBeenCalledWith("remote", "github");
    githubView.unmount();

    getSettings.mockResolvedValueOnce(
      makeSettings({
        issueSourceMode: "remote",
        connection: {
          provider: "gitlab",
          hostUrl: "https://gitlab.example.com",
          repoPath: "acme/redwhisk",
          login: "lin",
          cliInstalled: true,
          cliAuthenticated: true,
          authStatus: "ready",
          checkedAt: 1,
        },
      }),
    );
    render(<PageHarness mode="create" />);
    const glCard = screen.getByRole("region", { name: "Issue 信息" });
    expect(await within(glCard).findByText("GitLab")).toBeInTheDocument();
    const glMark = glCard.querySelector(".issue-source-mark");
    expect(glMark).toHaveAttribute("data-kind", "gitlab");
    expect(glMark).toHaveAttribute("aria-hidden", "true");
    expect(glMark).not.toHaveAttribute("role");
    expect(glMark).not.toHaveAttribute("aria-label");
    expect(screen.queryByRole("combobox", { name: "来源" })).toBeNull();
    expect(publishSource).toHaveBeenCalledWith("remote", "gitlab");
  });

  it("places unready remote settings action inside the info card and handles unknown provider", async () => {
    const user = userEvent.setup();
    const onOpenProjectSettings = vi.fn();
    getSettings.mockResolvedValueOnce(
      makeSettings({
        issueSourceMode: "remote",
        connection: {
          provider: "github",
          hostUrl: "https://github.com",
          repoPath: "acme/redwhisk",
          login: null,
          cliInstalled: false,
          cliAuthenticated: false,
          authStatus: "cli_missing",
          checkedAt: 1,
        },
      }),
    );
    const knownView = render(
      <PageHarness
        mode="create"
        onOpenProjectSettings={onOpenProjectSettings}
      />,
    );
    const card = screen.getByRole("region", { name: "Issue 信息" });
    const settingsBtn = await within(card).findByRole("button", {
      name: "项目设置",
    });
    expect(within(card).getByText("GitHub")).toBeInTheDocument();
    const unreadyMark = card.querySelector(".issue-source-mark");
    expect(unreadyMark).toHaveAttribute("data-kind", "github");
    expect(unreadyMark).toHaveAttribute("aria-hidden", "true");
    expect(unreadyMark).not.toHaveAttribute("role");
    expect(unreadyMark).not.toHaveAttribute("aria-label");
    expect(screen.getByRole("button", { name: "创建 Issue" })).toBeDisabled();
    await user.click(settingsBtn);
    expect(onOpenProjectSettings).toHaveBeenCalledOnce();
    knownView.unmount();

    getSettings.mockResolvedValueOnce(
      makeSettings({
        issueSourceMode: "remote",
        connection: {
          provider: null,
          hostUrl: null,
          repoPath: null,
          login: null,
          cliInstalled: false,
          cliAuthenticated: false,
          authStatus: "unknown",
          checkedAt: 1,
        },
      }),
    );
    render(<PageHarness mode="create" />);
    const unknownCard = screen.getByRole("region", { name: "Issue 信息" });
    expect(
      await within(unknownCard).findByRole("button", { name: "项目设置" }),
    ).toBeInTheDocument();
    expect(unknownCard.querySelector(".issue-source-mark")).toBeNull();
    expect(screen.getByRole("button", { name: "创建 Issue" })).toBeDisabled();
  });

  it("renders decorative marks on mixed combobox trigger and portal items", async () => {
    const user = userEvent.setup();
    getSettings.mockResolvedValue(
      makeSettings({ issueCreateSource: "remote" }),
    );
    render(<PageHarness mode="create" />);
    const trigger = await screen.findByRole("combobox", { name: "来源" });
    expect(trigger).toHaveClass("issue-info-select__trigger");
    const triggerMark = trigger.querySelector(".issue-source-mark");
    expect(triggerMark).toHaveAttribute("data-kind", "github");
    expect(triggerMark).toHaveAttribute("aria-hidden", "true");
    expect(triggerMark).not.toHaveAttribute("role");
    expect(publishSource).toHaveBeenCalledWith("remote", "github");

    await openShadcnSelect(user, screen, "来源");
    const localOption = await screen.findByRole("option", { name: "本地" });
    const githubOption = screen.getByRole("option", { name: "GitHub" });
    expect(localOption).toHaveClass("issue-info-select__item");
    expect(githubOption).toHaveClass("issue-info-select__item");
    expect(localOption.querySelector(".issue-source-mark")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    expect(githubOption.querySelector(".issue-source-mark")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
  });

  it("projects edit mode heading mark, readonly source labels, and current stage badge", () => {
    const cases: Array<{
      issue: IssueRecord;
      expectedSource: string;
      expectedKind: string;
      expectedHeading: string;
      expectedStage: string;
    }> = [
      {
        issue: makeIssueBoardRecord({
          id: 1,
          number: 42,
          source: "local",
          provider: null,
          externalNumber: 99,
          status: "backlog",
          title: "Local bug",
        }),
        expectedSource: "本地",
        expectedKind: "local",
        expectedHeading: "#42 · Local bug",
        expectedStage: "待办",
      },
      {
        issue: makeIssueBoardRecord({
          id: 2,
          number: 5,
          source: "remote",
          provider: "github",
          externalNumber: 108,
          status: "planning",
          title: "GH issue",
        }),
        expectedSource: "GitHub #108",
        expectedKind: "github",
        expectedHeading: "#108 · GH issue",
        expectedStage: "待规划",
      },
      {
        issue: makeIssueBoardRecord({
          id: 3,
          number: 6,
          source: "remote",
          provider: "gitlab",
          externalNumber: 24,
          status: "running",
          title: "GL issue",
        }),
        expectedSource: "GitLab #24",
        expectedKind: "gitlab",
        expectedHeading: "#24 · GL issue",
        expectedStage: "进行中",
      },
      {
        issue: makeIssueBoardRecord({
          id: 4,
          number: 7,
          source: "remote",
          provider: "multica",
          externalNumber: 7,
          status: "review",
          title: "Multica issue",
        }),
        expectedSource: "Multica MUL-7",
        expectedKind: "multica",
        expectedHeading: "MUL-7 · Multica issue",
        expectedStage: "待验收",
      },
      {
        issue: makeIssueBoardRecord({
          id: 5,
          number: 9,
          source: "remote",
          provider: "github",
          externalNumber: null,
          status: "blocked",
          title: "Unnumbered GH",
        }),
        expectedSource: "GitHub",
        expectedKind: "github",
        expectedHeading: "#9 · Unnumbered GH",
        expectedStage: "已阻塞",
      },
    ];

    for (const item of cases) {
      const view = render(
        <PageHarness
          mode="edit"
          projectName="AlphaRepo"
          selectedIssue={item.issue}
        />,
      );
      const header = view.container.querySelector(
        "header.issue-surface-header",
      )!;
      expect(header).not.toHaveTextContent("AlphaRepo");
      expect(header).toHaveTextContent(item.expectedHeading);
      const headingMark = header.querySelector(".issue-source-mark");
      expect(headingMark).toHaveAttribute("data-kind", item.expectedKind);
      expect(headingMark).toHaveAttribute("role", "img");

      const card = screen.getByRole("region", { name: "Issue 信息" });
      expect(
        Array.from(card.querySelectorAll(".issue-info-card__label")).map(
          (node) => node.textContent,
        ),
      ).toEqual(["项目", "来源", "当前阶段", "标签"]);
      const sourceNode = card.querySelector(
        ".issue-info-card__source-readonly",
      )!;
      expect(sourceNode.textContent).toBe(item.expectedSource);
      expect(sourceNode.querySelector(".issue-source-mark")).toHaveAttribute(
        "aria-hidden",
        "true",
      );
      const stageBadge = card.querySelector(".issue-info-card__stage-badge")!;
      expect(stageBadge).toHaveTextContent(item.expectedStage);
      expect(
        stageBadge.querySelector(
          `.issue-list-row__stage-dot--${item.issue.status}`,
        ),
      ).toBeInTheDocument();
      expect(screen.queryByRole("combobox", { name: "初始阶段" })).toBeNull();
      expect(screen.queryByRole("button", { name: "打开状态选项" })).toBeNull();
      view.unmount();
    }

    const nullView = render(
      <PageHarness mode="edit" projectName="AlphaRepo" selectedIssue={null} />,
    );
    const header = nullView.container.querySelector(
      "header.issue-surface-header",
    )!;
    expect(header.querySelector(".issue-source-mark")).toBeNull();
    expect(header).toHaveTextContent("编辑 Issue");
    const nullCard = screen.getByRole("region", { name: "Issue 信息" });
    expect(
      Array.from(nullCard.querySelectorAll(".issue-info-card__label")).map(
        (node) => node.textContent,
      ),
    ).toEqual(["项目", "标签"]);
    nullView.unmount();

    render(
      <I18nProvider fixedLocale="zh">
        <IssueEditableInfoCard
          availableLabels={[]}
          enablePlanningStage
          initialStatus="backlog"
          isLoadingLabels={false}
          isSaving={false}
          labelIds={[]}
          labelsErrorMessage={null}
          mode="create"
          projectId={7}
          selectedIssue={cases[1].issue}
          sourceControl={null}
          onInitialStatusChange={vi.fn()}
          onLabelsChange={vi.fn()}
          onOpenProjectLabelsSettings={vi.fn()}
        />
      </I18nProvider>,
    );
    const staleCreateCard = screen.getByRole("region", { name: "Issue 信息" });
    expect(
      Array.from(
        staleCreateCard.querySelectorAll(".issue-info-card__label"),
      ).map((node) => node.textContent),
    ).toEqual(["项目", "初始阶段", "标签"]);
    expect(
      staleCreateCard.querySelector(".issue-info-card__source-readonly"),
    ).toBeNull();
  });

  it("opens label menu downward with .issue-label-picker__menu--side and fires edit/add actions", async () => {
    const user = userEvent.setup();
    const onOpenLabels = vi.fn();
    const onFormChange = vi.fn();

    const emptyView = render(
      <PageHarness
        availableLabels={[]}
        mode="create"
        onOpenProjectLabelsSettings={onOpenLabels}
      />,
    );
    const card = screen.getByRole("region", { name: "Issue 信息" });
    await user.click(within(card).getByRole("button", { name: "添加标签" }));
    const emptyMenu = screen.getByRole("listbox");
    expect(emptyMenu).toHaveClass("issue-label-picker__menu--side");
    await user.click(
      within(emptyMenu).getByRole("button", { name: "添加标签" }),
    );
    expect(onOpenLabels).toHaveBeenCalledTimes(1);
    emptyView.unmount();

    onOpenLabels.mockClear();
    render(
      <PageHarness
        availableLabels={[SAMPLE_LABEL]}
        form={{
          title: "",
          description: "",
          attachments: [],
          labelIds: [SAMPLE_LABEL.id],
        }}
        mode="create"
        onFormChange={onFormChange}
        onOpenProjectLabelsSettings={onOpenLabels}
      />,
    );
    const filledCard = screen.getByRole("region", { name: "Issue 信息" });
    expect(within(filledCard).getByText("Bug")).toBeInTheDocument();
    await user.click(
      within(filledCard).getByRole("button", { name: "添加标签" }),
    );
    const menu = screen.getByRole("listbox");
    expect(menu).toHaveClass("issue-label-picker__menu--side");
    await user.click(within(menu).getByRole("button", { name: "编辑标签" }));
    expect(onOpenLabels).toHaveBeenCalledTimes(1);
  });
});
