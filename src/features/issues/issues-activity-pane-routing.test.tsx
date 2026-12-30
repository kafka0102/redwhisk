import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import { makeIssueBoardRecord } from "../../test/issue-fixture";
import {
  getProjectChangeRequest,
  listProjectChangeRequests,
  syncProjectChangeRequests,
  type ChangeRequestDetail,
  type ChangeRequestListResponse,
} from "./change-request-commands";
import { EMPTY_FORM } from "./issue-activity-types";
import {
  getIssueTimeline,
  getIssueWorktreeStatus,
  getProjectGitBranches,
  listIssues,
  updateIssue,
  type IssueStatus,
} from "./issue-commands";
import { getIssueDetail } from "./issue-detail/issue-detail-commands";
import { hostAttachmentSession } from "./issue-form/host-attachment-session";
import {
  INITIAL_LANE_LOAD_STATE,
  INITIAL_LANE_TOTALS,
} from "./issue-lane-helpers";
import {
  getIssueSyncStatus,
  type IssueBoardRecord,
} from "./issue-mirror-commands";
import { readInitialIssuePageState } from "./issue-page-restore";
import { IssuesActivity } from "./issues-activity";
import {
  issuePageStateCache,
  noteIssueOpenRequest,
  resetIssuePageStateCacheForTests,
  shouldApplyIssueOpenRequest,
} from "./issues-activity-cache";
import { useChangeRequestNavigation } from "./use-change-request-navigation";
import { useIssueBoardData } from "./use-issue-board-data";

const crossFeatureMocks = vi.hoisted(() => ({
  getProjectIssueSourceSettings: vi.fn(),
  updateProjectIssueSourceSettings: vi.fn(),
  listAgentProfiles: vi.fn(),
  listProjectLabels: vi.fn(),
  listSavedAgentSkills: vi.fn(),
  listAgentSessions: vi.fn(),
}));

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
    getIssueWorktreeStatus: vi.fn(async () => ({
      exists: false,
      canDelete: false,
      workspacePath: null,
      workspaceBranch: null,
    })),
    getProjectGitBranches: vi.fn(async () => ({
      currentBranch: "main",
      localBranches: ["main"],
    })),
    listIssues: vi.fn(),
    updateIssue: vi.fn(),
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
  getProjectIssueSourceSettings:
    crossFeatureMocks.getProjectIssueSourceSettings,
  updateProjectIssueSourceSettings:
    crossFeatureMocks.updateProjectIssueSourceSettings,
}));

vi.mock("../settings/settings-commands", () => ({
  listAgentProfiles: crossFeatureMocks.listAgentProfiles,
  listProjectLabels: crossFeatureMocks.listProjectLabels,
  listSavedAgentSkills: crossFeatureMocks.listSavedAgentSkills,
}));

vi.mock("../agents/agent-session-commands", () => ({
  listAgentSessions: crossFeatureMocks.listAgentSessions,
}));

vi.mock("./use-issue-auto-sync", () => ({
  usePageVisible: () => true,
  useIssueAutoSync: () => ({ noteManualResult: vi.fn() }),
}));

vi.mock("../../shared/window/use-window-focus", () => ({
  useWindowFocus: () => true,
}));

const listIssuesMock = vi.mocked(listIssues);
const updateIssueMock = vi.mocked(updateIssue);
const listCrMock = vi.mocked(listProjectChangeRequests);
const getCrDetailMock = vi.mocked(getProjectChangeRequest);
const getIssueDetailMock = vi.mocked(getIssueDetail);
vi.mocked(syncProjectChangeRequests);
vi.mocked(getIssueTimeline);
vi.mocked(getIssueWorktreeStatus);
vi.mocked(getProjectGitBranches);
vi.mocked(getIssueSyncStatus);

const backlogIssue: IssueBoardRecord = makeIssueBoardRecord({
  id: 101,
  number: 42,
  title: "Editable backlog issue",
  description: "Initial backlog description",
  status: "backlog",
  source: "local",
});

const runningIssue: IssueBoardRecord = makeIssueBoardRecord({
  id: 102,
  number: 43,
  title: "Readonly running issue",
  description: "Running task description",
  status: "running",
  source: "local",
});

