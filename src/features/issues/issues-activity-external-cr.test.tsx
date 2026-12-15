import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import { isTauriDragRegionTarget } from "../../test/tauri-drag-region";
import { ChangeRequestList } from "./change-request-list";
import { ChangeRequestPanel } from "./change-request-panel";
import {
  getProjectChangeRequest,
  listProjectChangeRequests,
  syncProjectChangeRequests,
  type ChangeRequestDetail,
  type ChangeRequestListResponse,
} from "./change-request-commands";
import { IssueBoardHeader } from "./issue-board-header";
import { getIssueTimeline, listIssues } from "./issue-commands";
import { getIssueDetail } from "./issue-detail/issue-detail-commands";
import {
  getIssueSyncStatus,
  type IssueBoardRecord,
} from "./issue-mirror-commands";
import { IssuesActivity } from "./issues-activity";
import { resetIssuePageStateCacheForTests } from "./issues-activity-cache";

const getSettingsMock = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => vi.fn()),
}));

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => `asset://${path}`,
}));

vi.mock("./change-request-commands", () => ({
  CHANGE_REQUEST_SYNC_CHANGED_EVENT: "change-request-sync-changed",
  getProjectChangeRequest: vi.fn(),
  listProjectChangeRequests: vi.fn(),
  syncProjectChangeRequests: vi.fn(async () => ({
    outcome: "skipped",
    errorCode: null,
  })),
}));

vi.mock("./issue-commands", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./issue-commands")>();
  return {
    ...actual,
    getIssueTimeline: vi.fn(async () => ({ entries: [] })),
    listIssues: vi.fn(),
  };
});

vi.mock("./issue-detail/issue-detail-commands", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("./issue-detail/issue-detail-commands")
    >();
  return {
    ...actual,
    getIssueDetail: vi.fn(),
    refreshIssueRemoteAvailability: vi.fn(async () => null),
  };
});

vi.mock("./issue-mirror-commands", () => ({
  ISSUE_SYNC_CHANGED_EVENT: "issue-sync-changed",
  getIssueSyncStatus: vi.fn(async () => ({
    lastSyncedAt: null,
    syncError: null,
  })),
  syncProjectIssues: vi.fn(async () => ({
    outcome: "skipped",
    errorCode: null,
  })),
}));

vi.mock("../settings/issue-source-commands", () => ({
  getProjectIssueSourceSettings: getSettingsMock,
  updateProjectIssueSourceSettings: vi.fn(),
}));

vi.mock("../settings/settings-commands", () => ({
  listProjectLabels: vi.fn(async () => ({ labels: [] })),
  listSavedAgentSkills: vi.fn(async () => ({ skills: [] })),
}));

vi.mock("../agents/agent-session-commands", () => ({
  listAgentProfiles: vi.fn(async () => ({ profiles: [] })),
  listAgentSessions: vi.fn(async () => ({ sessions: [] })),
}));

vi.mock("./use-issue-auto-sync", () => ({
  usePageVisible: () => true,
  useIssueAutoSync: () => ({ noteManualResult: vi.fn() }),
}));

vi.mock("../../shared/window/use-window-focus", () => ({
  useWindowFocus: () => true,
}));

const listIssuesMock = vi.mocked(listIssues);
const listCrMock = vi.mocked(listProjectChangeRequests);
const getCrDetailMock = vi.mocked(getProjectChangeRequest);
const getIssueDetailMock = vi.mocked(getIssueDetail);
vi.mocked(syncProjectChangeRequests);
vi.mocked(getIssueTimeline);
vi.mocked(getIssueSyncStatus);

function makeCrListResponse(): ChangeRequestListResponse {
  return {
    rows: [
      {
        id: 1,
        projectId: 2,
        provider: "github",
        number: 17,
        title: "Cross project CR",
        url: "https://github.com/acme/beta/pull/17",
        state: "open",
        authorLogin: "bob",
        sourceBranch: "feat/cr",
        targetBranch: "main",
        reviewDecision: null,
        checksOk: 1,
        checksFailed: 0,
        checksPending: 0,
        remoteUpdatedAt: Date.parse("2026-11-07T14:58:00Z"),
        linkedIssues: [
          { issueId: 501, label: "#501 · Fix", linkKind: "closing" },
        ],
      },
    ],
    tabCount: 1,
    counts: { open: 1, closed: 0 },
    pullRequestRefs: [],
    lastSyncedAt: null,
    syncError: null,
  };
}

