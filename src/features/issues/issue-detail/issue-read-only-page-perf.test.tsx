import { listen } from "@tauri-apps/api/event";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { TFunction } from "i18next";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ProjectLabelRecord } from "../../../shared/commands/label-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeIssueBoardRecord } from "../../../test/issue-fixture";
import type { IssueRecord } from "../issue-commands";
import { EMPTY_FORM } from "../issue-activity-types";
import { useIssueLabelCatalog } from "../use-issue-label-catalog";
import {
  getIssueDetail,
  refreshIssueRemoteAvailability,
  type IssueDetailRecord,
} from "./issue-detail-commands";
import { IssueReadOnlyPage } from "./issue-read-only-page";

const listProjectLabelsMock = vi.hoisted(() => vi.fn());

vi.mock("./issue-detail-commands", () => ({
  applyIssueRecovery: vi.fn(),
  getIssueDetail: vi.fn(),
  refreshIssueRemoteAvailability: vi.fn(),
  retryIssueCompletionWriteback: vi.fn(),
}));

vi.mock("../issue-commands", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../issue-commands")>();
  return {
    ...actual,
    getIssueTimeline: vi.fn(async () => ({ entries: [] })),
  };
});

vi.mock("../../settings/settings-commands", () => ({
  listProjectLabels: listProjectLabelsMock,
}));

const getIssueDetailMock = vi.mocked(getIssueDetail);
const refreshMock = vi.mocked(refreshIssueRemoteAvailability);

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeReadOnlyPageElement(selectedIssue: IssueRecord | null) {
  return (
    <I18nProvider fixedLocale="zh">
      <IssueReadOnlyPage
        availableLabels={providedLabels}
        canOpenAgentsActivity={false}
        errorMessage={null}
        form={EMPTY_FORM}
        hasLinkedSession={false}
        isSaving={false}
        selectedIssue={selectedIssue}
        onAdvanceStatus={vi.fn()}
        onBack={vi.fn()}
        onDeleteIssue={vi.fn()}
        onDownloadAttachment={vi.fn()}
        onEditIssue={vi.fn()}
        onOpenLinkedSession={vi.fn()}
        onPreviewAttachment={vi.fn()}
      />
    </I18nProvider>
  );
}

function makeDetail(
  overrides: Partial<IssueDetailRecord> = {},
): IssueDetailRecord {
  return {
    projection: {
      provider: "github",
      repo: "acme/redwhisk",
      externalUrl: "https://github.com/acme/redwhisk/issues/101",
      remoteState: "open",
      authorLogin: "lin",
      assignees: [],
      labels: ["perf"],
    },
    linkedChangeRequests: [],
    writebackPending: false,
    writebackError: null,
    unavailableBanner: null,
    links: [],
    availableSources: [],
    ...overrides,
  };
}

const providedLabels: ProjectLabelRecord[] = [
  {
    id: 1,
    name: "perf",
    scope: "global",
    projectId: null,
    color: "#22c55e",
    workflowSkill: null,
    workflowIds: [],
    skillIds: [],
    del: 0,
  },
];

