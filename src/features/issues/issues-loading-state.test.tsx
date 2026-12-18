import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import { makeIssueBoardRecord } from "../../test/issue-fixture";
import { EMPTY_FORM } from "./issue-activity-types";
import { IssueBoardList } from "./issue-board-list";
import type { IssueSummaryRecord } from "./issue-commands";
import { INITIAL_LANE_LOAD_STATE } from "./issue-lane-helpers";
import { IssuesActivityReadonlySlot } from "./issues-activity-readonly-slot";
import { IssuesKanban } from "./issues-kanban";
import { IssueReadonlySessionPanel } from "./issue-detail/issue-readonly-session-panel";
import { IssueSummaryDialog } from "./issue-detail/issue-summary-dialog";

const mocks = vi.hoisted(() => ({
  getIssueSummary: vi.fn(),
  listAgentSessions: vi.fn(),
  listWorkflowRuns: vi.fn(),
  readonlySlotReady: true,
  readonlyPendingPromise: null as Promise<void> | null,
  resolveReadonlySlot: null as (() => void) | null,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => undefined)),
}));

vi.mock("../agents/agent-session-commands", () => ({
  listAgentSessions: (...args: unknown[]) => mocks.listAgentSessions(...args),
}));

vi.mock("../../shared/commands/workflow-run-commands", async (orig) => {
  const actual =
    await orig<typeof import("../../shared/commands/workflow-run-commands")>();
  return {
    ...actual,
    listWorkflowRuns: (...args: unknown[]) => mocks.listWorkflowRuns(...args),
  };
});

vi.mock("./issue-commands", async (orig) => {
  const actual = await orig<typeof import("./issue-commands")>();
  return {
    ...actual,
    getIssueSummary: (...args: unknown[]) => mocks.getIssueSummary(...args),
  };
});

vi.mock("./issue-detail/issue-read-only-page", () => ({
  IssueReadOnlyPage: () => {
    if (!mocks.readonlySlotReady && mocks.readonlyPendingPromise) {
      throw mocks.readonlyPendingPromise;
    }
    return <div data-testid="mock-readonly-page">只读页面已就绪</div>;
  },
}));

