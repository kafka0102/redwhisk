import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { listen } from "@tauri-apps/api/event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { DEFAULT_ISSUE_BOARD_STAGE_SETTINGS } from "../../../shared/issues/issue-stages";
import { makeIssueBoardRecord } from "../../../test/issue-fixture";
import { EMPTY_FORM } from "../issue-activity-types";
import {
  applyIssueRecovery,
  getIssueDetail,
  retryIssueCompletionWriteback,
} from "./issue-detail-commands";
import { refreshIssueLinkCapabilities } from "./issue-link-commands";
import { IssueReadOnlyPage } from "./issue-read-only-page";

const menuSpy = vi.hoisted(() => ({
  lastStageSettings: undefined as unknown,
}));

vi.mock("./issue-status-menu", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./issue-status-menu")>();
  const RealIssueStatusMenu = actual.IssueStatusMenu;
  return {
    ...actual,
    IssueStatusMenu: (props: Parameters<typeof RealIssueStatusMenu>[0]) => {
      menuSpy.lastStageSettings = props.stageSettings;
      return RealIssueStatusMenu(props);
    },
  };
});

vi.mock("./issue-link-commands", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./issue-link-commands")>();
  return {
    ...actual,
    refreshIssueLinkCapabilities: vi.fn(),
  };
});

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

vi.mock("../../settings/settings-commands", () => ({
  listProjectLabels: vi.fn(async () => ({ labels: [] })),
}));