function makeCrDetail(): ChangeRequestDetail {
  return {
    id: 1,
    provider: "github",
    number: 17,
    title: "Cross project CR",
    url: "https://github.com/acme/beta/pull/17",
    state: "open",
    body: "Detail body",
    authorLogin: "bob",
    sourceBranch: "feat/cr",
    targetBranch: "main",
    commitCount: 1,
    additions: 2,
    deletions: 1,
    labels: [],
    reviewers: [],
    mergeable: "mergeable",
    mergeStateStatus: "clean",
    reviewDecision: null,
    blockingReasons: [],
    mergeMethod: null,
    mergeCommitSha: null,
    detailStatus: "fresh",
    detailError: null,
    files: [],
    checks: [],
    reviews: [],
    comments: [],
    linkedIssues: [{ issueId: 501, label: "#501 · Fix", linkKind: "closing" }],
    readySupported: false,
    reviewSupported: false,
    supportedMergeMethods: ["merge"],
    sourceBranchDeleted: false,
  };
}

function makeRunningIssue(): IssueBoardRecord {
  return {
    id: 88,
    number: 88,
    projectId: 1,
    title: "Running issue with PR",
    description: "Body",
    attachments: [],
    labels: [],
    status: "running",
    linkedSessionId: null,
    linkedSessionStatus: null,
    linkedSessionAttention: null,
    linkedSessionLogPath: null,
    linkedSessionLatestOutput: null,
    linkedSessionAgentProfileId: null,
    linkedSessionDisplayMode: null,
    linkedSessionProviderSessionId: null,
    linkedSessionAgentType: null,
    createdAt: 1,
    updatedAt: 1,
    statusChangedAt: 1,
    parentIssueId: null,
    stage: 0,
    source: "remote",
    provider: "github",
    externalNumber: 88,
    remoteState: "open",
    remoteLabels: [],
    syncStatus: "synced",
    remoteClosedWhileRunning: false,
    remoteReopened: false,
    pullRequestUrl: "https://github.com/acme/alpha/pull/33",
  };
}