describe("IssueReadOnlyPage 性能与复用优化", () => {
  beforeEach(() => {
    getIssueDetailMock.mockReset().mockResolvedValue(makeDetail());
    refreshMock.mockReset().mockResolvedValue(makeDetail());
    listProjectLabelsMock.mockReset().mockResolvedValue({ labels: [] });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("传入 availableLabels 时复用父级标签且跳过 listProjectLabels（含空数组）", async () => {
    const issue = makeIssueBoardRecord({ id: 101, projectId: 1 });

    const view = render(
      <I18nProvider fixedLocale="zh">
        <IssueReadOnlyPage
          availableLabels={providedLabels}
          canOpenAgentsActivity={false}
          errorMessage={null}
          form={EMPTY_FORM}
          hasLinkedSession={false}
          isSaving={false}
          selectedIssue={issue}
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

    const chip = await screen.findByText("perf");
    expect(chip).toHaveStyle({ backgroundColor: "#22c55e" });
    expect(listProjectLabelsMock).not.toHaveBeenCalled();

    // 传入空数组 []（已定义）同样不回退请求 listProjectLabels
    view.rerender(
      <I18nProvider fixedLocale="zh">
        <IssueReadOnlyPage
          availableLabels={[]}
          canOpenAgentsActivity={false}
          errorMessage={null}
          form={EMPTY_FORM}
          hasLinkedSession={false}
          isSaving={false}
          selectedIssue={issue}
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

    await waitFor(() => {
      const updatedChip = screen.getByText("perf");
      expect(updatedChip.getAttribute("style") ?? "").not.toMatch(
        /background/i,
      );
    });
    expect(listProjectLabelsMock).not.toHaveBeenCalled();
  });

  it("省略 availableLabels 时回退调用 listProjectLabels 并应用目录颜色", async () => {
    listProjectLabelsMock.mockResolvedValue({
      labels: [{ ...providedLabels[0], color: "#2563eb" }],
    });
    const issue = makeIssueBoardRecord({ id: 101, projectId: 1 });

    render(
      <I18nProvider fixedLocale="zh">
        <IssueReadOnlyPage
          canOpenAgentsActivity={false}
          errorMessage={null}
          form={EMPTY_FORM}
          hasLinkedSession={false}
          isSaving={false}
          selectedIssue={issue}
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

    const chip = await screen.findByText("perf");
    await waitFor(() => {
      expect(chip).toHaveStyle({ backgroundColor: "#2563eb" });
    });
    expect(listProjectLabelsMock).toHaveBeenCalledTimes(1);
  });

  it("同 projectId 与 id 更换 selectedIssue 对象引用时不重发请求，而 id/projectId 变化或事件到达时刷新", async () => {
    const initialIssue = makeIssueBoardRecord({
      id: 101,
      projectId: 1,
      title: "初始标题",
    });

    const view = render(
      <I18nProvider fixedLocale="zh">
        <IssueReadOnlyPage
          availableLabels={providedLabels}
          canOpenAgentsActivity={false}
          errorMessage={null}
          form={EMPTY_FORM}
          hasLinkedSession={false}
          isSaving={false}
          selectedIssue={initialIssue}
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

    await screen.findByText("perf");
    await act(async () => {
      await Promise.resolve();
    });
    expect(getIssueDetailMock).toHaveBeenCalledTimes(1);
    expect(refreshMock).toHaveBeenCalledTimes(1);

    const updatedRefIssue = makeIssueBoardRecord({
      id: 101,
      projectId: 1,
      title: "更新后标题",
    });

    view.rerender(
      <I18nProvider fixedLocale="zh">
        <IssueReadOnlyPage
          availableLabels={providedLabels}
          canOpenAgentsActivity={false}
          errorMessage={null}
          form={EMPTY_FORM}
          hasLinkedSession={false}
          isSaving={false}
          selectedIssue={updatedRefIssue}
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

    await waitFor(() => {
      expect(view.getByText("更新后标题")).toBeInTheDocument();
    });
    expect(getIssueDetailMock).toHaveBeenCalledTimes(1);
    expect(refreshMock).toHaveBeenCalledTimes(1);

    // ISSUE_DETAIL_CHANGED_EVENT 匹配当前 id 仍触发刷新，不匹配则忽略
    const detailListeners = vi
      .mocked(listen)
      .mock.calls.filter(([name]) => name === "issue-detail-changed")
      .map(([, cb]) => cb as (event: { payload: unknown }) => void);
    expect(detailListeners.length).toBeGreaterThan(0);

    getIssueDetailMock.mockResolvedValue(
      makeDetail({
        projection: {
          provider: "github",
          repo: "acme/redwhisk",
          externalUrl: "https://github.com/acme/redwhisk/issues/101",
          remoteState: "closed",
          authorLogin: "lin",
          assignees: [],
          labels: ["event-updated"],
        },
      }),
    );

    await act(async () => {
      for (const cb of detailListeners) {
        cb({ payload: { issueId: 999 } });
      }
      await Promise.resolve();
    });
    expect(getIssueDetailMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      for (const cb of detailListeners) {
        cb({ payload: { issueId: 101 } });
      }
    });
    expect(await screen.findByText("event-updated")).toBeInTheDocument();
    expect(getIssueDetailMock).toHaveBeenCalledTimes(2);

    // id 变化时重新拉取
    view.rerender(
      <I18nProvider fixedLocale="zh">
        <IssueReadOnlyPage
          availableLabels={providedLabels}
          canOpenAgentsActivity={false}
          errorMessage={null}
          form={EMPTY_FORM}
          hasLinkedSession={false}
          isSaving={false}
          selectedIssue={makeIssueBoardRecord({
            id: 102,
            projectId: 1,
            title: "新 ID 标题",
          })}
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

    await waitFor(() => {
      expect(view.getByText("新 ID 标题")).toBeInTheDocument();
    });
    expect(getIssueDetailMock).toHaveBeenCalledTimes(3);

    // projectId 变化时（即使 id 相同）重新拉取
    view.rerender(
      <I18nProvider fixedLocale="zh">
        <IssueReadOnlyPage
          availableLabels={providedLabels}
          canOpenAgentsActivity={false}
          errorMessage={null}
          form={EMPTY_FORM}
          hasLinkedSession={false}
          isSaving={false}
          selectedIssue={makeIssueBoardRecord({
            id: 102,
            projectId: 2,
            title: "新项目标题",
          })}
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

    await waitFor(() => {
      expect(view.getByText("新项目标题")).toBeInTheDocument();
    });
    expect(getIssueDetailMock).toHaveBeenCalledTimes(4);

    // selectedIssue 置为 null 安全回退且不额外发请求
    view.rerender(
      <I18nProvider fixedLocale="zh">
        <IssueReadOnlyPage
          availableLabels={providedLabels}
          canOpenAgentsActivity={false}
          errorMessage={null}
          form={EMPTY_FORM}
          hasLinkedSession={false}
          isSaving={false}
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
    expect(getIssueDetailMock).toHaveBeenCalledTimes(4);
  });

  it("next.projection 为 null 时不触发 refreshIssueRemoteAvailability", async () => {
    getIssueDetailMock.mockResolvedValue(makeDetail({ projection: null }));
    const issue = makeIssueBoardRecord({ id: 201, projectId: 1 });

    render(
      <I18nProvider fixedLocale="zh">
        <IssueReadOnlyPage
          availableLabels={providedLabels}
          canOpenAgentsActivity={false}
          errorMessage={null}
          form={EMPTY_FORM}
          hasLinkedSession={false}
          isSaving={false}
          selectedIssue={issue}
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

    await waitFor(() => {
      expect(getIssueDetailMock).toHaveBeenCalledTimes(1);
    });
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it("useIssueLabelCatalog 隔离 enabled 默认值、projectId 切换及 true->false 复位", async () => {
    const t = ((key: string) => key) as unknown as TFunction;

    // 1. enabled=false 不请求且保持空闲态
    const disabledHook = renderHook(() => {
      const ref = useRef(1);
      return useIssueLabelCatalog(1, ref, t, false);
    });
    expect(disabledHook.result.current).toEqual({
      availableLabels: [],
      labelsErrorMessage: null,
      isLoadingLabels: false,
    });
    expect(listProjectLabelsMock).not.toHaveBeenCalled();

    // 2. 省略 enabled 默认按 true 请求，切换 projectId 置 loading 并在完成后就绪，再切 enabled=false 复位空闲态
    let resolveFetch: (value: { labels: ProjectLabelRecord[] }) => void = () =>
      undefined;
    listProjectLabelsMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const { result, rerender } = renderHook(
      ({ projectId, enabled }: { projectId: number; enabled?: boolean }) => {
        const ref = useRef(projectId);
        ref.current = projectId;
        return useIssueLabelCatalog(projectId, ref, t, enabled);
      },
      {
        initialProps: {
          projectId: 1,
          enabled: undefined as boolean | undefined,
        },
      },
    );

    expect(listProjectLabelsMock).toHaveBeenCalledTimes(1);
    expect(result.current.isLoadingLabels).toBe(true);

    await act(async () => {
      resolveFetch({ labels: providedLabels });
      await Promise.resolve();
    });
    expect(result.current.isLoadingLabels).toBe(false);
    expect(result.current.availableLabels).toEqual(providedLabels);

    // 同 projectId 下由 enabled=true 切为 enabled=false：即使 labelsProjectId === projectId 仍复位空闲态
    rerender({ projectId: 1, enabled: false });
    expect(result.current).toEqual({
      availableLabels: [],
      labelsErrorMessage: null,
      isLoadingLabels: false,
    });

    // 恢复 enabled=true 并加载失败后切回 enabled=false：labelsErrorMessage 也复位为空闲态
    listProjectLabelsMock.mockRejectedValueOnce(new Error("label load boom"));
    rerender({ projectId: 1, enabled: true });
    await waitFor(() => {
      expect(result.current.labelsErrorMessage).toBe("label load boom");
    });
    rerender({ projectId: 1, enabled: false });
    expect(result.current).toEqual({
      availableLabels: [],
      labelsErrorMessage: null,
      isLoadingLabels: false,
    });

    listProjectLabelsMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        }),
    );
    rerender({ projectId: 1, enabled: true });
    await act(async () => {
      resolveFetch({ labels: providedLabels });
      await Promise.resolve();
    });

    // 切到 projectId=2 时 labelsProjectId !== projectId 立刻回到 loading 并清空旧可见列表
    rerender({ projectId: 2, enabled: undefined });
    expect(result.current.isLoadingLabels).toBe(true);
    expect(result.current.availableLabels).toEqual([]);
    expect(listProjectLabelsMock).toHaveBeenCalledTimes(4);

    // 在途期间切为 enabled=false：复位空闲态并丢弃迟到响应
    rerender({ projectId: 2, enabled: false });
    expect(result.current).toEqual({
      availableLabels: [],
      labelsErrorMessage: null,
      isLoadingLabels: false,
    });

    await act(async () => {
      resolveFetch({ labels: providedLabels });
      await Promise.resolve();
    });
    expect(result.current).toEqual({
      availableLabels: [],
      labelsErrorMessage: null,
      isLoadingLabels: false,
    });
  });

  it("selectedIssue null -> A 正常加载，且 A -> B(getIssueDetail pending) -> A 时 B 滞后详情绝不覆盖 A", async () => {
    const issueA = makeIssueBoardRecord({
      id: 301,
      number: 301,
      projectId: 1,
      title: "竞态任务 A",
      status: "running",
      source: "remote",
      provider: "github",
      externalNumber: 301,
    });
    const issueB = makeIssueBoardRecord({
      id: 302,
      number: 302,
      projectId: 1,
      title: "竞态任务 B",
      status: "running",
      source: "remote",
      provider: "github",
      externalNumber: 302,
    });

    const detailA1 = createDeferred<IssueDetailRecord>();
    const detailB = createDeferred<IssueDetailRecord>();
    const detailA2 = createDeferred<IssueDetailRecord>();
    const refreshA1 = createDeferred<IssueDetailRecord>();
    const refreshA2 = createDeferred<IssueDetailRecord>();

    getIssueDetailMock
      .mockReturnValueOnce(detailA1.promise)
      .mockReturnValueOnce(detailB.promise)
      .mockReturnValueOnce(detailA2.promise);
    refreshMock
      .mockReturnValueOnce(refreshA1.promise)
      .mockReturnValueOnce(refreshA2.promise);

    // 1. 先以 selectedIssue={null} 渲染，不发请求
    const view = render(makeReadOnlyPageElement(null));
    expect(getIssueDetailMock).not.toHaveBeenCalled();
    expect(refreshMock).not.toHaveBeenCalled();
    expect(screen.getByText("Issue 详情")).toBeInTheDocument();

    // 2. null -> A：正常发起 getIssueDetail 并就绪（含远端 projection）
    view.rerender(makeReadOnlyPageElement(issueA));
    expect(getIssueDetailMock).toHaveBeenCalledTimes(1);
    expect(getIssueDetailMock).toHaveBeenLastCalledWith({
      projectId: 1,
      issueId: 301,
    });

    await act(async () => {
      detailA1.resolve(
        makeDetail({
          projection: {
            provider: "github",
            repo: "acme/issue-a-v1",
            externalUrl: "https://github.com/acme/issue-a-v1/issues/301",
            remoteState: "open",
            authorLogin: "alice-v1",
            assignees: [],
            labels: ["label-a-v1"],
          },
        }),
      );
      await Promise.resolve();
    });

    expect(
      within(screen.getByRole("region", { name: "GitHub Issue" })).getByText(
        "acme/issue-a-v1",
      ),
    ).toBeInTheDocument();
    expect(refreshMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      refreshA1.resolve(
        makeDetail({
          projection: {
            provider: "github",
            repo: "acme/issue-a-v1-ready",
            externalUrl: "https://github.com/acme/issue-a-v1-ready/issues/301",
            remoteState: "open",
            authorLogin: "alice-v1-ready",
            assignees: [],
            labels: ["label-a-v1-ready"],
          },
        }),
      );
      await Promise.resolve();
    });

    expect(
      within(screen.getByRole("region", { name: "GitHub Issue" })).getByText(
        "acme/issue-a-v1-ready",
      ),
    ).toBeInTheDocument();

    // 3. A -> B(pending)：发起 B 请求但挂起 getIssueDetail，且立刻隔离旧 A 详情卡片
    view.rerender(makeReadOnlyPageElement(issueB));
    expect(getIssueDetailMock).toHaveBeenCalledTimes(2);
    expect(getIssueDetailMock).toHaveBeenLastCalledWith({
      projectId: 1,
      issueId: 302,
    });
    expect(screen.queryByText("acme/issue-a-v1-ready")).toBeNull();

    // 4. 在 B 未结算时切回 A（B(pending) -> A）：重新发起新的 A 请求并渲染 A 最新详情
    view.rerender(makeReadOnlyPageElement(issueA));
    expect(getIssueDetailMock).toHaveBeenCalledTimes(3);
    expect(getIssueDetailMock).toHaveBeenLastCalledWith({
      projectId: 1,
      issueId: 301,
    });

    await act(async () => {
      detailA2.resolve(
        makeDetail({
          projection: {
            provider: "github",
            repo: "acme/issue-a-v2",
            externalUrl: "https://github.com/acme/issue-a-v2/issues/301",
            remoteState: "open",
            authorLogin: "alice-v2",
            assignees: [],
            labels: ["label-a-v2"],
          },
        }),
      );
      await Promise.resolve();
    });

    expect(
      within(screen.getByRole("region", { name: "GitHub Issue" })).getByText(
        "acme/issue-a-v2",
      ),
    ).toBeInTheDocument();
    expect(refreshMock).toHaveBeenCalledTimes(2);
    expect(refreshMock).toHaveBeenLastCalledWith({
      issueId: 301,
      projectId: 1,
    });

    await act(async () => {
      refreshA2.resolve(
        makeDetail({
          projection: {
            provider: "github",
            repo: "acme/issue-a-v2-latest",
            externalUrl: "https://github.com/acme/issue-a-v2-latest/issues/301",
            remoteState: "closed",
            authorLogin: "alice-v2-latest",
            assignees: [],
            labels: ["label-a-v2-latest"],
          },
        }),
      );
      await Promise.resolve();
    });

    expect(
      within(screen.getByRole("region", { name: "GitHub Issue" })).getByText(
        "acme/issue-a-v2-latest",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("label-a-v2-latest")).toBeInTheDocument();

    // 5. 滞后结算先前的 issueB getIssueDetail：绝不覆盖当前 A 详情，也不会补发 B 的 refresh
    await act(async () => {
      detailB.resolve(
        makeDetail({
          projection: {
            provider: "github",
            repo: "acme/issue-b-stale",
            externalUrl: "https://github.com/acme/issue-b-stale/issues/302",
            remoteState: "open",
            authorLogin: "bob-stale",
            assignees: [],
            labels: ["label-b-stale"],
          },
          unavailableBanner: {
            actions: ["retry"],
            showsDeleteConfirmation: false,
          },
        }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(
      within(screen.getByRole("region", { name: "GitHub Issue" })).getByText(
        "acme/issue-a-v2-latest",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("alice-v2-latest")).toBeInTheDocument();
    expect(screen.getByText("label-a-v2-latest")).toBeInTheDocument();
    expect(screen.queryByText("acme/issue-b-stale")).toBeNull();
    expect(screen.queryByText("bob-stale")).toBeNull();
    expect(screen.queryByText("label-b-stale")).toBeNull();
    expect(
      screen.queryByText("这条远程 Issue 目前不可用，本地副本还在。"),
    ).toBeNull();
    expect(refreshMock).toHaveBeenCalledTimes(2);
  });

  it("A -> B(refreshIssueRemoteAvailability pending) -> A 时旧的探测响应绝不覆盖 A 最新详情", async () => {
    const issueA = makeIssueBoardRecord({
      id: 311,
      number: 311,
      projectId: 1,
      title: "探测竞态任务 A",
      status: "running",
      source: "remote",
      provider: "github",
      externalNumber: 311,
    });
    const issueB = makeIssueBoardRecord({
      id: 312,
      number: 312,
      projectId: 1,
      title: "探测竞态任务 B",
      status: "running",
      source: "remote",
      provider: "github",
      externalNumber: 312,
    });

    const detailA1 = createDeferred<IssueDetailRecord>();
    const detailB = createDeferred<IssueDetailRecord>();
    const detailA2 = createDeferred<IssueDetailRecord>();
    const refreshA1 = createDeferred<IssueDetailRecord>();
    const refreshB = createDeferred<IssueDetailRecord>();
    const refreshA2 = createDeferred<IssueDetailRecord>();

    getIssueDetailMock
      .mockReturnValueOnce(detailA1.promise)
      .mockReturnValueOnce(detailB.promise)
      .mockReturnValueOnce(detailA2.promise);
    refreshMock
      .mockReturnValueOnce(refreshA1.promise)
      .mockReturnValueOnce(refreshB.promise)
      .mockReturnValueOnce(refreshA2.promise);

    // 1. A 就绪（含远端 projection），同时保留旧的 refreshA1 在途
    const view = render(makeReadOnlyPageElement(issueA));
    await act(async () => {
      detailA1.resolve(
        makeDetail({
          projection: {
            provider: "github",
            repo: "acme/issue-a-initial",
            externalUrl: "https://github.com/acme/issue-a-initial/issues/311",
            remoteState: "open",
            authorLogin: "alice-initial",
            assignees: [],
            labels: ["label-a-initial"],
          },
        }),
      );
      await Promise.resolve();
    });
    expect(
      within(screen.getByRole("region", { name: "GitHub Issue" })).getByText(
        "acme/issue-a-initial",
      ),
    ).toBeInTheDocument();
    expect(refreshMock).toHaveBeenCalledTimes(1);

    // 2. 切换至 B：getIssueDetail 就绪，B 的 refreshIssueRemoteAvailability 处于挂起态
    view.rerender(makeReadOnlyPageElement(issueB));
    await act(async () => {
      detailB.resolve(
        makeDetail({
          projection: {
            provider: "github",
            repo: "acme/issue-b-pending-refresh",
            externalUrl:
              "https://github.com/acme/issue-b-pending-refresh/issues/312",
            remoteState: "open",
            authorLogin: "bob-pending",
            assignees: [],
            labels: ["label-b-pending"],
          },
        }),
      );
      await Promise.resolve();
    });
    expect(
      within(screen.getByRole("region", { name: "GitHub Issue" })).getByText(
        "acme/issue-b-pending-refresh",
      ),
    ).toBeInTheDocument();
    expect(refreshMock).toHaveBeenCalledTimes(2);
    expect(refreshMock).toHaveBeenLastCalledWith({
      issueId: 312,
      projectId: 1,
    });

    // 3. 在 B 的 refreshIssueRemoteAvailability 未结算时切回 A，并渲染 A 最新详情
    view.rerender(makeReadOnlyPageElement(issueA));
    expect(getIssueDetailMock).toHaveBeenCalledTimes(3);
    expect(getIssueDetailMock).toHaveBeenLastCalledWith({
      projectId: 1,
      issueId: 311,
    });

    await act(async () => {
      detailA2.resolve(
        makeDetail({
          projection: {
            provider: "github",
            repo: "acme/issue-a-fresh",
            externalUrl: "https://github.com/acme/issue-a-fresh/issues/311",
            remoteState: "open",
            authorLogin: "alice-fresh",
            assignees: [],
            labels: ["label-a-fresh"],
          },
        }),
      );
      await Promise.resolve();
    });

    expect(
      within(screen.getByRole("region", { name: "GitHub Issue" })).getByText(
        "acme/issue-a-fresh",
      ),
    ).toBeInTheDocument();
    expect(refreshMock).toHaveBeenCalledTimes(3);
    expect(refreshMock).toHaveBeenLastCalledWith({
      issueId: 311,
      projectId: 1,
    });

    // 4. 先结算挂起的旧 B refresh 与旧 A1 refresh，均不得覆盖当前 A
    await act(async () => {
      refreshB.resolve(
        makeDetail({
          projection: {
            provider: "github",
            repo: "acme/issue-b-stale-refresh",
            externalUrl:
              "https://github.com/acme/issue-b-stale-refresh/issues/312",
            remoteState: "closed",
            authorLogin: "bob-stale-refresh",
            assignees: [],
            labels: ["label-b-stale-refresh"],
          },
          unavailableBanner: {
            actions: ["keep_local"],
            showsDeleteConfirmation: false,
          },
        }),
      );
      refreshA1.resolve(
        makeDetail({
          projection: {
            provider: "github",
            repo: "acme/issue-a-stale-refresh",
            externalUrl:
              "https://github.com/acme/issue-a-stale-refresh/issues/311",
            remoteState: "closed",
            authorLogin: "alice-stale-refresh",
            assignees: [],
            labels: ["label-a-stale-refresh"],
          },
        }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(
      within(screen.getByRole("region", { name: "GitHub Issue" })).getByText(
        "acme/issue-a-fresh",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("label-a-fresh")).toBeInTheDocument();
    expect(screen.queryByText("acme/issue-b-stale-refresh")).toBeNull();
    expect(screen.queryByText("label-b-stale-refresh")).toBeNull();
    expect(screen.queryByText("acme/issue-a-stale-refresh")).toBeNull();
    expect(screen.queryByText("label-a-stale-refresh")).toBeNull();
    expect(
      screen.queryByText("这条远程 Issue 目前不可用，本地副本还在。"),
    ).toBeNull();

    // 5. 最后当前 A 的最新 refresh 正常落地更新
    await act(async () => {
      refreshA2.resolve(
        makeDetail({
          projection: {
            provider: "github",
            repo: "acme/issue-a-fresh-latest",
            externalUrl:
              "https://github.com/acme/issue-a-fresh-latest/issues/311",
            remoteState: "closed",
            authorLogin: "alice-fresh-latest",
            assignees: [],
            labels: ["label-a-fresh-latest"],
          },
        }),
      );
      await Promise.resolve();
    });

    expect(
      within(screen.getByRole("region", { name: "GitHub Issue" })).getByText(
        "acme/issue-a-fresh-latest",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("alice-fresh-latest")).toBeInTheDocument();
    expect(screen.getByText("label-a-fresh-latest")).toBeInTheDocument();
  });
});