const applyIssueRecoveryMock = vi.mocked(applyIssueRecovery);
const getIssueDetailMock = vi.mocked(getIssueDetail);
const retryIssueCompletionWritebackMock = vi.mocked(
  retryIssueCompletionWriteback,
);

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("IssueReadOnlyPage stageSettings 默认值与透传隔离", () => {
  beforeEach(() => {
    menuSpy.lastStageSettings = undefined;
    applyIssueRecoveryMock.mockReset();
    retryIssueCompletionWritebackMock.mockReset();
    getIssueDetailMock.mockReset();
    getIssueDetailMock.mockResolvedValue({
      projection: null,
      linkedChangeRequests: [],
      writebackPending: false,
      writebackError: null,
      unavailableBanner: null,
      links: [],
      availableSources: [],
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("省略 stageSettings 时默认传出 7 阶段配置并展示全部 7 个状态选项，传入裁剪配置时相应裁剪", async () => {
    const user = userEvent.setup();
    const issue = makeIssueBoardRecord({
      id: 201,
      number: 201,
      status: "backlog",
      title: "Readonly Stage Menu",
    });

    const defaultView = render(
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

    await waitFor(() => {
      expect(menuSpy.lastStageSettings).toEqual(
        DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
      );
    });
    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual([
      "待规划",
      "待办",
      "进行中",
      "待验收",
      "已阻塞",
      "已完成",
      "已取消",
    ]);
    defaultView.unmount();

    const trimmedSettings = {
      enablePlanningStage: false,
      enableBlockedStage: false,
      enableCancelledStage: false,
    };
    render(
      <I18nProvider fixedLocale="zh">
        <IssueReadOnlyPage
          canOpenAgentsActivity={false}
          errorMessage={null}
          form={EMPTY_FORM}
          hasLinkedSession={false}
          isSaving={false}
          selectedIssue={issue}
          stageSettings={trimmedSettings}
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
      expect(menuSpy.lastStageSettings).toEqual(trimmedSettings);
    });
    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["待办", "进行中", "待验收", "已完成"]);
  });

  it("精简顶栏无主运行按钮且展示来源标与状态徽标，右侧执行状态为唯一主按钮并受状态与 onRunIssue 门控", async () => {
    const user = userEvent.setup();
    const onRunIssue = vi.fn();
    const planningIssue = makeIssueBoardRecord({
      id: 202,
      number: 202,
      projectId: 3,
      status: "planning",
      title: "Planning Readonly Task",
    });

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssueReadOnlyPage
          canOpenAgentsActivity={false}
          errorMessage={null}
          form={EMPTY_FORM}
          hasLinkedSession={false}
          isSaving={false}
          selectedIssue={planningIssue}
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

    const header = document.querySelector("header.issue-surface-header")!;
    expect(
      within(header as HTMLElement).queryByRole("button", { name: "运行" }),
    ).toBeNull();
    expect(
      within(header as HTMLElement).queryByRole("button", { name: "启动执行" }),
    ).toBeNull();
    expect(header.querySelector(".issue-source-mark")).not.toBeNull();
    expect(
      header.querySelector(".issue-detail-heading__status-badge"),
    ).toHaveTextContent("待规划");
    expect(screen.queryByRole("button", { name: "启动执行" })).toBeNull();
    expect(
      within(screen.getByRole("region", { name: "远端 Issue" })).getByText(
        "#3",
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "关联远端" }));
    const defaultLinkDialog = await screen.findByRole("dialog");
    expect(
      within(defaultLinkDialog).queryByRole("button", {
        name: "前往项目 Issue 设置",
      }),
    ).toBeNull();
    await user.click(
      within(defaultLinkDialog).getByRole("button", { name: "关闭" }),
    );

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueReadOnlyPage
          canOpenAgentsActivity={false}
          errorMessage={null}
          form={EMPTY_FORM}
          hasLinkedSession={false}
          isSaving={false}
          selectedIssue={planningIssue}
          onAdvanceStatus={vi.fn()}
          onBack={vi.fn()}
          onDeleteIssue={vi.fn()}
          onDownloadAttachment={vi.fn()}
          onEditIssue={vi.fn()}
          onOpenLinkedSession={vi.fn()}
          onPreviewAttachment={vi.fn()}
          onRunIssue={onRunIssue}
        />
      </I18nProvider>,
    );

    expect(
      within(header as HTMLElement).queryByRole("button", { name: "运行" }),
    ).toBeNull();
    const side = document.querySelector(".issue-page__side")!;
    await user.click(
      within(side as HTMLElement).getByRole("button", { name: "启动执行" }),
    );
    expect(onRunIssue).toHaveBeenCalledTimes(1);

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueReadOnlyPage
          canOpenAgentsActivity={false}
          errorMessage={null}
          form={EMPTY_FORM}
          hasLinkedSession={false}
          isSaving={false}
          selectedIssue={{ ...planningIssue, status: "cancelled" }}
          onAdvanceStatus={vi.fn()}
          onBack={vi.fn()}
          onDeleteIssue={vi.fn()}
          onDownloadAttachment={vi.fn()}
          onEditIssue={vi.fn()}
          onOpenLinkedSession={vi.fn()}
          onPreviewAttachment={vi.fn()}
          onRunIssue={onRunIssue}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("button", { name: "启动执行" })).toBeNull();
  });

  it("透传 projectName 与 onOpenProjectSettings，且切换 Issue 时重置评论草稿", async () => {
    const user = userEvent.setup();
    const onOpenProjectSettings = vi.fn();
    const firstIssue = makeIssueBoardRecord({
      id: 301,
      number: 301,
      projectId: 5,
      status: "review",
      title: "First Issue",
    });
    const secondIssue = makeIssueBoardRecord({
      id: 302,
      number: 302,
      projectId: 5,
      status: "review",
      title: "Second Issue",
    });

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssueReadOnlyPage
          canOpenAgentsActivity={false}
          errorMessage={null}
          form={EMPTY_FORM}
          hasLinkedSession={false}
          isSaving={false}
          projectName="AlphaRepo"
          selectedIssue={firstIssue}
          onAdvanceStatus={vi.fn()}
          onBack={vi.fn()}
          onDeleteIssue={vi.fn()}
          onDownloadAttachment={vi.fn()}
          onEditIssue={vi.fn()}
          onOpenLinkedSession={vi.fn()}
          onOpenProjectSettings={onOpenProjectSettings}
          onPreviewAttachment={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      within(screen.getByRole("region", { name: "远端 Issue" })).getByText(
        "AlphaRepo",
      ),
    ).toBeInTheDocument();

    const commentInput = screen.getByPlaceholderText("追加评论…");
    await user.type(commentInput, "未提交的草稿");
    expect(commentInput).toHaveValue("未提交的草稿");

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueReadOnlyPage
          canOpenAgentsActivity={false}
          errorMessage={null}
          form={EMPTY_FORM}
          hasLinkedSession={false}
          isSaving={false}
          projectName="AlphaRepo"
          selectedIssue={secondIssue}
          onAdvanceStatus={vi.fn()}
          onBack={vi.fn()}
          onDeleteIssue={vi.fn()}
          onDownloadAttachment={vi.fn()}
          onEditIssue={vi.fn()}
          onOpenLinkedSession={vi.fn()}
          onOpenProjectSettings={onOpenProjectSettings}
          onPreviewAttachment={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getByPlaceholderText("追加评论…")).toHaveValue("");
    await user.click(screen.getByRole("button", { name: "关联远端" }));
    const linkDialog = await screen.findByRole("dialog");
    await user.click(
      within(linkDialog).getByRole("button", { name: "前往项目 Issue 设置" }),
    );
    expect(onOpenProjectSettings).toHaveBeenCalledTimes(1);
  });

  it("切换 selectedIssue 时重置关闭 Issue A 已打开的 + 关联远端弹窗", async () => {
    const user = userEvent.setup();
    const issueA = makeIssueBoardRecord({
      id: 311,
      number: 311,
      projectId: 5,
      status: "review",
      title: "Issue A",
    });
    const issueB = makeIssueBoardRecord({
      id: 312,
      number: 312,
      projectId: 5,
      status: "review",
      title: "Issue B",
    });

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssueReadOnlyPage
          canOpenAgentsActivity={false}
          errorMessage={null}
          form={EMPTY_FORM}
          hasLinkedSession={false}
          isSaving={false}
          selectedIssue={issueA}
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

    await user.click(screen.getByRole("button", { name: "关联远端" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueReadOnlyPage
          canOpenAgentsActivity={false}
          errorMessage={null}
          form={EMPTY_FORM}
          hasLinkedSession={false}
          isSaving={false}
          selectedIssue={issueB}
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

    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("挂起 applyIssueRecovery 期间切换 selectedIssue（A -> B -> A），旧请求后解析不会覆盖新详情", async () => {
    const user = userEvent.setup();
    const issueA = makeIssueBoardRecord({
      id: 401,
      number: 401,
      projectId: 6,
      status: "review",
      title: "Recovery Issue A",
    });
    const issueB = makeIssueBoardRecord({
      id: 402,
      number: 402,
      projectId: 6,
      status: "review",
      title: "Recovery Issue B",
    });
    const recoveryDeferred = createDeferred<{
      projection: null;
      linkedChangeRequests: [];
      writebackPending: boolean;
      writebackError: null;
      unavailableBanner: {
        actions: Array<"keep_local" | "unlink" | "retry">;
        showsDeleteConfirmation: boolean;
      };
      links: [];
      availableSources: [];
    }>();

    getIssueDetailMock
      .mockResolvedValueOnce({
        projection: null,
        linkedChangeRequests: [],
        writebackPending: false,
        writebackError: null,
        unavailableBanner: {
          actions: ["retry"],
          showsDeleteConfirmation: false,
        },
        links: [],
        availableSources: [],
      })
      .mockResolvedValueOnce({
        projection: null,
        linkedChangeRequests: [],
        writebackPending: false,
        writebackError: null,
        unavailableBanner: null,
        links: [],
        availableSources: [],
      })
      .mockResolvedValueOnce({
        projection: {
          provider: "github",
          repo: "acme/fresh-recovery",
          externalUrl: "https://github.com/acme/fresh-recovery/issues/401",
          remoteState: "open",
          authorLogin: "alice",
          assignees: [],
          labels: [],
        },
        linkedChangeRequests: [],
        writebackPending: false,
        writebackError: null,
        unavailableBanner: null,
        links: [],
        availableSources: [],
      });
    applyIssueRecoveryMock.mockReturnValueOnce(recoveryDeferred.promise);

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssueReadOnlyPage
          canOpenAgentsActivity={false}
          errorMessage={null}
          form={EMPTY_FORM}
          hasLinkedSession={false}
          isSaving={false}
          selectedIssue={issueA}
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

    const retryButton = await screen.findByRole("button", { name: "重试" });
    await user.click(retryButton);
    expect(applyIssueRecoveryMock).toHaveBeenCalledTimes(1);

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueReadOnlyPage
          canOpenAgentsActivity={false}
          errorMessage={null}
          form={EMPTY_FORM}
          hasLinkedSession={false}
          isSaving={false}
          selectedIssue={issueB}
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
      expect(getIssueDetailMock).toHaveBeenCalledTimes(2);
    });

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueReadOnlyPage
          canOpenAgentsActivity={false}
          errorMessage={null}
          form={EMPTY_FORM}
          hasLinkedSession={false}
          isSaving={false}
          selectedIssue={issueA}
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

    const githubCard = await screen.findByRole("region", {
      name: "GitHub Issue",
    });
    expect(
      within(githubCard).getByText("acme/fresh-recovery"),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("这条远程 Issue 目前不可用，本地副本还在。"),
    ).toBeNull();

    await act(async () => {
      recoveryDeferred.resolve({
        projection: null,
        linkedChangeRequests: [],
        writebackPending: false,
        writebackError: null,
        unavailableBanner: {
          actions: ["keep_local"],
          showsDeleteConfirmation: false,
        },
        links: [],
        availableSources: [],
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(
      within(screen.getByRole("region", { name: "GitHub Issue" })).getByText(
        "acme/fresh-recovery",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("这条远程 Issue 目前不可用，本地副本还在。"),
    ).toBeNull();
  });

  it("挂起 retryIssueCompletionWriteback 期间切换 selectedIssue（A -> B -> A），旧写回重试后解析不会覆盖新详情", async () => {
    const user = userEvent.setup();
    const issueA = makeIssueBoardRecord({
      id: 411,
      number: 411,
      projectId: 7,
      status: "completed",
      title: "Writeback Issue A",
    });
    const issueB = makeIssueBoardRecord({
      id: 412,
      number: 412,
      projectId: 7,
      status: "completed",
      title: "Writeback Issue B",
    });
    const retryDeferred = createDeferred<void>();

    getIssueDetailMock
      .mockResolvedValueOnce({
        projection: {
          provider: "github",
          repo: "acme/stale-writeback",
          externalUrl: "https://github.com/acme/stale-writeback/issues/411",
          remoteState: "open",
          authorLogin: "alice",
          assignees: [],
          labels: [],
        },
        linkedChangeRequests: [],
        writebackPending: true,
        writebackError: null,
        unavailableBanner: null,
        links: [],
        availableSources: [],
      })
      .mockResolvedValueOnce({
        projection: null,
        linkedChangeRequests: [],
        writebackPending: false,
        writebackError: null,
        unavailableBanner: null,
        links: [],
        availableSources: [],
      })
      .mockResolvedValueOnce({
        projection: {
          provider: "github",
          repo: "acme/fresh-writeback",
          externalUrl: "https://github.com/acme/fresh-writeback/issues/411",
          remoteState: "closed",
          authorLogin: "alice",
          assignees: [],
          labels: [],
        },
        linkedChangeRequests: [],
        writebackPending: false,
        writebackError: null,
        unavailableBanner: null,
        links: [],
        availableSources: [],
      })
      .mockResolvedValueOnce({
        projection: {
          provider: "github",
          repo: "acme/stale-writeback",
          externalUrl: "https://github.com/acme/stale-writeback/issues/411",
          remoteState: "open",
          authorLogin: "alice",
          assignees: [],
          labels: [],
        },
        linkedChangeRequests: [],
        writebackPending: true,
        writebackError: null,
        unavailableBanner: null,
        links: [],
        availableSources: [],
      });
    retryIssueCompletionWritebackMock.mockReturnValueOnce(
      retryDeferred.promise,
    );

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssueReadOnlyPage
          canOpenAgentsActivity={false}
          errorMessage={null}
          form={EMPTY_FORM}
          hasLinkedSession={false}
          isSaving={false}
          selectedIssue={issueA}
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

    const retryWritebackButton = await screen.findByRole("button", {
      name: "重试写回",
    });
    await user.click(retryWritebackButton);
    expect(retryIssueCompletionWritebackMock).toHaveBeenCalledTimes(1);

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueReadOnlyPage
          canOpenAgentsActivity={false}
          errorMessage={null}
          form={EMPTY_FORM}
          hasLinkedSession={false}
          isSaving={false}
          selectedIssue={issueB}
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
      expect(getIssueDetailMock).toHaveBeenCalledTimes(2);
    });

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueReadOnlyPage
          canOpenAgentsActivity={false}
          errorMessage={null}
          form={EMPTY_FORM}
          hasLinkedSession={false}
          isSaving={false}
          selectedIssue={issueA}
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

    const githubCard = await screen.findByRole("region", {
      name: "GitHub Issue",
    });
    expect(
      within(githubCard).getByText("acme/fresh-writeback"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "重试写回" })).toBeNull();

    await act(async () => {
      retryDeferred.resolve(undefined);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(
      within(screen.getByRole("region", { name: "GitHub Issue" })).getByText(
        "acme/fresh-writeback",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "重试写回" })).toBeNull();
  });

  it("写回重试后的 getIssueDetail 挂起期间切换 selectedIssue，旧详情响应不会覆盖新 Issue", async () => {
    const user = userEvent.setup();
    const issueA = makeIssueBoardRecord({
      id: 421,
      number: 421,
      projectId: 8,
      status: "completed",
      title: "Followup Issue A",
    });
    const issueB = makeIssueBoardRecord({
      id: 422,
      number: 422,
      projectId: 8,
      status: "completed",
      title: "Followup Issue B",
    });
    const followupDetailDeferred = createDeferred<{
      projection: {
        provider: string;
        repo: string;
        externalUrl: string;
        remoteState: string;
        authorLogin: string | null;
        assignees: string[];
        labels: string[];
      };
      linkedChangeRequests: [];
      writebackPending: boolean;
      writebackError: null;
      unavailableBanner: null;
      links: [];
      availableSources: [];
    }>();

    getIssueDetailMock
      .mockResolvedValueOnce({
        projection: {
          provider: "github",
          repo: "acme/issue-a",
          externalUrl: "https://github.com/acme/issue-a/issues/421",
          remoteState: "open",
          authorLogin: "alice",
          assignees: [],
          labels: [],
        },
        linkedChangeRequests: [],
        writebackPending: true,
        writebackError: null,
        unavailableBanner: null,
        links: [],
        availableSources: [],
      })
      .mockReturnValueOnce(followupDetailDeferred.promise)
      .mockResolvedValueOnce({
        projection: {
          provider: "github",
          repo: "acme/issue-b",
          externalUrl: "https://github.com/acme/issue-b/issues/422",
          remoteState: "closed",
          authorLogin: "bob",
          assignees: [],
          labels: [],
        },
        linkedChangeRequests: [],
        writebackPending: false,
        writebackError: null,
        unavailableBanner: null,
        links: [],
        availableSources: [],
      });
    retryIssueCompletionWritebackMock.mockResolvedValueOnce(undefined);

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssueReadOnlyPage
          canOpenAgentsActivity={false}
          errorMessage={null}
          form={EMPTY_FORM}
          hasLinkedSession={false}
          isSaving={false}
          selectedIssue={issueA}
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

    const retryWritebackButton = await screen.findByRole("button", {
      name: "重试写回",
    });
    await user.click(retryWritebackButton);

    await waitFor(() => {
      expect(getIssueDetailMock).toHaveBeenCalledTimes(2);
    });

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueReadOnlyPage
          canOpenAgentsActivity={false}
          errorMessage={null}
          form={EMPTY_FORM}
          hasLinkedSession={false}
          isSaving={false}
          selectedIssue={issueB}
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

    const githubCardB = await screen.findByRole("region", {
      name: "GitHub Issue",
    });
    expect(within(githubCardB).getByText("acme/issue-b")).toBeInTheDocument();

    await act(async () => {
      followupDetailDeferred.resolve({
        projection: {
          provider: "github",
          repo: "acme/issue-a",
          externalUrl: "https://github.com/acme/issue-a/issues/421",
          remoteState: "closed",
          authorLogin: "alice",
          assignees: [],
          labels: [],
        },
        linkedChangeRequests: [],
        writebackPending: false,
        writebackError: null,
        unavailableBanner: null,
        links: [],
        availableSources: [],
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(
      within(screen.getByRole("region", { name: "GitHub Issue" })).getByText(
        "acme/issue-b",
      ),
    ).toBeInTheDocument();
  });

  it("selectedIssue=null 安全渲染，且仅当 issue-detail-changed 匹配当前 issueId 与 epoch 时才更新详情", async () => {
    const issueA = makeIssueBoardRecord({
      id: 431,
      number: 431,
      projectId: 9,
      status: "running",
      title: "Event Issue A",
    });
    const issueB = makeIssueBoardRecord({
      id: 432,
      number: 432,
      projectId: 9,
      status: "running",
      title: "Event Issue B",
    });
    const staleDeferred = createDeferred<{
      projection: {
        provider: string;
        repo: string;
        externalUrl: string;
        remoteState: string;
        authorLogin: string | null;
        assignees: string[];
        labels: string[];
      };
      linkedChangeRequests: [];
      writebackPending: boolean;
      writebackError: null;
      unavailableBanner: null;
      links: [];
      availableSources: [];
    }>();

    getIssueDetailMock
      .mockResolvedValueOnce({
        projection: {
          provider: "github",
          repo: "acme/initial-a",
          externalUrl: "https://github.com/acme/initial-a/issues/431",
          remoteState: "open",
          authorLogin: "alice",
          assignees: [],
          labels: [],
        },
        linkedChangeRequests: [],
        writebackPending: false,
        writebackError: null,
        unavailableBanner: null,
        links: [],
        availableSources: [],
      })
      .mockResolvedValueOnce({
        projection: {
          provider: "github",
          repo: "acme/updated-a",
          externalUrl: "https://github.com/acme/updated-a/issues/431",
          remoteState: "open",
          authorLogin: "alice",
          assignees: [],
          labels: [],
        },
        linkedChangeRequests: [],
        writebackPending: false,
        writebackError: null,
        unavailableBanner: null,
        links: [],
        availableSources: [],
      })
      .mockRejectedValueOnce(new Error("bg refresh failed"))
      .mockReturnValueOnce(staleDeferred.promise)
      .mockResolvedValueOnce({
        projection: {
          provider: "github",
          repo: "acme/initial-b",
          externalUrl: "https://github.com/acme/initial-b/issues/432",
          remoteState: "open",
          authorLogin: "bob",
          assignees: [],
          labels: [],
        },
        linkedChangeRequests: [],
        writebackPending: false,
        writebackError: null,
        unavailableBanner: null,
        links: [],
        availableSources: [],
      });

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssueReadOnlyPage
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

    const detailHandlers = vi
      .mocked(listen)
      .mock.calls.filter(([name]) => name === "issue-detail-changed")
      .map(([, cb]) => cb as (event: { payload: unknown }) => void);
    const emitDetailChanged = (payload: unknown) => {
      for (const cb of detailHandlers) {
        cb({ payload });
      }
    };

    emitDetailChanged({ issueId: 431 });
    expect(getIssueDetailMock).not.toHaveBeenCalled();

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueReadOnlyPage
          canOpenAgentsActivity={false}
          errorMessage={null}
          form={EMPTY_FORM}
          hasLinkedSession={false}
          isSaving={false}
          selectedIssue={issueA}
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

    expect(
      await within(
        await screen.findByRole("region", { name: "GitHub Issue" }),
      ).findByText("acme/initial-a"),
    ).toBeInTheDocument();

    emitDetailChanged({ issueId: 999 });
    expect(getIssueDetailMock).toHaveBeenCalledTimes(1);

    emitDetailChanged({ issueId: 431 });
    expect(
      await within(
        await screen.findByRole("region", { name: "GitHub Issue" }),
      ).findByText("acme/updated-a"),
    ).toBeInTheDocument();

    emitDetailChanged({ issueId: 431 });
    await waitFor(() => expect(getIssueDetailMock).toHaveBeenCalledTimes(3));

    emitDetailChanged({ issueId: 431 });
    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueReadOnlyPage
          canOpenAgentsActivity={false}
          errorMessage={null}
          form={EMPTY_FORM}
          hasLinkedSession={false}
          isSaving={false}
          selectedIssue={issueB}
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

    expect(
      await within(
        await screen.findByRole("region", { name: "GitHub Issue" }),
      ).findByText("acme/initial-b"),
    ).toBeInTheDocument();

    await act(async () => {
      staleDeferred.resolve({
        projection: {
          provider: "github",
          repo: "acme/stale-a",
          externalUrl: "https://github.com/acme/stale-a/issues/431",
          remoteState: "closed",
          authorLogin: "alice",
          assignees: [],
          labels: [],
        },
        linkedChangeRequests: [],
        writebackPending: false,
        writebackError: null,
        unavailableBanner: null,
        links: [],
        availableSources: [],
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(
      within(screen.getByRole("region", { name: "GitHub Issue" })).getByText(
        "acme/initial-b",
      ),
    ).toBeInTheDocument();
  });

  it("详情页点击 read_only 链接的「只读 · 刷新」后通过 onRefreshDetail 重拉详情", async () => {
    const user = userEvent.setup();
    const issue = makeIssueBoardRecord({
      id: 441,
      number: 441,
      projectId: 11,
      status: "running",
      title: "Link Refresh Issue",
    });
    vi.mocked(refreshIssueLinkCapabilities).mockResolvedValue({
      id: 91,
      trackerKind: "github",
      trackerInstance: "github.com",
      scope: "acme/repo",
      externalId: "441",
      externalNumber: 441,
      externalKey: "GH #441",
      externalUrl: "https://github.com/acme/repo/issues/441",
      role: "origin",
      remoteLifecycle: "started",
      remoteStatusRaw: "open",
      remoteRevision: "rev-2",
      authorLogin: "alice",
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
      syncedAt: 2,
    });
    getIssueDetailMock
      .mockResolvedValueOnce({
        projection: null,
        linkedChangeRequests: [],
        writebackPending: false,
        writebackError: null,
        unavailableBanner: null,
        links: [
          {
            id: 91,
            trackerKind: "github",
            trackerInstance: "github.com",
            scope: "acme/repo",
            externalId: "441",
            externalNumber: 441,
            externalKey: "GH #441",
            externalUrl: "https://github.com/acme/repo/issues/441",
            role: "origin",
            remoteLifecycle: "started",
            remoteStatusRaw: "open",
            remoteRevision: "rev-1",
            authorLogin: "alice",
            assignees: [],
            labels: [],
            textSync: "pull",
            progressMode: "off",
            syncStatus: "read_only",
            canWrite: false,
            canEditComment: false,
            pendingOutboxCount: 0,
            failedOutboxCount: 0,
            lastOutboxError: null,
            syncedAt: 1,
          },
        ],
        availableSources: [],
      })
      .mockResolvedValueOnce({
        projection: null,
        linkedChangeRequests: [],
        writebackPending: false,
        writebackError: null,
        unavailableBanner: null,
        links: [
          {
            id: 91,
            trackerKind: "github",
            trackerInstance: "github.com",
            scope: "acme/repo",
            externalId: "441",
            externalNumber: 441,
            externalKey: "GH #441",
            externalUrl: "https://github.com/acme/repo/issues/441",
            role: "origin",
            remoteLifecycle: "started",
            remoteStatusRaw: "open",
            remoteRevision: "rev-2",
            authorLogin: "alice",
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
            syncedAt: 2,
          },
        ],
        availableSources: [],
      });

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

    const refreshBtn = await screen.findByRole("button", {
      name: "只读 · 刷新",
    });
    await user.click(refreshBtn);

    await waitFor(() => {
      expect(refreshIssueLinkCapabilities).toHaveBeenCalledWith({
        projectId: 11,
        issueId: 441,
        linkId: 91,
      });
    });
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "只读 · 刷新" })).toBeNull();
    });
    expect(getIssueDetailMock).toHaveBeenCalledTimes(2);
  });
});