function makeCrListResponse(): ChangeRequestListResponse {
  return {
    rows: [
      {
        id: 1,
        projectId: 1,
        provider: "github",
        number: 77,
        title: "Persistent tab PR",
        url: "https://github.com/acme/alpha/pull/77",
        state: "open",
        authorLogin: "alice",
        sourceBranch: "feat/tabs",
        targetBranch: "main",
        reviewDecision: null,
        checksOk: 1,
        checksFailed: 0,
        checksPending: 0,
        remoteUpdatedAt: Date.parse("2026-11-07T14:58:00Z"),
        linkedIssues: [],
      },
    ],
    tabCount: 1,
    counts: { open: 1, closed: 0 },
    pullRequestRefs: [],
    lastSyncedAt: null,
    syncError: null,
  };
}

function makeCrDetail(number = 77, provider = "github"): ChangeRequestDetail {
  return {
    id: number,
    provider,
    number,
    title: `Persistent tab PR ${number}`,
    url: `https://github.com/acme/alpha/pull/${number}`,
    state: "open",
    body: "PR body",
    authorLogin: "alice",
    sourceBranch: "feat/tabs",
    targetBranch: "main",
    commitCount: 1,
    additions: 3,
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
    linkedIssues: [],
    readySupported: false,
    reviewSupported: false,
    supportedMergeMethods: ["merge"],
    sourceBranchDeleted: false,
  };
}

function remoteMixedSettings() {
  return {
    projectId: 1,
    issueSourceMode: "mixed",
    issueDisplayMode: "board",
    issueSyncScope: "all_open",
    issueSyncLabel: null,
    issueSyncEnabled: false,
    issueSyncIntervalSeconds: 90,
    issueWritebackCloseOnComplete: false,
    issueWritebackCloseOnPrMerge: false,
    issueWritebackComment: false,
    issueCreateSource: "local",
    localIssueCount: 2,
    remoteIssueCount: 0,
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
  };
}

function resetAllMocks() {
  resetIssuePageStateCacheForTests();
  listIssuesMock.mockReset().mockResolvedValue({
    issues: [backlogIssue, runningIssue],
    statusTotals: {
      planning: 0,
      backlog: 1,
      running: 1,
      review: 0,
      blocked: 0,
      completed: 0,
      cancelled: 0,
    },
  });
  updateIssueMock.mockReset();
  listCrMock.mockReset().mockResolvedValue(makeCrListResponse());
  getCrDetailMock
    .mockReset()
    .mockImplementation(async (input) =>
      makeCrDetail(input.number, input.provider),
    );
  getIssueDetailMock.mockReset().mockRejectedValue(new Error("unavailable"));
  crossFeatureMocks.getProjectIssueSourceSettings
    .mockReset()
    .mockResolvedValue(remoteMixedSettings());
  crossFeatureMocks.updateProjectIssueSourceSettings
    .mockReset()
    .mockResolvedValue(remoteMixedSettings());
  crossFeatureMocks.listAgentProfiles
    .mockReset()
    .mockResolvedValue({ profiles: [] });
  crossFeatureMocks.listProjectLabels
    .mockReset()
    .mockResolvedValue({ labels: [] });
  crossFeatureMocks.listSavedAgentSkills
    .mockReset()
    .mockResolvedValue({ skills: [] });
  crossFeatureMocks.listAgentSessions
    .mockReset()
    .mockResolvedValue({ sessions: [] });
}

