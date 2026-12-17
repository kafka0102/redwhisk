import { StrictMode } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import { EMPTY_FORM } from "./issue-activity-types";
import {
  getIssueWorktreeStatus,
  getProjectGitBranches,
  listIssues,
  updateIssue,
  type IssueRecord,
} from "./issue-commands";
import { hostAttachmentSession } from "./issue-form/host-attachment-session";
import { INITIAL_LANE_LOAD_STATE } from "./issue-lane-helpers";
import { readInitialIssuePageState } from "./issue-page-restore";
import { IssuesActivity } from "./issues-activity";
import {
  issuePageStateCache,
  resetIssuePageStateCacheForTests,
  shouldApplyIssueCreateRequest,
} from "./issues-activity-cache";
import { IssuesKanban } from "./issues-kanban";

const crossFeatureMocks = vi.hoisted(() => ({
  getProjectIssueSourceSettings: vi.fn(),
  listAgentProfiles: vi.fn(),
  listProjectLabels: vi.fn(),
  listSavedAgentSkills: vi.fn(),
  listAgentSessions: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}));
vi.mock("./issue-form/issue-description-editor", () => ({
  IssueDescriptionEditor: ({
    ariaLabel,
    onChange,
    placeholder,
    value,
  }: {
    ariaLabel: string;
    onChange: (value: string) => void;
    placeholder: string;
    value: string;
  }) => (
    <textarea
      aria-label={ariaLabel}
      placeholder={placeholder}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}));
vi.mock("./issue-commands", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./issue-commands")>();
  return {
    ...actual,
    getIssueWorktreeStatus: vi.fn(),
    getProjectGitBranches: vi.fn(),
    listIssues: vi.fn(),
    updateIssue: vi.fn(),
  };
});
vi.mock("../settings/issue-source-commands", () => ({
  getProjectIssueSourceSettings:
    crossFeatureMocks.getProjectIssueSourceSettings,
}));
vi.mock("../settings/settings-commands", () => ({
  listAgentProfiles: crossFeatureMocks.listAgentProfiles,
  listProjectLabels: crossFeatureMocks.listProjectLabels,
  listSavedAgentSkills: crossFeatureMocks.listSavedAgentSkills,
}));
vi.mock("../agents/agent-session-commands", () => ({
  listAgentSessions: crossFeatureMocks.listAgentSessions,
}));

function makeIssue(overrides: Partial<IssueRecord> = {}): IssueRecord {
  return {
    id: 101,
    number: 42,
    projectId: 1,
    title: "可启动测试任务",
    description: "",
    attachments: [],
    labels: [],
    status: "backlog",
    linkedSessionId: null,
    linkedSessionStatus: null,
    linkedSessionAttention: null,
    linkedSessionLogPath: null,
    linkedSessionLatestOutput: null,
    linkedSessionAgentProfileId: null,
    linkedSessionDisplayMode: null,
    linkedSessionProviderSessionId: null,
    linkedSessionAgentType: null,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    statusChangedAt: 1_700_000_000_000,
    parentIssueId: null,
    stage: 0,
    ...overrides,
  };
}

