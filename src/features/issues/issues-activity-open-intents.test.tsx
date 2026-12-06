import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import {
  getIssueWorktreeStatus,
  getProjectGitBranches,
  listIssues,
  type IssueRecord,
} from "./issue-commands";
import { INITIAL_LANE_LOAD_STATE } from "./issue-lane-helpers";
import { IssuesActivity } from "./issues-activity";
import { resetIssuePageStateCacheForTests } from "./issues-activity-cache";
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
vi.mock("./issue-commands", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./issue-commands")>();
  return {
    ...actual,
    getIssueWorktreeStatus: vi.fn(),
    getProjectGitBranches: vi.fn(),
    listIssues: vi.fn(),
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
      issues: [makeIssue()],
      statusTotals: {
        backlog: 1,
        running: 0,
        review: 0,
        completed: 0,
      },
    });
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
        backlog: 0,
        running: 1,
        review: 0,
        completed: 0,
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
});