describe("issue-page-restore / useIssueBoardData hasRequestedChangeRequest 碰撞抑制", () => {
  beforeEach(resetAllMocks);

  it("readInitialIssuePageState 碰撞夹具：省略 hasRequestedChangeRequest 时打开或恢复，传 true 时同时抑制 requestedIssue 与缓存", () => {
    const cachedForm = { ...EMPTY_FORM, title: "缓存编辑草稿" };
    issuePageStateCache.set(1, {
      dialogMode: "edit",
      form: cachedForm,
      previousSelectedIssueId: 99,
      selectedIssueId: backlogIssue.id,
      isReadOnlyEditRequested: true,
      issueSnapshot: backlogIssue,
    });

    // 1. 仅缓存无 requestedIssue，省略 hasRequestedChangeRequest -> 恢复缓存弹窗
    const restoredFromCache = readInitialIssuePageState({
      projectId: 1,
      requestedIssue: null,
      legacyRequestedIssueId: null,
    });
    expect(restoredFromCache.dialogMode).toBe("edit");
    expect(restoredFromCache.form).toEqual(cachedForm);
    expect(restoredFromCache.issues).toEqual([backlogIssue]);
    expect(restoredFromCache.isReadOnlyEditRequested).toBe(true);

    // 2. 缓存 + requestedIssue 碰撞，省略 hasRequestedChangeRequest -> 立即进入 edit
    const openedFromRequest = readInitialIssuePageState({
      projectId: 1,
      requestedIssue: { issueId: backlogIssue.id },
      legacyRequestedIssueId: null,
    });
    expect(openedFromRequest.dialogMode).toBe("edit");
    expect(openedFromRequest.selectedIssueId).toBe(backlogIssue.id);

    resetIssuePageStateCacheForTests();
    issuePageStateCache.set(1, {
      dialogMode: "edit",
      form: cachedForm,
      previousSelectedIssueId: 99,
      selectedIssueId: backlogIssue.id,
      isReadOnlyEditRequested: true,
      issueSnapshot: backlogIssue,
    });

    // 3. 缓存 + requestedIssue 碰撞且 hasRequestedChangeRequest=true -> 同时抑制两者，dialogMode 为 null
    const suppressedWithRequest = readInitialIssuePageState({
      projectId: 1,
      requestedIssue: { issueId: backlogIssue.id },
      legacyRequestedIssueId: null,
      hasRequestedChangeRequest: true,
    });
    expect(suppressedWithRequest.dialogMode).toBeNull();
    expect(suppressedWithRequest.form).toEqual(EMPTY_FORM);
    expect(suppressedWithRequest.issues).toEqual([]);
    expect(suppressedWithRequest.isReadOnlyEditRequested).toBe(false);

    // 4. 仅缓存且 hasRequestedChangeRequest=true -> 抑制缓存恢复
    const suppressedCacheOnly = readInitialIssuePageState({
      projectId: 1,
      requestedIssue: null,
      legacyRequestedIssueId: null,
      hasRequestedChangeRequest: true,
    });
    expect(suppressedCacheOnly.dialogMode).toBeNull();
    expect(suppressedCacheOnly.form).toEqual(EMPTY_FORM);
    expect(suppressedCacheOnly.issues).toEqual([]);
  });

  it("useIssueBoardData 在 hasRequestedChangeRequest=true 时抑制首屏缓存与 requestedIssue 打开弹窗并标记已消费", async () => {
    const requested = { issueId: backlogIssue.id };
    const tokenWithPr = noteIssueOpenRequest(1, requested);
    issuePageStateCache.set(1, {
      dialogMode: "edit",
      form: { ...EMPTY_FORM, title: "缓存标题" },
      previousSelectedIssueId: null,
      selectedIssueId: backlogIssue.id,
      isReadOnlyEditRequested: false,
      issueSnapshot: backlogIssue,
    });

    const setDialogMode = vi.fn();
    const setSelectedIssueId = vi.fn();
    const setIssues = vi.fn();
    const setForm = vi.fn();

    renderHook(() => {
      const activeProjectIdRef = useRef(1);
      const loadingMoreRef = useRef(new Set<IssueStatus>());
      const previousSelectedIssueIdRef = useRef<number | null>(null);
      return useIssueBoardData({
        projectId: 1,
        sourceFilter: "all",
        openRequestToken: tokenWithPr,
        hasRequestedIssue: true,
        requestedIssueId: backlogIssue.id,
        openIntent: null,
        hasRequestedChangeRequest: true,
        issues: [],
        laneTotals: INITIAL_LANE_TOTALS,
        laneLoadState: INITIAL_LANE_LOAD_STATE,
        activeProjectIdRef,
        loadingMoreRef,
        previousSelectedIssueIdRef,
        setIsLoading: vi.fn(),
        setErrorMessage: vi.fn(),
        setRunDialogIssue: vi.fn(),
        setIsSaving: vi.fn(),
        setDialogErrorMessage: vi.fn(),
        setTitleError: vi.fn(),
        hideCompletionLoadingDialog: vi.fn(),
        clearDeletingIssue: vi.fn(),
        setIsAdvancingStatus: vi.fn(),
        setIssues,
        setLaneLoadState: vi.fn(),
        setLaneTotals: vi.fn(),
        setSelectedIssueId,
        setDialogMode,
        setIsReadOnlyEditRequested: vi.fn(),
        setForm,
        onOpenRunIntent: vi.fn(),
        messages: {
          issues: {
            backlog: "Backlog",
            inProgress: "In progress",
            review: "Review",
            done: "Done",
          },
        } as never,
        t: ((key: string) => key) as never,
      });
    });

    await waitFor(() => {
      expect(setIssues).toHaveBeenCalled();
    });
    expect(setDialogMode).not.toHaveBeenCalledWith("edit");
    expect(setDialogMode).toHaveBeenCalledWith(null);
    expect(shouldApplyIssueOpenRequest(1, tokenWithPr, true)).toBe(false);
    expect(issuePageStateCache.has(1)).toBe(false);

    // 无 requestedIssue 但存在 issuePageStateCache 且 hasRequestedChangeRequest=true 时同样清空并抑制缓存恢复
    issuePageStateCache.set(1, {
      dialogMode: "edit",
      form: { ...EMPTY_FORM, title: "缓存标题" },
      previousSelectedIssueId: null,
      selectedIssueId: backlogIssue.id,
      isReadOnlyEditRequested: false,
      issueSnapshot: backlogIssue,
    });
    const setDialogModeCacheOnly = vi.fn();
    const setIssuesCacheOnly = vi.fn();

    renderHook(() => {
      const activeProjectIdRef = useRef(1);
      const loadingMoreRef = useRef(new Set<IssueStatus>());
      const previousSelectedIssueIdRef = useRef<number | null>(null);
      return useIssueBoardData({
        projectId: 1,
        sourceFilter: "all",
        openRequestToken: 99,
        hasRequestedIssue: false,
        requestedIssueId: null,
        openIntent: null,
        hasRequestedChangeRequest: true,
        issues: [],
        laneTotals: INITIAL_LANE_TOTALS,
        laneLoadState: INITIAL_LANE_LOAD_STATE,
        activeProjectIdRef,
        loadingMoreRef,
        previousSelectedIssueIdRef,
        setIsLoading: vi.fn(),
        setErrorMessage: vi.fn(),
        setRunDialogIssue: vi.fn(),
        setIsSaving: vi.fn(),
        setDialogErrorMessage: vi.fn(),
        setTitleError: vi.fn(),
        hideCompletionLoadingDialog: vi.fn(),
        clearDeletingIssue: vi.fn(),
        setIsAdvancingStatus: vi.fn(),
        setIssues: setIssuesCacheOnly,
        setLaneLoadState: vi.fn(),
        setLaneTotals: vi.fn(),
        setSelectedIssueId: vi.fn(),
        setDialogMode: setDialogModeCacheOnly,
        setIsReadOnlyEditRequested: vi.fn(),
        setForm: vi.fn(),
        onOpenRunIntent: vi.fn(),
        messages: {
          issues: {
            backlog: "Backlog",
            inProgress: "In progress",
            review: "Review",
            done: "Done",
          },
        } as never,
        t: ((key: string) => key) as never,
      });
    });

    await waitFor(() => {
      expect(setIssuesCacheOnly).toHaveBeenCalled();
    });
    expect(setDialogModeCacheOnly).not.toHaveBeenCalledWith("edit");
    expect(setDialogModeCacheOnly).toHaveBeenCalledWith(null);
    expect(issuePageStateCache.has(1)).toBe(false);
  });
});