describe("IssuesKanban renderIssueProjectBadge 与 IssuesActivity 打开意图", () => {
  beforeAll(async () => {
    // 预热 React.lazy 动态 chunk，避免全量并行测试下首次进入新建/详情页突破 waitFor 默认 1s 超时。
    await import("./issue-detail/issue-editable-page");
    await import("./issue-detail/issue-read-only-page");
  });

  beforeEach(() => {
    vi.clearAllMocks();
    resetIssuePageStateCacheForTests();
    crossFeatureMocks.getProjectIssueSourceSettings.mockResolvedValue({
      issueSourceMode: "local",
      connection: {
        provider: null,
        owner: "",
        repo: "",
        tokenConfigured: false,
      },
      autoSyncEnabled: false,
      syncIntervalMinutes: 15,
      lastSyncedAt: null,
      lastSyncError: null,
    });
    vi.mocked(getProjectGitBranches).mockResolvedValue({
      currentBranch: "main",
      localBranches: ["main"],
    });
    vi.mocked(getIssueWorktreeStatus).mockResolvedValue({
      exists: false,
      branchName: null,
      worktreePath: null,
      isDirty: false,
    } as never);
    crossFeatureMocks.listAgentProfiles.mockResolvedValue({
      profiles: [
        {
          id: 1,
          name: "Codex",
          agentType: "codex",
          command: "codex",
          args: [],
          env: {},
          displayMode: "json",
          isDefault: true,
          isBuiltin: true,
          isAvailable: true,
        },
      ],
    });
    crossFeatureMocks.listProjectLabels.mockResolvedValue({ labels: [] });
    crossFeatureMocks.listSavedAgentSkills.mockResolvedValue({ skills: [] });
    crossFeatureMocks.listAgentSessions.mockResolvedValue({ sessions: [] });
    vi.mocked(listIssues).mockResolvedValue({
      issues: [makeIssue({ source: "local" } as Partial<IssueRecord>)],
      statusTotals: {
        planning: 0,
        backlog: 1,
        running: 0,
        review: 0,
        blocked: 0,
        completed: 0,
        cancelled: 0,
      },
    });
    vi.mocked(updateIssue).mockResolvedValue(
      makeIssue({ source: "local" } as Partial<IssueRecord>),
    );
  });

  it("IssuesKanban 传入 renderIssueProjectBadge 时应渲染项目标识，省略时保持默认无项目标识", () => {
    const sample = makeIssue();
    const cardRefs = { current: new Map<number, HTMLButtonElement>() };

    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <IssuesKanban
          isLoading={false}
          lanes={[
            {
              status: "backlog",
              label: "待办",
              issues: [sample],
              total: 1,
            },
          ]}
          selectedIssueId={null}
          cardRefs={cardRefs}
          laneLoadState={INITIAL_LANE_LOAD_STATE}
          onOpenIssue={vi.fn()}
          onRunIssue={vi.fn()}
          canRunIssue={() => true}
          toDescriptionExcerpt={() => ""}
          onLoadMore={vi.fn()}
          renderIssueProjectBadge={(issue) => (
            <span data-testid={`project-badge-${issue.id}`}>Alpha</span>
          )}
        />
      </I18nProvider>,
    );
    expect(screen.getByTestId("project-badge-101")).toHaveTextContent("Alpha");

    rerender(
      <I18nProvider initialLocale="zh">
        <IssuesKanban
          isLoading={false}
          lanes={[
            {
              status: "backlog",
              label: "待办",
              issues: [sample],
              total: 1,
            },
          ]}
          selectedIssueId={null}
          cardRefs={cardRefs}
          laneLoadState={INITIAL_LANE_LOAD_STATE}
          onOpenIssue={vi.fn()}
          onRunIssue={vi.fn()}
          canRunIssue={() => true}
          toDescriptionExcerpt={() => ""}
          onLoadMore={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.queryByTestId("project-badge-101")).not.toBeInTheDocument();
  });

  it("AC-1: 全局卡片第一行仅含项目徽标，不含来源图标与 #ID", () => {
    const sample = makeIssue();
    const cardRefs = { current: new Map<number, HTMLButtonElement>() };

    const { container } = render(
      <I18nProvider initialLocale="zh">
        <IssuesKanban
          isLoading={false}
          lanes={[
            {
              status: "backlog",
              label: "待办",
              issues: [sample],
              total: 1,
            },
          ]}
          selectedIssueId={null}
          cardRefs={cardRefs}
          laneLoadState={INITIAL_LANE_LOAD_STATE}
          onOpenIssue={vi.fn()}
          onRunIssue={vi.fn()}
          canRunIssue={() => true}
          toDescriptionExcerpt={() => ""}
          onLoadMore={vi.fn()}
          renderIssueProjectBadge={(issue) => (
            <span data-testid={`project-badge-${issue.id}`}>Alpha</span>
          )}
        />
      </I18nProvider>,
    );

    const metaRow = container.querySelector(".issue-card__meta-row");
    expect(metaRow).not.toBeNull();
    const idLine = metaRow?.querySelector(":scope > .issue-card__id-line");
    expect(idLine).not.toBeNull();
    const projectBadge = idLine?.querySelector(
      '[data-testid="project-badge-101"]',
    );
    expect(projectBadge).toHaveTextContent("Alpha");
    expect(idLine?.children).toHaveLength(1);
    expect(idLine?.children[0]).toBe(projectBadge);
    expect(idLine?.querySelector(".issue-source-mark")).toBeNull();
    expect(idLine?.querySelector(".issue-card__id")).toBeNull();
    expect(metaRow?.querySelector(".issue-source-mark")).toBeNull();
    expect(metaRow?.querySelector(".issue-card__id")).toBeNull();
  });

  it("AC-2: 全局卡片主体首行将来源图标与 #ID 放在标题左侧，并关联 aria-describedby", () => {
    const sample = makeIssue();
    const cardRefs = { current: new Map<number, HTMLButtonElement>() };

    const { container } = render(
      <I18nProvider initialLocale="zh">
        <IssuesKanban
          isLoading={false}
          lanes={[
            {
              status: "backlog",
              label: "待办",
              issues: [sample],
              total: 1,
            },
          ]}
          selectedIssueId={null}
          cardRefs={cardRefs}
          laneLoadState={INITIAL_LANE_LOAD_STATE}
          onOpenIssue={vi.fn()}
          onRunIssue={vi.fn()}
          canRunIssue={() => true}
          toDescriptionExcerpt={() => ""}
          onLoadMore={vi.fn()}
          renderIssueProjectBadge={(issue) => (
            <span data-testid={`project-badge-${issue.id}`}>Alpha</span>
          )}
        />
      </I18nProvider>,
    );

    const body = container.querySelector(".issue-card__body");
    const titleRow = body?.firstElementChild ?? null;
    expect(titleRow).not.toBeNull();
    expect(titleRow).toHaveClass("issue-card__title-row");

    const identity = titleRow?.querySelector(
      ":scope > .issue-card__title-identity",
    );
    const title = titleRow?.querySelector(":scope > .issue-card__title");
    expect(identity).not.toBeNull();
    expect(identity).toHaveAttribute("id", "issue-card-identity-101");
    expect(identity?.querySelector(".issue-source-mark")).not.toBeNull();
    expect(identity?.querySelector(".issue-card__id")).toHaveTextContent("#42");
    expect(title).toHaveTextContent("可启动测试任务");
    expect(titleRow?.children[0]).toBe(identity);
    expect(titleRow?.children[1]).toBe(title);

    const hitButton = screen.getByRole("button", { name: "可启动测试任务" });
    const describedByIds = (
      hitButton.getAttribute("aria-describedby") ?? ""
    ).split(/\s+/);
    expect(describedByIds).toContain("issue-card-meta-101");
    expect(describedByIds).toContain("issue-card-identity-101");
  });

  it("AC-3: 省略 renderIssueProjectBadge 时保持单项目原布局且 aria-describedby 不含 identity", () => {
    const sample = makeIssue();
    const cardRefs = { current: new Map<number, HTMLButtonElement>() };

    const { container } = render(
      <I18nProvider initialLocale="zh">
        <IssuesKanban
          isLoading={false}
          lanes={[
            {
              status: "backlog",
              label: "待办",
              issues: [sample],
              total: 1,
            },
          ]}
          selectedIssueId={null}
          cardRefs={cardRefs}
          laneLoadState={INITIAL_LANE_LOAD_STATE}
          onOpenIssue={vi.fn()}
          onRunIssue={vi.fn()}
          canRunIssue={() => true}
          toDescriptionExcerpt={() => ""}
          onLoadMore={vi.fn()}
        />
      </I18nProvider>,
    );

    const idLine = container.querySelector(
      ".issue-card__meta-row > .issue-card__id-line",
    );
    expect(idLine?.querySelector(".issue-source-mark")).not.toBeNull();
    expect(idLine?.querySelector(".issue-card__id")).toHaveTextContent("#42");
    expect(container.querySelector(".issue-card__title-row")).toBeNull();
    expect(container.querySelector(".issue-card__title-identity")).toBeNull();
    expect(
      container.querySelector(".issue-card__body > .issue-card__title"),
    ).toHaveTextContent("可启动测试任务");

    const hitButton = screen.getByRole("button", { name: "可启动测试任务" });
    const describedByIds = (
      hitButton.getAttribute("aria-describedby") ?? ""
    ).split(/\s+/);
    expect(describedByIds).toContain("issue-card-meta-101");
    expect(describedByIds).not.toContain("issue-card-identity-101");
  });

  it("AC-4: 传入 renderIssueProjectBadge 但返回 null 时回落单项目原布局且无标题行", () => {
    const sample = makeIssue();
    const cardRefs = { current: new Map<number, HTMLButtonElement>() };

    const { container } = render(
      <I18nProvider initialLocale="zh">
        <IssuesKanban
          isLoading={false}
          lanes={[
            {
              status: "backlog",
              label: "待办",
              issues: [sample],
              total: 1,
            },
          ]}
          selectedIssueId={null}
          cardRefs={cardRefs}
          laneLoadState={INITIAL_LANE_LOAD_STATE}
          onOpenIssue={vi.fn()}
          onRunIssue={vi.fn()}
          canRunIssue={() => true}
          toDescriptionExcerpt={() => ""}
          onLoadMore={vi.fn()}
          renderIssueProjectBadge={() => null}
        />
      </I18nProvider>,
    );

    const idLine = container.querySelector(
      ".issue-card__meta-row > .issue-card__id-line",
    );
    expect(idLine?.querySelector(".issue-source-mark")).not.toBeNull();
    expect(idLine?.querySelector(".issue-card__id")).toHaveTextContent("#42");
    expect(container.querySelector(".issue-card__title-row")).toBeNull();
    expect(container.querySelector(".issue-card__title-identity")).toBeNull();
    expect(
      container.querySelector(".issue-card__body > .issue-card__title"),
    ).toHaveTextContent("可启动测试任务");

    const hitButton = screen.getByRole("button", { name: "可启动测试任务" });
    const describedByIds = (
      hitButton.getAttribute("aria-describedby") ?? ""
    ).split(/\s+/);
    expect(describedByIds).toContain("issue-card-meta-101");
    expect(describedByIds).not.toContain("issue-card-identity-101");
  });

  it("IssuesActivity 省略 createRequestToken 时不打开新建页；收到新 token 才打开且未变化不重复打开", async () => {
    const user = userEvent.setup();
    const { container, rerender } = render(
      <I18nProvider initialLocale="zh">
        <IssuesActivity projectId={1} />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("可启动测试任务")).toBeInTheDocument();
    });
    expect(container.querySelector('input[name="title"]')).toBeNull();

    // 变为非空 token 1 -> 自动打开新建页面
    rerender(
      <I18nProvider initialLocale="zh">
        <IssuesActivity projectId={1} createRequestToken={1} />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(
        container.querySelector('input[name="title"]'),
      ).toBeInTheDocument();
    });

    // 关闭新建页面回到看板，保持相同 token=1 重渲染不再次触发
    await user.click(screen.getByRole("button", { name: "返回" }));
    await waitFor(() => {
      expect(container.querySelector('input[name="title"]')).toBeNull();
    });

    rerender(
      <I18nProvider initialLocale="zh">
        <IssuesActivity projectId={1} createRequestToken={1} />
      </I18nProvider>,
    );
    expect(container.querySelector('input[name="title"]')).toBeNull();

    // token 递增为 2 -> 再次打开新建页面
    rerender(
      <I18nProvider initialLocale="zh">
        <IssuesActivity projectId={1} createRequestToken={2} />
      </I18nProvider>,
    );
    await waitFor(() => {
      expect(
        container.querySelector('input[name="title"]'),
      ).toBeInTheDocument();
    });
  });

  it("IssuesActivity 收到 intent: run 时对可启动 Issue 直接弹出启动对话框，不打开详情编辑页", async () => {
    const { container } = render(
      <I18nProvider initialLocale="zh">
        <IssuesActivity
          projectId={1}
          requestedIssue={{ issueId: 101, intent: "run" }}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });
    expect(container.querySelector('input[name="title"]')).toBeNull();
  });

  it("IssuesActivity 收到 intent: run 但 Issue 不可启动时回落打开详情页", async () => {
    vi.mocked(listIssues).mockResolvedValueOnce({
      issues: [makeIssue({ id: 202, status: "running", linkedSessionId: 55 })],
      statusTotals: {
        planning: 0,
        backlog: 0,
        running: 1,
        review: 0,
        blocked: 0,
        completed: 0,
        cancelled: 0,
      },
    });

    render(
      <I18nProvider initialLocale="zh">
        <IssuesActivity
          projectId={1}
          requestedIssue={{ issueId: 202, intent: "run" }}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: /可启动测试任务/ }),
      ).toBeInTheDocument();
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("IssuesActivity 省略 intent 时打开详情页而不弹启动对话框", async () => {
    render(
      <I18nProvider initialLocale="zh">
        <IssuesActivity projectId={1} requestedIssue={{ issueId: 101 }} />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: /可启动测试任务/ }),
      ).toBeInTheDocument();
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("同一 createRequestToken 重挂载保留新建草稿", async () => {
    const user = userEvent.setup();
    const firstRender = render(
      <I18nProvider initialLocale="zh">
        <IssuesActivity projectId={1} createRequestToken={10} />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(
        firstRender.container.querySelector('input[name="title"]'),
      ).toBeInTheDocument();
    });

    await user.type(
      firstRender.container.querySelector(
        'input[name="title"]',
      ) as HTMLInputElement,
      "未提交标题",
    );
    await user.type(screen.getByLabelText("描述"), "未提交描述");

    expect(
      firstRender.container.querySelector('input[name="title"]'),
    ).toHaveValue("未提交标题");
    expect(screen.getByLabelText("描述")).toHaveValue("未提交描述");

    firstRender.unmount();

    const remounted = render(
      <I18nProvider initialLocale="zh">
        <IssuesActivity projectId={1} createRequestToken={10} />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(
        remounted.container.querySelector('input[name="title"]'),
      ).toBeInTheDocument();
    });

    expect(
      remounted.container.querySelector('input[name="title"]'),
    ).toHaveValue("未提交标题");
    expect(screen.getByLabelText("描述")).toHaveValue("未提交描述");
  });

  it("readInitialIssuePageState 省略或传入 null createRequestToken 时不触发 create", () => {
    const omitted = readInitialIssuePageState({
      projectId: 1,
      requestedIssue: null,
      legacyRequestedIssueId: null,
    });
    expect(omitted.dialogMode).toBeNull();
    expect(omitted.form).toEqual(EMPTY_FORM);
    expect(omitted.selectedIssueId).toBeNull();
    expect(omitted.previousSelectedIssueId).toBeNull();

    const explicitNull = readInitialIssuePageState({
      projectId: 1,
      requestedIssue: null,
      legacyRequestedIssueId: null,
      createRequestToken: null,
    });
    expect(explicitNull.dialogMode).toBeNull();
    expect(explicitNull.form).toEqual(EMPTY_FORM);
  });

  it("readInitialIssuePageState 在 applyOpenRequest 为真时不走 applyCreateRequest", () => {
    const state = readInitialIssuePageState({
      projectId: 1,
      requestedIssue: { issueId: 101, intent: "run" },
      legacyRequestedIssueId: null,
      createRequestToken: 1,
    });

    expect(state.applyOpenRequest).toBe(true);
    expect(state.dialogMode).toBeNull();
    expect(state.selectedIssueId).toBe(101);
    expect(shouldApplyIssueCreateRequest(1, 1)).toBe(true);
  });

  it("readInitialIssuePageState 首次未消费 createRequestToken 进入新建态且不写 Map", () => {
    issuePageStateCache.set(1, {
      dialogMode: "edit",
      form: { ...EMPTY_FORM, title: "旧编辑" },
      previousSelectedIssueId: null,
      selectedIssueId: 42,
      isReadOnlyEditRequested: false,
      issueSnapshot: null,
    });

    const state = readInitialIssuePageState({
      projectId: 1,
      requestedIssue: null,
      legacyRequestedIssueId: null,
      createRequestToken: 5,
    });

    expect(state).toMatchObject({
      dialogMode: "create",
      form: EMPTY_FORM,
      isReadOnlyEditRequested: false,
      issues: [],
      selectedIssueId: null,
      previousSelectedIssueId: 42,
    });
    expect(shouldApplyIssueCreateRequest(1, 5)).toBe(true);
  });

  it("新 createRequestToken 覆写旧缓存进入空新建页（含已挂载切换与重挂载）", async () => {
    const user = userEvent.setup();
    const { container, rerender, unmount } = render(
      <I18nProvider initialLocale="zh">
        <IssuesActivity projectId={1} createRequestToken={10} />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(
        container.querySelector('input[name="title"]'),
      ).toBeInTheDocument();
    });

    await user.type(
      container.querySelector('input[name="title"]') as HTMLInputElement,
      "旧新建草稿",
    );
    await user.type(screen.getByLabelText("描述"), "旧新建正文");

    // 已挂载时递增 token -> 覆写为空新建页
    rerender(
      <I18nProvider initialLocale="zh">
        <IssuesActivity projectId={1} createRequestToken={11} />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(container.querySelector('input[name="title"]')).toHaveValue("");
    });
    expect(screen.getByLabelText("描述")).toHaveValue("");

    await user.type(
      container.querySelector('input[name="title"]') as HTMLInputElement,
      "第二次草稿",
    );
    unmount();

    // 卸载后以全新 token=12 重挂载 -> 覆写旧缓存为空新建页
    const remounted = render(
      <I18nProvider initialLocale="zh">
        <IssuesActivity projectId={1} createRequestToken={12} />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(
        remounted.container.querySelector('input[name="title"]'),
      ).toHaveValue("");
    });
    expect(screen.getByLabelText("描述")).toHaveValue("");
  });

  it("不同 projectId 传入相同 createRequestToken 互不阻塞", async () => {
    const user = userEvent.setup();
    const projectOne = render(
      <I18nProvider initialLocale="zh">
        <IssuesActivity projectId={1} createRequestToken={7} />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(
        projectOne.container.querySelector('input[name="title"]'),
      ).toBeInTheDocument();
    });
    await user.type(
      projectOne.container.querySelector(
        'input[name="title"]',
      ) as HTMLInputElement,
      "项目一草稿",
    );
    projectOne.unmount();

    // 项目 2 复用同一个 token=7，不受项目 1 已消费影响
    const projectTwo = render(
      <I18nProvider initialLocale="zh">
        <IssuesActivity projectId={2} createRequestToken={7} />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(
        projectTwo.container.querySelector('input[name="title"]'),
      ).toHaveValue("");
    });
    projectTwo.unmount();

    const remountProjectOne = render(
      <I18nProvider initialLocale="zh">
        <IssuesActivity projectId={1} createRequestToken={7} />
      </I18nProvider>,
    );
    await waitFor(() => {
      expect(
        remountProjectOne.container.querySelector('input[name="title"]'),
      ).toHaveValue("项目一草稿");
    });
  });

  it("React.StrictMode 下首次挂载带 createRequestToken 异步 listIssues 返回后仍保持新建页", async () => {
    let resolveList!: (value: Awaited<ReturnType<typeof listIssues>>) => void;
    vi.mocked(listIssues).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveList = resolve;
        }),
    );

    const { container } = render(
      <StrictMode>
        <I18nProvider initialLocale="zh">
          <IssuesActivity projectId={1} createRequestToken={1} />
        </I18nProvider>
      </StrictMode>,
    );

    await waitFor(() => {
      expect(
        container.querySelector('input[name="title"]'),
      ).toBeInTheDocument();
    });

    resolveList({
      issues: [makeIssue()],
      statusTotals: {
        planning: 0,
        backlog: 1,
        running: 0,
        review: 0,
        blocked: 0,
        completed: 0,
        cancelled: 0,
      },
    });

    await waitFor(() => {
      expect(vi.mocked(listIssues)).toHaveBeenCalled();
    });
    expect(container.querySelector('input[name="title"]')).toBeInTheDocument();
  });

  it("省略 onReturnSignalExit 时保持既有 closeDialog 与脏表单/保存中保护语义", async () => {
    const user = userEvent.setup();
    const { container, rerender } = render(
      <I18nProvider initialLocale="zh">
        <IssuesActivity projectId={1} issuesReturnSignal={0} />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("可启动测试任务")).toBeInTheDocument();
    });

    // 看板态信号递增保持在看板
    rerender(
      <I18nProvider initialLocale="zh">
        <IssuesActivity projectId={1} issuesReturnSignal={1} />
      </I18nProvider>,
    );
    expect(screen.getByText("可启动测试任务")).toBeInTheDocument();

    // 进入新建页且有未保存改动 -> 信号递增不关闭
    await user.click(screen.getByRole("button", { name: "新建 Issue" }));
    await waitFor(() => {
      expect(
        container.querySelector('input[name="title"]'),
      ).toBeInTheDocument();
    });
    await user.type(
      container.querySelector('input[name="title"]') as HTMLInputElement,
      "未保存草稿",
    );
    rerender(
      <I18nProvider initialLocale="zh">
        <IssuesActivity projectId={1} issuesReturnSignal={2} />
      </I18nProvider>,
    );
    expect(container.querySelector('input[name="title"]')).toHaveValue(
      "未保存草稿",
    );

    // 清空改动使其 clean -> 信号递增走 closeDialog 回看板
    await user.clear(
      container.querySelector('input[name="title"]') as HTMLInputElement,
    );
    rerender(
      <I18nProvider initialLocale="zh">
        <IssuesActivity projectId={1} issuesReturnSignal={3} />
      </I18nProvider>,
    );
    await waitFor(() => {
      expect(container.querySelector('input[name="title"]')).toBeNull();
    });

    // 打开待办详情并切入编辑页（clean）保存中 -> 信号递增不关闭；保存完回到详情页
    await user.click(screen.getByRole("button", { name: "可启动测试任务" }));
    await user.click(await screen.findByRole("button", { name: "编辑" }));
    await waitFor(() => {
      expect(container.querySelector('input[name="title"]')).toHaveValue(
        "可启动测试任务",
      );
    });
    let resolveSave!: (issue: IssueRecord) => void;
    vi.mocked(updateIssue).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSave = resolve;
        }),
    );
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
    });
    rerender(
      <I18nProvider initialLocale="zh">
        <IssuesActivity projectId={1} issuesReturnSignal={4} />
      </I18nProvider>,
    );
    expect(container.querySelector('input[name="title"]')).toBeInTheDocument();
    resolveSave(makeIssue({ source: "local" } as Partial<IssueRecord>));
    await waitFor(() => {
      expect(container.querySelector('input[name="title"]')).toBeNull();
    });
  });

  it("省略 onReturnSignalExit 时只读详情、无改动编辑回看板且脏编辑保留", async () => {
    const user = userEvent.setup();
    const { container, rerender } = render(
      <I18nProvider initialLocale="zh">
        <IssuesActivity projectId={1} issuesReturnSignal={0} />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("可启动测试任务")).toBeInTheDocument();
    });

    // 无改动待办编辑页 -> 信号递增回看板
    await user.click(screen.getByRole("button", { name: "可启动测试任务" }));
    await user.click(await screen.findByRole("button", { name: "编辑" }));
    await waitFor(() => {
      expect(container.querySelector('input[name="title"]')).toHaveValue(
        "可启动测试任务",
      );
    });
    rerender(
      <I18nProvider initialLocale="zh">
        <IssuesActivity projectId={1} issuesReturnSignal={1} />
      </I18nProvider>,
    );
    await waitFor(() => {
      expect(container.querySelector('input[name="title"]')).toBeNull();
    });

    // 脏待办编辑页 -> 信号递增保留当前编辑页
    await user.click(screen.getByRole("button", { name: "可启动测试任务" }));
    await user.click(await screen.findByRole("button", { name: "编辑" }));
    await waitFor(() => {
      expect(container.querySelector('input[name="title"]')).toHaveValue(
        "可启动测试任务",
      );
    });
    await user.type(
      container.querySelector('input[name="title"]') as HTMLInputElement,
      "-未保存",
    );
    rerender(
      <I18nProvider initialLocale="zh">
        <IssuesActivity projectId={1} issuesReturnSignal={2} />
      </I18nProvider>,
    );
    expect(container.querySelector('input[name="title"]')).toHaveValue(
      "可启动测试任务-未保存",
    );

    // 只读详情页 -> 信号递增走 closeDialog 回看板
    vi.mocked(listIssues).mockResolvedValue({
      issues: [
        makeIssue({
          id: 202,
          title: "运行中任务",
          status: "running",
          linkedSessionId: 55,
          source: "local",
        } as Partial<IssueRecord>),
      ],
      statusTotals: {
        planning: 0,
        backlog: 0,
        running: 1,
        review: 0,
        blocked: 0,
        completed: 0,
        cancelled: 0,
      },
    });
    const readonlyRequestedIssue = { issueId: 202 };
    const readonlyView = render(
      <I18nProvider initialLocale="zh">
        <IssuesActivity
          projectId={2}
          requestedIssue={readonlyRequestedIssue}
          issuesReturnSignal={0}
        />
      </I18nProvider>,
    );
    await waitFor(() => {
      expect(
        readonlyView.container.querySelector(".issue-page--readonly"),
      ).toBeInTheDocument();
    });
    readonlyView.rerender(
      <I18nProvider initialLocale="zh">
        <IssuesActivity
          projectId={2}
          requestedIssue={readonlyRequestedIssue}
          issuesReturnSignal={1}
        />
      </I18nProvider>,
    );
    await waitFor(() => {
      expect(
        readonlyView.container.querySelector(".issue-page--readonly"),
      ).toBeNull();
    });
  });

  it("挂载时初始 issuesReturnSignal 大于 0 不触发 onReturnSignalExit", async () => {
    const onReturnSignalExit = vi.fn();
    render(
      <I18nProvider initialLocale="zh">
        <IssuesActivity
          projectId={1}
          issuesReturnSignal={3}
          onReturnSignalExit={onReturnSignalExit}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("可启动测试任务")).toBeInTheDocument();
    });
    expect(onReturnSignalExit).not.toHaveBeenCalled();
  });

  it("传入 onReturnSignalExit 且 isSaving 为真时不退出（即使表单未改动）", async () => {
    const user = userEvent.setup();
    const onReturnSignalExit = vi.fn();
    const requestedIssue = { issueId: 101 };
    let resolveSave!: (issue: IssueRecord) => void;
    vi.mocked(updateIssue).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSave = resolve;
        }),
    );

    const { container, rerender } = render(
      <I18nProvider initialLocale="zh">
        <IssuesActivity
          projectId={1}
          requestedIssue={requestedIssue}
          issuesReturnSignal={0}
          onReturnSignalExit={onReturnSignalExit}
        />
      </I18nProvider>,
    );

    const detail = await screen.findByRole("region", { name: "Issue 详情" });
    await within(detail).findByRole("heading", { name: /可启动测试任务/ });
    await user.click(within(detail).getByRole("button", { name: "编辑" }));
    await waitFor(() => {
      expect(container.querySelector('input[name="title"]')).toHaveValue(
        "可启动测试任务",
      );
    });

    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
    });

    rerender(
      <I18nProvider initialLocale="zh">
        <IssuesActivity
          projectId={1}
          requestedIssue={requestedIssue}
          issuesReturnSignal={1}
          onReturnSignalExit={onReturnSignalExit}
        />
      </I18nProvider>,
    );

    expect(onReturnSignalExit).not.toHaveBeenCalled();
    expect(container.querySelector('input[name="title"]')).toBeInTheDocument();

    resolveSave(makeIssue({ source: "local" } as Partial<IssueRecord>));
    await waitFor(() => {
      expect(container.querySelector('input[name="title"]')).toBeNull();
    });
  });

  it("传入 onReturnSignalExit 且新建页有未保存改动时不退出", async () => {
    const user = userEvent.setup();
    const onReturnSignalExit = vi.fn();
    const { container, rerender } = render(
      <I18nProvider initialLocale="zh">
        <IssuesActivity
          projectId={1}
          createRequestToken={1}
          issuesReturnSignal={0}
          onReturnSignalExit={onReturnSignalExit}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(
        container.querySelector('input[name="title"]'),
      ).toBeInTheDocument();
    });

    await user.type(
      container.querySelector('input[name="title"]') as HTMLInputElement,
      "脏新建草稿",
    );

    rerender(
      <I18nProvider initialLocale="zh">
        <IssuesActivity
          projectId={1}
          createRequestToken={1}
          issuesReturnSignal={1}
          onReturnSignalExit={onReturnSignalExit}
        />
      </I18nProvider>,
    );

    expect(onReturnSignalExit).not.toHaveBeenCalled();
    expect(container.querySelector('input[name="title"]')).toHaveValue(
      "脏新建草稿",
    );
  });

  it("传入 onReturnSignalExit 且待办编辑页有未保存改动时不退出", async () => {
    const user = userEvent.setup();
    const onReturnSignalExit = vi.fn();
    const requestedIssue = { issueId: 101 };
    const { container, rerender } = render(
      <I18nProvider initialLocale="zh">
        <IssuesActivity
          projectId={1}
          requestedIssue={requestedIssue}
          issuesReturnSignal={0}
          onReturnSignalExit={onReturnSignalExit}
        />
      </I18nProvider>,
    );

    const detail = await screen.findByRole("region", { name: "Issue 详情" });
    await within(detail).findByRole("heading", { name: /可启动测试任务/ });
    await user.click(within(detail).getByRole("button", { name: "编辑" }));
    await waitFor(() => {
      expect(container.querySelector('input[name="title"]')).toHaveValue(
        "可启动测试任务",
      );
    });

    await user.type(
      container.querySelector('input[name="title"]') as HTMLInputElement,
      "-未保存",
    );

    rerender(
      <I18nProvider initialLocale="zh">
        <IssuesActivity
          projectId={1}
          requestedIssue={requestedIssue}
          issuesReturnSignal={1}
          onReturnSignalExit={onReturnSignalExit}
        />
      </I18nProvider>,
    );

    expect(onReturnSignalExit).not.toHaveBeenCalled();
    expect(container.querySelector('input[name="title"]')).toHaveValue(
      "可启动测试任务-未保存",
    );
  });

  it("传入 onReturnSignalExit 且从只读页点编辑有未保存改动时不退出", async () => {
    const user = userEvent.setup();
    const onReturnSignalExit = vi.fn();
    const requestedIssue = { issueId: 202 };
    vi.mocked(listIssues).mockResolvedValue({
      issues: [
        makeIssue({
          id: 202,
          title: "运行中任务",
          status: "running",
          linkedSessionId: 55,
          source: "local",
        } as Partial<IssueRecord>),
      ],
      statusTotals: {
        planning: 0,
        backlog: 0,
        running: 1,
        review: 0,
        blocked: 0,
        completed: 0,
        cancelled: 0,
      },
    });

    const { container, rerender } = render(
      <I18nProvider initialLocale="zh">
        <IssuesActivity
          projectId={1}
          requestedIssue={requestedIssue}
          issuesReturnSignal={0}
          onReturnSignalExit={onReturnSignalExit}
        />
      </I18nProvider>,
    );

    const detail = await screen.findByRole("region", { name: "Issue 详情" });
    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: /运行中任务/ }),
      ).toBeInTheDocument();
    });

    await user.click(
      detail.querySelector(
        'button[aria-label="更多 issue 操作"]',
      ) as HTMLButtonElement,
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "编辑 Issue" }),
    );

    await waitFor(() => {
      expect(container.querySelector('input[name="title"]')).toHaveValue(
        "运行中任务",
      );
    });

    await user.type(
      container.querySelector('input[name="title"]') as HTMLInputElement,
      "-已编辑",
    );

    rerender(
      <I18nProvider initialLocale="zh">
        <IssuesActivity
          projectId={1}
          requestedIssue={requestedIssue}
          issuesReturnSignal={1}
          onReturnSignalExit={onReturnSignalExit}
        />
      </I18nProvider>,
    );

    expect(onReturnSignalExit).not.toHaveBeenCalled();
    expect(container.querySelector('input[name="title"]')).toHaveValue(
      "运行中任务-已编辑",
    );
  });

  it("传入 onReturnSignalExit 且无改动新建页触发信号应取消宿主附件会话、清缓存并退出", async () => {
    const cancelSpy = vi.spyOn(hostAttachmentSession(), "cancel");
    try {
      const onReturnSignalExit = vi.fn();
      const { container, rerender } = render(
        <I18nProvider initialLocale="zh">
          <IssuesActivity
            projectId={1}
            createRequestToken={1}
            issuesReturnSignal={0}
            onReturnSignalExit={onReturnSignalExit}
          />
        </I18nProvider>,
      );

      await waitFor(() => {
        expect(
          container.querySelector('input[name="title"]'),
        ).toBeInTheDocument();
      });
      expect(issuePageStateCache.has(1)).toBe(true);
      cancelSpy.mockClear();

      rerender(
        <I18nProvider initialLocale="zh">
          <IssuesActivity
            projectId={1}
            createRequestToken={1}
            issuesReturnSignal={1}
            onReturnSignalExit={onReturnSignalExit}
          />
        </I18nProvider>,
      );

      expect(cancelSpy).toHaveBeenCalledTimes(1);
      expect(issuePageStateCache.has(1)).toBe(false);
      expect(onReturnSignalExit).toHaveBeenCalledTimes(1);
    } finally {
      cancelSpy.mockRestore();
    }
  });

  it("传入 onReturnSignalExit 且无改动编辑页触发信号应取消宿主附件会话、清缓存并退出", async () => {
    const user = userEvent.setup();
    const cancelSpy = vi.spyOn(hostAttachmentSession(), "cancel");
    try {
      const onReturnSignalExit = vi.fn();
      const requestedIssue = { issueId: 101 };
      const { container, rerender } = render(
        <I18nProvider initialLocale="zh">
          <IssuesActivity
            projectId={1}
            requestedIssue={requestedIssue}
            issuesReturnSignal={0}
            onReturnSignalExit={onReturnSignalExit}
          />
        </I18nProvider>,
      );

      const detail = await screen.findByRole("region", { name: "Issue 详情" });
      await within(detail).findByRole("heading", { name: /可启动测试任务/ });
      await user.click(within(detail).getByRole("button", { name: "编辑" }));
      await waitFor(() => {
        expect(container.querySelector('input[name="title"]')).toHaveValue(
          "可启动测试任务",
        );
      });
      expect(issuePageStateCache.has(1)).toBe(true);
      cancelSpy.mockClear();

      rerender(
        <I18nProvider initialLocale="zh">
          <IssuesActivity
            projectId={1}
            requestedIssue={requestedIssue}
            issuesReturnSignal={1}
            onReturnSignalExit={onReturnSignalExit}
          />
        </I18nProvider>,
      );

      expect(cancelSpy).toHaveBeenCalledTimes(1);
      expect(issuePageStateCache.has(1)).toBe(false);
      expect(onReturnSignalExit).toHaveBeenCalledTimes(1);
    } finally {
      cancelSpy.mockRestore();
    }
  });

  it("传入 onReturnSignalExit 且只读详情页触发信号应取消宿主附件会话、清缓存并退出", async () => {
    const cancelSpy = vi.spyOn(hostAttachmentSession(), "cancel");
    try {
      const onReturnSignalExit = vi.fn();
      const requestedIssue = { issueId: 202 };
      vi.mocked(listIssues).mockResolvedValue({
        issues: [
          makeIssue({
            id: 202,
            title: "运行中任务",
            status: "running",
            linkedSessionId: 55,
            source: "local",
          } as Partial<IssueRecord>),
        ],
        statusTotals: {
          planning: 0,
          backlog: 0,
          running: 1,
          review: 0,
          blocked: 0,
          completed: 0,
          cancelled: 0,
        },
      });

      const { rerender } = render(
        <I18nProvider initialLocale="zh">
          <IssuesActivity
            projectId={1}
            requestedIssue={requestedIssue}
            issuesReturnSignal={0}
            onReturnSignalExit={onReturnSignalExit}
          />
        </I18nProvider>,
      );

      await waitFor(() => {
        expect(
          screen.getByRole("heading", { name: /运行中任务/ }),
        ).toBeInTheDocument();
      });
      expect(issuePageStateCache.has(1)).toBe(true);
      cancelSpy.mockClear();

      rerender(
        <I18nProvider initialLocale="zh">
          <IssuesActivity
            projectId={1}
            requestedIssue={requestedIssue}
            issuesReturnSignal={1}
            onReturnSignalExit={onReturnSignalExit}
          />
        </I18nProvider>,
      );

      expect(cancelSpy).toHaveBeenCalledTimes(1);
      expect(issuePageStateCache.has(1)).toBe(false);
      expect(onReturnSignalExit).toHaveBeenCalledTimes(1);
    } finally {
      cancelSpy.mockRestore();
    }
  });

  it("传入 onReturnSignalExit 且看板态触发信号应取消宿主附件会话、清缓存并退出", async () => {
    const cancelSpy = vi.spyOn(hostAttachmentSession(), "cancel");
    try {
      const onReturnSignalExit = vi.fn();
      const { rerender } = render(
        <I18nProvider initialLocale="zh">
          <IssuesActivity
            projectId={1}
            issuesReturnSignal={0}
            onReturnSignalExit={onReturnSignalExit}
          />
        </I18nProvider>,
      );

      await waitFor(() => {
        expect(screen.getByText("可启动测试任务")).toBeInTheDocument();
      });

      // 注入哨兵缓存，验证即使在 dialogMode === null 时仍会执行 clearIssuePageStateCache(1)
      issuePageStateCache.set(1, {
        dialogMode: "create",
        form: EMPTY_FORM,
        previousSelectedIssueId: null,
        selectedIssueId: null,
        isReadOnlyEditRequested: false,
        issueSnapshot: null,
      });
      cancelSpy.mockClear();

      rerender(
        <I18nProvider initialLocale="zh">
          <IssuesActivity
            projectId={1}
            issuesReturnSignal={1}
            onReturnSignalExit={onReturnSignalExit}
          />
        </I18nProvider>,
      );

      expect(cancelSpy).toHaveBeenCalledTimes(1);
      expect(issuePageStateCache.has(1)).toBe(false);
      expect(onReturnSignalExit).toHaveBeenCalledTimes(1);
    } finally {
      cancelSpy.mockRestore();
    }
  });
});