describe("IssueBoardHeader / ChangeRequestList / ChangeRequestPanel / IssuesActivity external PR routing", () => {
  beforeAll(async () => {
    // IssueEditablePage / IssueReadOnlyPage 为 React.lazy 动态 chunk；全量并行下首次冷加载易突破 findBy/waitFor 默认 1s 超时，预热模块缓存消除抖动。
    await import("./issue-detail/issue-editable-page");
    await import("./issue-detail/issue-read-only-page");
  });

  beforeEach(() => {
    resetIssuePageStateCacheForTests();
    listCrMock.mockReset().mockResolvedValue(makeCrListResponse());
    getCrDetailMock.mockReset().mockResolvedValue(makeCrDetail());
    listIssuesMock.mockReset().mockResolvedValue({
      issues: [makeRunningIssue()],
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
    getSettingsMock.mockReset().mockResolvedValue({
      projectId: 1,
      issueSourceMode: "remote",
      issueDisplayMode: "board",
      issueSyncScope: "all_open",
      issueSyncLabel: null,
      issueSyncEnabled: false,
      issueSyncIntervalSeconds: 90,
      issueWritebackCloseOnComplete: false,
      issueWritebackCloseOnPrMerge: false,
      issueWritebackComment: false,
      issueCreateSource: "remote",
      localIssueCount: 0,
      remoteIssueCount: 1,
      connection: {
        provider: "github",
        hostUrl: null,
        repoPath: "acme/alpha",
        login: "alice",
        cliInstalled: true,
        cliAuthenticated: true,
        authStatus: "ready",
        checkedAt: 1_700_000_000_000,
      },
    });
    getIssueDetailMock.mockReset().mockResolvedValue({
      projection: null,
      linkedChangeRequests: [
        {
          provider: "github",
          number: 33,
          title: "Linked PR 33",
          url: "https://github.com/acme/alpha/pull/33",
          state: "open",
          checksOk: 1,
          checksFailed: 0,
          checksPending: 0,
          sourceBranch: "feat/issue-88",
          targetBranch: "main",
        },
      ],
      writebackPending: false,
      writebackError: null,
      unavailableBanner: null,
      links: [],
      availableSources: [],
    });
  });

  it("IssueBoardHeader 省略 showPaneTabs 时默认显示 PR 图标按钮，传 false 时隐藏 PR 入口仅保留标题与 actions", () => {
    const { container, rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssueBoardHeader
          issueCount={3}
          pane="issues"
          onPaneChange={vi.fn()}
          actions={<button type="button">Sync</button>}
        />
      </I18nProvider>,
    );

    expect(screen.queryByRole("tablist")).toBeNull();
    expect(
      screen.getByRole("button", { name: /Pull requests/i }),
    ).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueBoardHeader
          issueCount={3}
          pane="issues"
          showPaneTabs={false}
          onPaneChange={vi.fn()}
          actions={<button type="button">Sync</button>}
        />
      </I18nProvider>,
    );

    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    expect(container.querySelector(".issue-board-pr-btn")).toBeNull();
    expect(screen.getByRole("heading", { name: "Issues" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sync" })).toBeInTheDocument();
  });

  it("ChangeRequestList 省略 renderRowProject 时无项目芯片，传入时渲染在标题行内，且 mixed+null 空态正常", () => {
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <ChangeRequestList
          sourceMode="mixed"
          provider={null}
          response={makeCrListResponse()}
          now={Date.parse("2026-11-07T15:00:00Z")}
        />
      </I18nProvider>,
    );

    expect(
      document.querySelector(".change-request-row__main")?.textContent,
    ).toMatch(/^#17/);
    expect(screen.queryByTestId("row-project")).toBeNull();

    rerender(
      <I18nProvider fixedLocale="zh">
        <ChangeRequestList
          sourceMode="mixed"
          provider={null}
          response={makeCrListResponse()}
          now={Date.parse("2026-11-07T15:00:00Z")}
          renderRowProject={(row) => (
            <span data-testid="row-project">proj-{row.projectId}</span>
          )}
        />
      </I18nProvider>,
    );

    expect(screen.getByTestId("row-project")).toHaveTextContent("proj-2");
    expect(
      document.querySelector(".change-request-row__main"),
    ).toContainElement(screen.getByTestId("row-project"));

    rerender(
      <I18nProvider fixedLocale="zh">
        <ChangeRequestList
          sourceMode="mixed"
          provider={null}
          response={{
            rows: [],
            tabCount: 0,
            counts: { open: 0, closed: 0 },
            pullRequestRefs: [],
            lastSyncedAt: null,
            syncError: null,
          }}
          now={Date.parse("2026-11-07T15:00:00Z")}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("没有打开的 Pull request")).toBeInTheDocument();
  });

  it("ChangeRequestPanel 在 projectId=null 时通过 openDetail.projectId 渲染详情并回传 projectId，缺失 projectId 时不渲染详情", async () => {
    const user = userEvent.setup();
    const onOpenLinkedIssue = vi.fn();
    const onOpenDetailConsumed = vi.fn();

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <ChangeRequestPanel
          projectId={null}
          sourceMode="mixed"
          openDetail={{ provider: "github", number: 17 }}
          onOpenDetailConsumed={onOpenDetailConsumed}
          onOpenLinkedIssue={onOpenLinkedIssue}
        />
      </I18nProvider>,
    );

    // 缺少 projectId 时不进入详情页，回落渲染列表
    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: "Cross project CR" }),
      ).toBeInTheDocument();
    });
    expect(getCrDetailMock).not.toHaveBeenCalled();

    rerender(
      <I18nProvider fixedLocale="zh">
        <ChangeRequestPanel
          projectId={null}
          sourceMode="mixed"
          openDetail={{ projectId: 2, provider: "github", number: 17 }}
          onOpenDetailConsumed={onOpenDetailConsumed}
          onOpenLinkedIssue={onOpenLinkedIssue}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(getCrDetailMock).toHaveBeenCalledWith({
        projectId: 2,
        provider: "github",
        number: 17,
      });
    });

    await user.click(await screen.findByRole("button", { name: "#501 · Fix" }));
    expect(onOpenDetailConsumed).toHaveBeenCalledTimes(1);
    expect(onOpenLinkedIssue).toHaveBeenCalledWith(501, 2);
  });

  it("IssuesActivity 传入 onOpenChangeRequest 时不渲染 PR 页签、不请求 listProjectChangeRequests，点击关联 PR 直接外部回调；省略时走内部页签", async () => {
    const user = userEvent.setup();
    const onOpenChangeRequest = vi.fn();

    const { unmount } = render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          onOpenChangeRequest={onOpenChangeRequest}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Running issue with PR/ }),
      ).toBeInTheDocument();
    });
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    expect(listCrMock).not.toHaveBeenCalled();

    await user.click(
      screen.getByRole("button", { name: /Running issue with PR/ }),
    );
    await user.click(await screen.findByRole("button", { name: "应用内查看" }));
    expect(onOpenChangeRequest).toHaveBeenCalledWith({
      provider: "github",
      number: 33,
    });
    expect(
      screen.queryByRole("heading", { name: /#33/ }),
    ).not.toBeInTheDocument();
    unmount();
    resetIssuePageStateCacheForTests();

    // 省略 onOpenChangeRequest 时恢复 Pull requests 页签并请求 CR 列表
    render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(listCrMock).toHaveBeenCalledWith({
        projectId: 1,
        filter: "open",
      });
      expect(
        screen.getByRole("button", { name: /Pull requests/i }),
      ).toBeInTheDocument();
    });
  });

  it("IssuesActivity 的 dragRegion 省略或 false 时顶栏无拖拽属性，为 true 时标为 deep", async () => {
    const { container, rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} />
      </I18nProvider>,
    );

    const header = container.querySelector("header.issue-surface-header")!;
    expect(header).not.toHaveAttribute("data-tauri-drag-region");

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} dragRegion={false} />
      </I18nProvider>,
    );
    expect(header).not.toHaveAttribute("data-tauri-drag-region");

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} dragRegion />
      </I18nProvider>,
    );
    expect(header).toHaveAttribute("data-tauri-drag-region", "deep");
    expect(isTauriDragRegionTarget(header)).toBe(true);
  });
});