describe("useChangeRequestNavigation 复合条件 L51 与 prop 对比隔离", () => {
  it("双假 / 左真右假 / 左假右真 三路锁定 L51 复合条件，且覆盖同值新引用与 provider/number 变更", () => {
    // 1. 双假反例：openDetail == null && requestedChangeRequest == null 切回 Issues 不触发消费回调
    const onConsumedDoubleFalse = vi.fn();
    const doubleFalse = renderHook(() =>
      useChangeRequestNavigation({
        requestedChangeRequest: null,
        onRequestedChangeRequestConsumed: onConsumedDoubleFalse,
      }),
    );
    act(() => {
      doubleFalse.result.current.setBoardPane("pullRequests");
    });
    act(() => {
      doubleFalse.result.current.setBoardPane("issues");
    });
    expect(onConsumedDoubleFalse).not.toHaveBeenCalled();

    // 2. 左真右假：仅 openDetail != null（requestedChangeRequest == null）时切回 Issues 与 consumeOpenDetail 触发回调
    const onConsumedOpenDetailOnly = vi.fn();
    const openDetailOnly = renderHook(() =>
      useChangeRequestNavigation({
        requestedChangeRequest: null,
        onRequestedChangeRequestConsumed: onConsumedOpenDetailOnly,
      }),
    );
    act(() => {
      openDetailOnly.result.current.openChangeRequest({
        provider: "github",
        number: 77,
      });
    });
    expect(openDetailOnly.result.current.openDetail).toEqual({
      provider: "github",
      number: 77,
    });
    act(() => {
      openDetailOnly.result.current.setBoardPane("issues");
    });
    expect(onConsumedOpenDetailOnly).toHaveBeenCalledTimes(1);
    expect(openDetailOnly.result.current.openDetail).toBeNull();

    act(() => {
      openDetailOnly.result.current.openChangeRequest({
        provider: "github",
        number: 78,
      });
    });
    act(() => {
      openDetailOnly.result.current.consumeOpenDetail();
    });
    expect(onConsumedOpenDetailOnly).toHaveBeenCalledTimes(2);
    expect(openDetailOnly.result.current.openDetail).toBeNull();

    // 3. 左假右真：仅 requestedChangeRequest != null（resetChangeRequestDetail 后 openDetail == null）时切回 Issues 触发回调
    const onConsumedReqOnly = vi.fn();
    const reqOnly = renderHook(
      ({
        requestedChangeRequest,
      }: {
        requestedChangeRequest: { provider: string; number: number } | null;
      }) =>
        useChangeRequestNavigation({
          requestedChangeRequest,
          onRequestedChangeRequestConsumed: onConsumedReqOnly,
        }),
      {
        initialProps: {
          requestedChangeRequest: { provider: "github", number: 77 },
        },
      },
    );
    act(() => {
      reqOnly.result.current.resetChangeRequestDetail();
    });
    expect(reqOnly.result.current.openDetail).toBeNull();
    act(() => {
      reqOnly.result.current.setBoardPane("issues");
    });
    expect(onConsumedReqOnly).toHaveBeenCalledTimes(1);

    // 4. props 变化边界：同 provider + 同 number 新引用不重开；provider 变或 number 变重开；清空为 null 不强开
    const propSync = renderHook(
      ({
        requestedChangeRequest,
      }: {
        requestedChangeRequest: { provider: string; number: number } | null;
      }) =>
        useChangeRequestNavigation({
          requestedChangeRequest,
          onRequestedChangeRequestConsumed: vi.fn(),
        }),
      {
        initialProps: {
          requestedChangeRequest: { provider: "github", number: 77 } as {
            provider: string;
            number: number;
          } | null,
        },
      },
    );
    act(() => {
      propSync.result.current.consumeOpenDetail();
    });
    expect(propSync.result.current.openDetail).toBeNull();

    propSync.rerender({
      requestedChangeRequest: { provider: "github", number: 77 },
    });
    expect(propSync.result.current.openDetail).toBeNull();

    propSync.rerender({
      requestedChangeRequest: { provider: "gitlab", number: 77 },
    });
    expect(propSync.result.current.openDetail).toEqual({
      provider: "gitlab",
      number: 77,
    });
    expect(propSync.result.current.boardPane).toBe("pullRequests");

    propSync.rerender({
      requestedChangeRequest: { provider: "gitlab", number: 88 },
    });
    expect(propSync.result.current.openDetail).toEqual({
      provider: "gitlab",
      number: 88,
    });

    act(() => {
      propSync.result.current.setBoardPane("issues");
    });
    propSync.rerender({ requestedChangeRequest: null });
    expect(propSync.result.current.boardPane).toBe("issues");
    expect(propSync.result.current.openDetail).toBeNull();
  });
});