describe("Issues 页面居中加载状态（无左上角加载文案）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.readonlySlotReady = true;
    mocks.readonlyPendingPromise = null;
    mocks.resolveReadonlySlot = null;
    mocks.listWorkflowRuns.mockResolvedValue({ runs: [] });
  });

  it("IssuesKanban 在 isLoading 时渲染居中的 overlay spinner 且不显示加载文案", () => {
    const lanes = [
      {
        status: "backlog" as const,
        label: "待办",
        issues: [],
        total: 0,
      },
      {
        status: "running" as const,
        label: "进行中",
        issues: [],
        total: 0,
      },
    ];
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssuesKanban
          canRunIssue={() => false}
          cardRefs={{ current: new Map() }}
          isLoading
          laneLoadState={INITIAL_LANE_LOAD_STATE}
          lanes={lanes}
          selectedIssueId={null}
          toDescriptionExcerpt={(value) => value}
          onLoadMore={vi.fn()}
          onOpenIssue={vi.fn()}
          onRunIssue={vi.fn()}
        />
      </I18nProvider>,
    );

    const status = screen.getByRole("status", { name: "正在加载 issues..." });
    expect(status).toHaveClass("centered-loading", "centered-loading--overlay");
    expect(status.querySelector(".centered-loading__spinner")).not.toBeNull();
    expect(screen.queryByText("正在加载 issues...")).toBeNull();
    expect(document.querySelector(".issues-loading")).toBeNull();

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssuesKanban
          canRunIssue={() => false}
          cardRefs={{ current: new Map() }}
          isLoading={false}
          laneLoadState={INITIAL_LANE_LOAD_STATE}
          lanes={lanes}
          selectedIssueId={null}
          toDescriptionExcerpt={(value) => value}
          onLoadMore={vi.fn()}
          onOpenIssue={vi.fn()}
          onRunIssue={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      screen.queryByRole("status", { name: "正在加载 issues..." }),
    ).toBeNull();
    expect(screen.getAllByText("暂无")).toHaveLength(2);
  });

  it("IssueBoardList 在 isLoading 时渲染居中的 overlay spinner 且不显示加载文案", () => {
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssueBoardList
          bucket="open"
          isLoading
          issues={[]}
          selectedIssueId={null}
          toDescriptionExcerpt={(value) => value}
          onOpenIssue={vi.fn()}
        />
      </I18nProvider>,
    );

    const status = screen.getByRole("status", { name: "正在加载 issues..." });
    expect(status).toHaveClass("centered-loading", "centered-loading--overlay");
    expect(status.querySelector(".centered-loading__spinner")).not.toBeNull();
    expect(screen.queryByText("正在加载 issues...")).toBeNull();

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueBoardList
          bucket="open"
          isLoading={false}
          issues={[]}
          selectedIssueId={null}
          toDescriptionExcerpt={(value) => value}
          onOpenIssue={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      screen.queryByRole("status", { name: "正在加载 issues..." }),
    ).toBeNull();
    expect(screen.getByText("没有符合的 Open Issue")).toBeInTheDocument();
  });

  it("IssueSummaryDialog 在请求摘要期间显示 compact spinner 且无可见加载文本", async () => {
    let resolveSummary!: (value: IssueSummaryRecord) => void;
    mocks.getIssueSummary.mockImplementation(
      () =>
        new Promise<IssueSummaryRecord>((resolve) => {
          resolveSummary = resolve;
        }),
    );

    render(
      <I18nProvider fixedLocale="zh">
        <IssueSummaryDialog issueId={101} projectId={1} onClose={vi.fn()} />
      </I18nProvider>,
    );

    const status = screen.getByRole("status", { name: "正在加载总结..." });
    expect(status).toHaveClass("centered-loading", "centered-loading--compact");
    expect(screen.queryByText("正在加载总结...")).toBeNull();

    await act(async () => {
      resolveSummary({
        issue: makeIssueBoardRecord({
          id: 101,
          number: 42,
          title: "测试摘要标题",
        }),
        sessionStartedAt: null,
        sessionClosedAt: null,
        completion: null,
        diagnostics: [],
      });
      await Promise.resolve();
    });

    expect(
      screen.queryByRole("status", { name: "正在加载总结..." }),
    ).toBeNull();
    expect(screen.getByText("#42 测试摘要标题")).toBeInTheDocument();
  });

  it("IssueReadonlySessionPanel 在查询会话期间显示 compact spinner 且无可见加载文本", async () => {
    let resolveSessions!: (value: { sessions: [] }) => void;
    mocks.listAgentSessions.mockImplementation(
      () =>
        new Promise<{ sessions: [] }>((resolve) => {
          resolveSessions = resolve;
        }),
    );

    render(
      <I18nProvider fixedLocale="zh">
        <IssueReadonlySessionPanel
          canOpenSession
          linkedSessionId={12}
          projectId={1}
          onOpenSession={vi.fn()}
        />
      </I18nProvider>,
    );

    const status = screen.getByRole("status", { name: "正在加载会话..." });
    expect(status).toHaveClass("centered-loading", "centered-loading--compact");
    expect(screen.queryByText("正在加载会话...")).toBeNull();

    await act(async () => {
      resolveSessions({ sessions: [] });
      await Promise.resolve();
    });

    expect(
      screen.queryByRole("status", { name: "正在加载会话..." }),
    ).toBeNull();
  });

  it("IssuesActivityReadonlySlot 的 Suspense fallback 使用居中 spinner 且无可见文本", async () => {
    mocks.readonlySlotReady = false;
    mocks.readonlyPendingPromise = new Promise<void>((resolve) => {
      mocks.resolveReadonlySlot = () => {
        mocks.readonlySlotReady = true;
        resolve();
      };
    });

    render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivityReadonlySlot
          canOpenAgentsActivity={false}
          errorMessage={null}
          form={EMPTY_FORM}
          hasLinkedSession={false}
          isSaving={false}
          loadingLabel="加载中..."
          selectedIssue={null}
          onAdvanceStatus={vi.fn()}
          onBack={vi.fn()}
          onDeleteIssue={vi.fn()}
          onDownloadAttachment={vi.fn()}
          onEditIssue={vi.fn()}
          onOpenLinkedSession={vi.fn()}
          onPreviewAttachment={vi.fn()}
        />
      </I18nProvider>,
    );

    const status = screen.getByRole("status", { name: "加载中..." });
    expect(status).toHaveClass("centered-loading", "activity-surface__loading");
    expect(screen.queryByText("加载中...")).toBeNull();

    await act(async () => {
      mocks.resolveReadonlySlot?.();
      await Promise.resolve();
    });

    expect(await screen.findByTestId("mock-readonly-page")).toBeVisible();
  });
});