describe("IssuesActivity requestedChangeRequest 碰撞与 externalPaneRequest 隔离", () => {
  beforeAll(async () => {
    await import("./issue-detail/issue-editable-page");
    await import("./issue-detail/issue-read-only-page");
  });

  beforeEach(resetAllMocks);

  it("碰撞夹具挂载：缓存与 requestedIssue 同时非空时，省略 requestedChangeRequest 打开详情，传入时直达 PR 详情且不被 dialogMode 遮挡", async () => {
    const user = userEvent.setup();
    const onConsumedOmitted = vi.fn();

    // 1. 省略 requestedChangeRequest：进入 Issue 详情页且不会触发 onRequestedChangeRequestConsumed
    issuePageStateCache.set(1, {
      dialogMode: "edit",
      form: { ...EMPTY_FORM, title: "缓存编辑草稿" },
      previousSelectedIssueId: null,
      selectedIssueId: backlogIssue.id,
      isReadOnlyEditRequested: false,
      issueSnapshot: backlogIssue,
    });
    const first = render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          requestedIssue={{ issueId: backlogIssue.id }}
          onRequestedChangeRequestConsumed={onConsumedOmitted}
        />
      </I18nProvider>,
    );
    const detail = await screen.findByRole("region", { name: "Issue 详情" });
    expect(
      await within(detail).findByRole("heading", {
        name: /Editable backlog issue/,
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: /#77 ·/ }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(
      await screen.findByRole("button", { name: /Pull requests/i }),
    );
    expect(
      await screen.findByRole("heading", { name: "Persistent tab PR" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(
      await screen.findByRole("button", { name: "Editable backlog issue" }),
    ).toBeInTheDocument();
    expect(onConsumedOmitted).not.toHaveBeenCalled();
    first.unmount();

    // 2. 传入 requestedChangeRequest 且存在缓存 + requestedIssue（待办编辑碰撞）-> 直达 PR 详情不被编辑页遮挡
    resetAllMocks();
    issuePageStateCache.set(1, {
      dialogMode: "edit",
      form: { ...EMPTY_FORM, title: "缓存编辑草稿" },
      previousSelectedIssueId: null,
      selectedIssueId: backlogIssue.id,
      isReadOnlyEditRequested: false,
      issueSnapshot: backlogIssue,
    });
    const onConsumedPassed = vi.fn();
    const second = render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          requestedIssue={{ issueId: backlogIssue.id }}
          requestedChangeRequest={{ provider: "github", number: 77 }}
          onRequestedChangeRequestConsumed={onConsumedPassed}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("heading", {
        name: "#77 · Persistent tab PR 77",
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("tab", { name: /^Issues|Pull requests/i }),
    ).toBeNull();
    expect(
      screen.queryByRole("textbox", { name: "标题" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("region", { name: "Issue 详情" }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(onConsumedPassed).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(
      await screen.findByRole("button", { name: "Editable backlog issue" }),
    ).toBeInTheDocument();
    second.unmount();

    // 3. 碰撞夹具（只读 running issue）+ requestedChangeRequest -> 直达 PR 详情不被只读详情遮挡
    resetAllMocks();
    issuePageStateCache.set(1, {
      dialogMode: "edit",
      form: { ...EMPTY_FORM, title: "Readonly running issue" },
      previousSelectedIssueId: null,
      selectedIssueId: runningIssue.id,
      isReadOnlyEditRequested: false,
      issueSnapshot: runningIssue,
    });
    render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          requestedIssue={{ issueId: runningIssue.id }}
          requestedChangeRequest={{ provider: "github", number: 77 }}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("heading", {
        name: "#77 · Persistent tab PR 77",
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("region", { name: "Issue 详情" }),
    ).not.toBeInTheDocument();
  });

  it("已处于 dialogMode != null（只读详情 / 脏编辑 / listIssues 在途）更新 requestedChangeRequest 时安全关闭弹窗并展示 PR 详情", async () => {
    const user = userEvent.setup();

    // 1. 只读详情打开后动态传入 requestedChangeRequest
    const readonlyView = render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} requestedChangeRequest={null} />
      </I18nProvider>,
    );
    await user.click(
      await screen.findByRole("button", { name: "Readonly running issue" }),
    );
    expect(
      await screen.findByRole("region", { name: "Issue 详情" }),
    ).toBeInTheDocument();

    readonlyView.rerender(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          requestedChangeRequest={{ provider: "github", number: 77 }}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("heading", {
        name: "#77 · Persistent tab PR 77",
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("region", { name: "Issue 详情" }),
    ).not.toBeInTheDocument();
    readonlyView.unmount();

    // 2. 编辑表单打开并修改后动态传入及再次更新 requestedChangeRequest（无弹窗阻塞，取消宿主附件并清缓存）
    resetAllMocks();
    const cancelSpy = vi.spyOn(hostAttachmentSession(), "cancel");
    try {
      const editView = render(
        <I18nProvider fixedLocale="zh">
          <IssuesActivity projectId={1} requestedChangeRequest={null} />
        </I18nProvider>,
      );
      await user.click(
        await screen.findByRole("button", { name: "Editable backlog issue" }),
      );
      await user.click(await screen.findByRole("button", { name: "编辑" }));
      const titleInput = await screen.findByRole("textbox", { name: "标题" });
      await user.type(titleInput, " dirty");
      expect(issuePageStateCache.has(1)).toBe(true);
      cancelSpy.mockClear();

      editView.rerender(
        <I18nProvider fixedLocale="zh">
          <IssuesActivity
            projectId={1}
            requestedChangeRequest={{ provider: "github", number: 77 }}
          />
        </I18nProvider>,
      );
      expect(
        await screen.findByRole("heading", {
          name: "#77 · Persistent tab PR 77",
        }),
      ).toBeInTheDocument();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(
        screen.queryByRole("textbox", { name: "标题" }),
      ).not.toBeInTheDocument();
      expect(cancelSpy).toHaveBeenCalledTimes(1);
      expect(issuePageStateCache.has(1)).toBe(false);

      // 更新为新的 PR 编号 78，且同编号新对象引用不重复重置
      editView.rerender(
        <I18nProvider fixedLocale="zh">
          <IssuesActivity
            projectId={1}
            requestedChangeRequest={{ provider: "github", number: 78 }}
          />
        </I18nProvider>,
      );
      expect(
        await screen.findByRole("heading", {
          name: "#78 · Persistent tab PR 78",
        }),
      ).toBeInTheDocument();
      editView.rerender(
        <I18nProvider fixedLocale="zh">
          <IssuesActivity
            projectId={1}
            requestedChangeRequest={{ provider: "github", number: 78 }}
          />
        </I18nProvider>,
      );
      expect(
        screen.getByRole("heading", { name: "#78 · Persistent tab PR 78" }),
      ).toBeInTheDocument();
      editView.unmount();
    } finally {
      cancelSpy.mockRestore();
    }

    // 3. listIssues 在途时从 null 更新为非空 requestedChangeRequest，listIssues 返回后不被回写 dialogMode
    resetAllMocks();
    let resolveList!: (value: {
      issues: IssueBoardRecord[];
      statusTotals: {
        planning: number;
        backlog: number;
        running: number;
        review: number;
        blocked: number;
        completed: number;
        cancelled: number;
      };
    }) => void;
    listIssuesMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveList = resolve;
        }),
    );

    const inflightView = render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          requestedIssue={{ issueId: backlogIssue.id }}
          requestedChangeRequest={null}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("region", { name: "Issue 详情" }),
    ).toBeInTheDocument();

    inflightView.rerender(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          requestedIssue={{ issueId: backlogIssue.id }}
          requestedChangeRequest={{ provider: "github", number: 77 }}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("heading", {
        name: "#77 · Persistent tab PR 77",
      }),
    ).toBeInTheDocument();

    await act(async () => {
      resolveList({
        issues: [backlogIssue, runningIssue],
        statusTotals: {
          planning: 0,
          backlog: 1,
          running: 1,
          review: 0,
          blocked: 0,
          completed: 0,
          cancelled: 0,
        },
      });
    });
    expect(
      screen.getByRole("heading", { name: "#77 · Persistent tab PR 77" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: "标题" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("region", { name: "Issue 详情" }),
    ).not.toBeInTheDocument();
  });

  it("externalPaneRequest / onExternalPaneApplied 省略不触发、issues 双向退出与 PR 脏编辑取消/确认及已有 PR 态完整隔离", async () => {
    const user = userEvent.setup();
    const onExternalPaneApplied = vi.fn();

    // 1. 省略 externalPaneRequest（默认 null）同时传入 onExternalPaneApplied：挂载不自动触发
    const view = render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          onExternalPaneApplied={onExternalPaneApplied}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("button", { name: "Editable backlog issue" }),
    ).toBeInTheDocument();
    expect(onExternalPaneApplied).not.toHaveBeenCalled();

    // 2. 无 onCloseToParent 时：
    // 2a. dialogMode != null 打开编辑后，externalPaneRequest={pane:"issues", token:1} 关闭编辑并触发 onExternalPaneApplied("issues")
    await user.click(
      screen.getByRole("button", { name: "Editable backlog issue" }),
    );
    await user.click(await screen.findByRole("button", { name: "编辑" }));
    expect(
      await screen.findByRole("textbox", { name: "标题" }),
    ).toBeInTheDocument();
    view.rerender(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          externalPaneRequest={{ pane: "issues", token: 1 }}
          onExternalPaneApplied={onExternalPaneApplied}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("button", { name: "Editable backlog issue" }),
    ).toBeInTheDocument();
    expect(onExternalPaneApplied).toHaveBeenCalledTimes(1);
    expect(onExternalPaneApplied).toHaveBeenLastCalledWith("issues");

    // 2b. dialogMode == null 且已在 Issues 看板时，externalPaneRequest={pane:"issues", token:2} 仍触发 onExternalPaneApplied("issues")
    view.rerender(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          externalPaneRequest={{ pane: "issues", token: 2 }}
          onExternalPaneApplied={onExternalPaneApplied}
        />
      </I18nProvider>,
    );
    expect(onExternalPaneApplied).toHaveBeenCalledTimes(2);
    expect(onExternalPaneApplied).toHaveBeenLastCalledWith("issues");

    // 2c. 相同 token 再次 rerender 不重复触发
    view.rerender(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          externalPaneRequest={{ pane: "issues", token: 2 }}
          onExternalPaneApplied={onExternalPaneApplied}
        />
      </I18nProvider>,
    );
    expect(onExternalPaneApplied).toHaveBeenCalledTimes(2);

    // 2d. 当前在内部 PR 列表（即使传了 onExternalPaneApplied，详情返回仍正常回列表；externalPaneRequest={pane:"issues", token:3} 切回 Issues 并触发）
    await user.click(screen.getByRole("button", { name: /Pull requests/i }));
    await user.click(
      await screen.findByRole("button", { name: "Persistent tab PR" }),
    );
    expect(
      await screen.findByRole("heading", {
        name: "#77 · Persistent tab PR 77",
      }),
    ).toBeInTheDocument();
    // 详情返回走内部退回列表（不误调用 onExternalPaneApplied）
    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(
      await screen.findByRole("heading", { name: "Persistent tab PR" }),
    ).toBeInTheDocument();
    expect(onExternalPaneApplied).toHaveBeenCalledTimes(2);

    view.rerender(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          externalPaneRequest={{ pane: "issues", token: 3 }}
          onExternalPaneApplied={onExternalPaneApplied}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("button", { name: "Editable backlog issue" }),
    ).toBeInTheDocument();
    expect(onExternalPaneApplied).toHaveBeenCalledTimes(3);
    expect(onExternalPaneApplied).toHaveBeenLastCalledWith("issues");

    // 3. externalPaneRequest={pane:"pullRequests"} 且编辑表单有未保存改动：弹窗点「取消」保留表单且不调用 onExternalPaneApplied；确认后关闭并调用
    await user.click(
      screen.getByRole("button", { name: "Editable backlog issue" }),
    );
    await user.click(await screen.findByRole("button", { name: "编辑" }));
    const titleInput = await screen.findByRole("textbox", { name: "标题" });
    await user.clear(titleInput);
    await user.type(titleInput, "Unsaved external switch");

    view.rerender(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          externalPaneRequest={{ pane: "pullRequests", token: 4 }}
          onExternalPaneApplied={onExternalPaneApplied}
        />
      </I18nProvider>,
    );
    const cancelDialog = await screen.findByRole("dialog");
    await user.click(
      within(cancelDialog).getByRole("button", { name: "取消" }),
    );
    expect(screen.getByRole("textbox", { name: "标题" })).toHaveValue(
      "Unsaved external switch",
    );
    expect(onExternalPaneApplied).toHaveBeenCalledTimes(3);

    // 对外部请求 {pane:"issues"} 脏编辑取消同样保留表单；确认则关闭并回调
    const onCloseToParent = vi.fn();
    view.rerender(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          onCloseToParent={onCloseToParent}
          externalPaneRequest={{ pane: "issues", token: 5 }}
          onExternalPaneApplied={onExternalPaneApplied}
        />
      </I18nProvider>,
    );
    const cancelIssuesDialog = await screen.findByRole("dialog");
    await user.click(
      within(cancelIssuesDialog).getByRole("button", { name: "取消" }),
    );
    expect(screen.getByRole("textbox", { name: "标题" })).toHaveValue(
      "Unsaved external switch",
    );
    expect(onCloseToParent).not.toHaveBeenCalled();
    expect(onExternalPaneApplied).toHaveBeenCalledTimes(3);

    view.rerender(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          onCloseToParent={onCloseToParent}
          externalPaneRequest={{ pane: "pullRequests", token: 6 }}
          onExternalPaneApplied={onExternalPaneApplied}
        />
      </I18nProvider>,
    );
    const confirmPrDialog = await screen.findByRole("dialog");
    await user.click(
      within(confirmPrDialog).getByRole("button", { name: "放弃更改" }),
    );
    await waitFor(() => {
      expect(onExternalPaneApplied).toHaveBeenCalledTimes(4);
    });
    expect(onExternalPaneApplied).toHaveBeenLastCalledWith("pullRequests");
    view.unmount();

    // 4. 已在 pullRequests 态且 dialogMode == null 时，externalPaneRequest={pane:"pullRequests"} + onExternalPaneApplied 仍触发回调
    resetAllMocks();
    const onPrAlreadyApplied = vi.fn();
    const alreadyPrView = render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          requestedChangeRequest={{ provider: "github", number: 77 }}
          externalPaneRequest={{ pane: "pullRequests", token: 1 }}
          onExternalPaneApplied={onPrAlreadyApplied}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("heading", {
        name: "#77 · Persistent tab PR 77",
      }),
    ).toBeInTheDocument();
    expect(onPrAlreadyApplied).toHaveBeenCalledWith("pullRequests");
    alreadyPrView.unmount();

    // 5. externalPaneRequest={pane:"pullRequests"} 但省略 onExternalPaneApplied 时切到内部 Pull requests Tab
    resetAllMocks();
    render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity
          projectId={1}
          externalPaneRequest={{ pane: "pullRequests", token: 1 }}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("heading", { name: "Persistent tab PR" }),
    ).toBeInTheDocument();
  });
});
