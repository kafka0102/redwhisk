import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import type { ProjectIssueSourceSummary } from "./issue-detail-commands";
import {
  linkExistingRemoteIssue,
  previewPublishIssueToRemote,
  publishIssueToRemote,
} from "./issue-link-commands";
import { IssueLinkPublishTab } from "./issue-link-publish-tab";
import { IssueLinkRemoteDialog } from "./issue-link-remote-dialog";

vi.mock("./issue-link-commands", () => ({
  previewPublishIssueToRemote: vi.fn(),
  publishIssueToRemote: vi.fn(),
  linkExistingRemoteIssue: vi.fn(),
}));

const SOURCES: ProjectIssueSourceSummary[] = [
  {
    id: 101,
    trackerKind: "github",
    trackerInstance: "github.com",
    scope: "acme/redwhisk",
    enabled: true,
    defaultProgressMode: "milestone_and_summary",
  },
  {
    id: 102,
    trackerKind: "gitlab",
    trackerInstance: "gitlab.com",
    scope: "acme/mirror",
    enabled: true,
    defaultProgressMode: "summary_only",
  },
];

describe("IssueLinkRemoteDialog", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("shows settings guidance when no enabled sources are available", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const onOpenProjectSettings = vi.fn();

    render(
      <I18nProvider fixedLocale="zh">
        <IssueLinkRemoteDialog
          availableSources={[
            {
              id: 1,
              trackerKind: "github",
              trackerInstance: "github.com",
              scope: "acme/disabled",
              enabled: false,
              defaultProgressMode: "off",
            },
          ]}
          issueId={10}
          open={true}
          projectId={1}
          onOpenChange={onOpenChange}
          onOpenProjectSettings={onOpenProjectSettings}
        />
      </I18nProvider>,
    );

    expect(previewPublishIssueToRemote).not.toHaveBeenCalled();
    await user.click(
      screen.getByRole("button", { name: "前往项目 Issue 设置" }),
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onOpenProjectSettings).toHaveBeenCalledTimes(1);
  });

  it("loads preview in publish tab and submits assignees and backfillProgressCard", async () => {
    const user = userEvent.setup();
    const onLinked = vi.fn();
    const onOpenChange = vi.fn();
    vi.mocked(previewPublishIssueToRemote).mockResolvedValue({
      title: "修复导出",
      body: "脱敏正文内容",
      labels: ["bug", "frontend"],
      assignees: ["alice"],
      attachmentsNote: "包含 1 个本地附件未上传",
      targetSource: SOURCES[0]!,
    });
    vi.mocked(publishIssueToRemote).mockResolvedValue({
      id: 99,
      trackerKind: "github",
      trackerInstance: "github.com",
      scope: "acme/redwhisk",
      externalId: "99",
      externalNumber: 99,
      externalKey: "GH #99",
      externalUrl: "https://github.com/acme/redwhisk/issues/99",
      role: "published",
      remoteLifecycle: "unstarted",
      remoteStatusRaw: "open",
      remoteRevision: "rev-1",
      authorLogin: "alice",
      assignees: ["alice"],
      labels: ["bug", "frontend"],
      textSync: "manual_push",
      progressMode: "milestone_and_summary",
      syncStatus: "healthy",
      canWrite: true,
      canEditComment: true,
      pendingOutboxCount: 0,
      failedOutboxCount: 0,
      lastOutboxError: null,
      syncedAt: 1,
    });

    render(
      <I18nProvider fixedLocale="zh">
        <IssueLinkRemoteDialog
          availableSources={SOURCES}
          issueId={10}
          open={true}
          projectId={1}
          onLinked={onLinked}
          onOpenChange={onOpenChange}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(previewPublishIssueToRemote).toHaveBeenCalledWith({
        projectId: 1,
        issueId: 10,
        sourceId: 101,
      });
    });

    expect(await screen.findByDisplayValue("修复导出")).toBeInTheDocument();
    expect(screen.getByDisplayValue("脱敏正文内容")).toBeInTheDocument();
    expect(screen.getByDisplayValue("alice")).toBeInTheDocument();
    expect(screen.getByText("包含 1 个本地附件未上传")).toBeInTheDocument();

    const backfillCheckbox = screen.getByRole("checkbox", {
      name: "同时补发进展卡",
    });
    expect(backfillCheckbox).not.toBeChecked();
    await user.click(backfillCheckbox);
    expect(backfillCheckbox).toBeChecked();

    await user.click(screen.getByRole("button", { name: "推送到远端" }));

    await waitFor(() => {
      expect(publishIssueToRemote).toHaveBeenCalledWith({
        projectId: 1,
        issueId: 10,
        sourceId: 101,
        title: "修复导出",
        body: "脱敏正文内容",
        assignees: ["alice"],
        labels: ["bug", "frontend"],
        backfillProgressCard: true,
      });
    });
    expect(onLinked).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("supports linking an existing remote issue with pull or manual_push strategy and surfaces error alert", async () => {
    const user = userEvent.setup();
    const onLinked = vi.fn();
    vi.mocked(previewPublishIssueToRemote).mockResolvedValue({
      title: "修复导出",
      body: "正文",
      labels: [],
      assignees: [],
      attachmentsNote: null,
      targetSource: SOURCES[0]!,
    });
    vi.mocked(linkExistingRemoteIssue)
      .mockRejectedValueOnce(new Error("remote unreachable"))
      .mockResolvedValueOnce({
        id: 88,
        trackerKind: "github",
        trackerInstance: "github.com",
        scope: "acme/redwhisk",
        externalId: "45",
        externalNumber: 45,
        externalKey: "GH #45",
        externalUrl: "https://github.com/acme/redwhisk/issues/45",
        role: "mirror",
        remoteLifecycle: "started",
        remoteStatusRaw: "open",
        remoteRevision: "rev-1",
        authorLogin: "bob",
        assignees: [],
        labels: [],
        textSync: "manual_push",
        progressMode: "milestone_and_summary",
        syncStatus: "healthy",
        canWrite: true,
        canEditComment: true,
        pendingOutboxCount: 0,
        failedOutboxCount: 0,
        lastOutboxError: null,
        syncedAt: 1,
      });

    render(
      <I18nProvider fixedLocale="zh">
        <IssueLinkRemoteDialog
          availableSources={SOURCES}
          issueId={10}
          open={true}
          projectId={1}
          onLinked={onLinked}
          onOpenChange={vi.fn()}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("tab", { name: "关联已有条目" }));

    const refInput = screen.getByLabelText("远端 Issue URL 或编号");
    await user.type(refInput, "#45");

    const pullRadio = screen.getByRole("radio", {
      name: "以远端为准（拉取覆盖本地）",
    });
    const manualPushRadio = screen.getByRole("radio", {
      name: "以本地为准（保留本地，手动推送）",
    });
    expect(pullRadio).toBeChecked();

    await user.click(screen.getByRole("button", { name: "确认关联" }));
    expect(linkExistingRemoteIssue).toHaveBeenNthCalledWith(1, {
      projectId: 1,
      issueId: 10,
      sourceId: 101,
      remoteRefOrUrl: "#45",
      conflictStrategy: "pull",
    });
    expect(await screen.findByRole("alert")).toBeInTheDocument();

    await user.click(manualPushRadio);
    await user.click(screen.getByRole("button", { name: "确认关联" }));
    await waitFor(() => {
      expect(linkExistingRemoteIssue).toHaveBeenNthCalledWith(2, {
        projectId: 1,
        issueId: 10,
        sourceId: 101,
        remoteRefOrUrl: "#45",
        conflictStrategy: "manual_push",
      });
    });
    expect(onLinked).toHaveBeenCalledTimes(1);
  });

  it("handles preview error, source switch, edited assignees, backfill=false, and busy lock on publish", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    let resolvePublish!: (
      value: Awaited<ReturnType<typeof publishIssueToRemote>>,
    ) => void;
    vi.mocked(previewPublishIssueToRemote)
      .mockRejectedValueOnce(new Error("preview failed"))
      .mockResolvedValueOnce({
        title: "原标题",
        body: "原正文",
        labels: [],
        assignees: ["alice"],
        attachmentsNote: null,
        targetSource: SOURCES[1]!,
      });
    vi.mocked(publishIssueToRemote).mockReturnValueOnce(
      new Promise((resolve) => {
        resolvePublish = resolve;
      }),
    );

    render(
      <I18nProvider fixedLocale="zh">
        <IssueLinkRemoteDialog
          availableSources={SOURCES}
          issueId={10}
          open={true}
          projectId={1}
          onOpenChange={onOpenChange}
        />
      </I18nProvider>,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "preview failed",
    );

    await user.click(screen.getByRole("combobox", { name: "目标来源" }));
    await user.click(
      await screen.findByRole("option", { name: "GitLab · acme/mirror" }),
    );

    await waitFor(() => {
      expect(previewPublishIssueToRemote).toHaveBeenLastCalledWith({
        projectId: 1,
        issueId: 10,
        sourceId: 102,
      });
    });

    const titleInput = await screen.findByLabelText("远端标题");
    const bodyInput = screen.getByLabelText("脱敏正文预览");
    const assigneesInput = screen.getByLabelText("指派人（逗号分隔）");
    await user.clear(titleInput);
    await user.type(titleInput, "改后标题");
    await user.clear(bodyInput);
    await user.type(bodyInput, "改后正文");
    await user.clear(assigneesInput);

    const submitBtn = screen.getByRole("button", { name: "推送到远端" });
    await user.click(submitBtn);
    expect(submitBtn).toBeDisabled();

    expect(publishIssueToRemote).toHaveBeenCalledWith({
      projectId: 1,
      issueId: 10,
      sourceId: 102,
      title: "改后标题",
      body: "改后正文",
      assignees: [],
      labels: [],
      backfillProgressCard: false,
    });

    resolvePublish({
      id: 100,
      trackerKind: "gitlab",
      trackerInstance: "gitlab.com",
      scope: "acme/mirror",
      externalId: "100",
      externalNumber: 100,
      externalKey: "GL #100",
      externalUrl: "https://gitlab.com/acme/mirror/-/issues/100",
      role: "published",
      remoteLifecycle: "unstarted",
      remoteStatusRaw: "opened",
      remoteRevision: "rev-1",
      authorLogin: "alice",
      assignees: [],
      labels: [],
      textSync: "manual_push",
      progressMode: "summary_only",
      syncStatus: "healthy",
      canWrite: true,
      canEditComment: true,
      pendingOutboxCount: 0,
      failedOutboxCount: 0,
      lastOutboxError: null,
      syncedAt: 1,
    });
    await waitFor(() => {
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });
  });

  it("handles publish failure alert, empty form submit guard, pull radio switch, and unmount during pending preview", async () => {
    const user = userEvent.setup();
    vi.mocked(previewPublishIssueToRemote).mockResolvedValue({
      title: "修复导出",
      body: "正文",
      labels: [],
      assignees: [],
      attachmentsNote: null,
      targetSource: SOURCES[0]!,
    });
    vi.mocked(publishIssueToRemote).mockRejectedValueOnce(
      new Error("publish failed"),
    );

    const { unmount } = render(
      <I18nProvider fixedLocale="zh">
        <IssueLinkRemoteDialog
          availableSources={SOURCES}
          issueId={10}
          open={true}
          projectId={1}
          onOpenChange={vi.fn()}
        />
      </I18nProvider>,
    );

    const titleInput = await screen.findByLabelText("远端标题");
    await user.click(screen.getByRole("button", { name: "推送到远端" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "publish failed",
    );

    await user.clear(titleInput);
    fireEvent.submit(titleInput.closest("form")!);
    expect(publishIssueToRemote).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("tab", { name: "关联已有条目" }));
    const manualPushRadio = screen.getByRole("radio", {
      name: "以本地为准（保留本地，手动推送）",
    });
    const pullRadio = screen.getByRole("radio", {
      name: "以远端为准（拉取覆盖本地）",
    });
    await user.click(manualPushRadio);
    expect(manualPushRadio).toBeChecked();
    await user.click(pullRadio);
    expect(pullRadio).toBeChecked();

    const refInput = screen.getByLabelText("远端 Issue URL 或编号");
    fireEvent.submit(refInput.closest("form")!);
    expect(linkExistingRemoteIssue).not.toHaveBeenCalled();

    unmount();

    let resolvePending!: (
      value: Awaited<ReturnType<typeof previewPublishIssueToRemote>>,
    ) => void;
    let rejectPending!: (reason?: unknown) => void;
    vi.mocked(previewPublishIssueToRemote)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolvePending = resolve;
        }),
      )
      .mockReturnValueOnce(
        new Promise((_, reject) => {
          rejectPending = reject;
        }),
      );

    const first = render(
      <I18nProvider fixedLocale="zh">
        <IssueLinkRemoteDialog
          availableSources={SOURCES}
          issueId={10}
          open={true}
          projectId={1}
          onOpenChange={vi.fn()}
        />
      </I18nProvider>,
    );
    first.unmount();
    resolvePending({
      title: "late",
      body: "late",
      labels: [],
      assignees: [],
      attachmentsNote: null,
      targetSource: SOURCES[0]!,
    });

    const second = render(
      <I18nProvider fixedLocale="zh">
        <IssueLinkRemoteDialog
          availableSources={SOURCES}
          issueId={10}
          open={true}
          projectId={1}
          onOpenChange={vi.fn()}
        />
      </I18nProvider>,
    );
    second.unmount();
    rejectPending(new Error("late error"));
    await Promise.resolve();
  });

  it("shows loading state and disables submit while switching sourceId preview", async () => {
    const user = userEvent.setup();
    let resolveSecondPreview!: (
      value: Awaited<ReturnType<typeof previewPublishIssueToRemote>>,
    ) => void;
    vi.mocked(previewPublishIssueToRemote)
      .mockResolvedValueOnce({
        title: "来源101标题",
        body: "来源101正文",
        labels: [],
        assignees: [],
        attachmentsNote: null,
        targetSource: SOURCES[0]!,
      })
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveSecondPreview = resolve;
        }),
      );

    render(
      <I18nProvider fixedLocale="zh">
        <IssueLinkRemoteDialog
          availableSources={SOURCES}
          issueId={10}
          open={true}
          projectId={1}
          onOpenChange={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(await screen.findByDisplayValue("来源101标题")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "推送到远端" })).toBeEnabled();

    await user.click(screen.getByRole("combobox", { name: "目标来源" }));
    await user.click(
      await screen.findByRole("option", { name: "GitLab · acme/mirror" }),
    );

    expect(screen.getByText("正在加载推送预览…")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "推送到远端" })).toBeDisabled();

    resolveSecondPreview({
      title: "来源102标题",
      body: "来源102正文",
      labels: [],
      assignees: [],
      attachmentsNote: null,
      targetSource: SOURCES[1]!,
    });

    expect(await screen.findByDisplayValue("来源102标题")).toBeInTheDocument();
    expect(screen.queryByText("正在加载推送预览…")).toBeNull();
    expect(screen.getByRole("button", { name: "推送到远端" })).toBeEnabled();
  });

  it("disables submit, close, tabs, and inputs while existing link submission is pending", async () => {
    const user = userEvent.setup();
    const onLinked = vi.fn();
    const onOpenChange = vi.fn();
    let resolveLinkExisting!: (
      value: Awaited<ReturnType<typeof linkExistingRemoteIssue>>,
    ) => void;
    vi.mocked(previewPublishIssueToRemote).mockResolvedValue({
      title: "修复导出",
      body: "正文",
      labels: [],
      assignees: [],
      attachmentsNote: null,
      targetSource: SOURCES[0]!,
    });
    vi.mocked(linkExistingRemoteIssue).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveLinkExisting = resolve;
      }),
    );

    render(
      <I18nProvider fixedLocale="zh">
        <IssueLinkRemoteDialog
          availableSources={SOURCES}
          issueId={10}
          open={true}
          projectId={1}
          onLinked={onLinked}
          onOpenChange={onOpenChange}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("tab", { name: "关联已有条目" }));
    const refInput = screen.getByLabelText("远端 Issue URL 或编号");
    await user.type(refInput, "#45");

    await user.click(screen.getByRole("button", { name: "确认关联" }));

    expect(screen.getByRole("button", { name: "确认关联" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "关闭" })).toBeDisabled();
    expect(screen.getByRole("tab", { name: "推送到远端" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.getByRole("tab", { name: "关联已有条目" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.getByLabelText("远端 Issue URL 或编号")).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "目标来源" })).toBeDisabled();
    expect(
      screen.getByRole("radio", { name: "以远端为准（拉取覆盖本地）" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("radio", { name: "以本地为准（保留本地，手动推送）" }),
    ).toBeDisabled();

    resolveLinkExisting({
      id: 88,
      trackerKind: "github",
      trackerInstance: "github.com",
      scope: "acme/redwhisk",
      externalId: "45",
      externalNumber: 45,
      externalKey: "GH #45",
      externalUrl: "https://github.com/acme/redwhisk/issues/45",
      role: "mirror",
      remoteLifecycle: "started",
      remoteStatusRaw: "open",
      remoteRevision: "rev-1",
      authorLogin: "bob",
      assignees: [],
      labels: [],
      textSync: "manual_push",
      progressMode: "milestone_and_summary",
      syncStatus: "healthy",
      canWrite: true,
      canEditComment: true,
      pendingOutboxCount: 0,
      failedOutboxCount: 0,
      lastOutboxError: null,
      syncedAt: 1,
    });

    await waitFor(() => {
      expect(onLinked).toHaveBeenCalledTimes(1);
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("supports multica source label, publish safety hint, and MUL-12/UUID placeholder", async () => {
    const user = userEvent.setup();
    const multicaSource: ProjectIssueSourceSummary = {
      id: 103,
      trackerKind: "multica",
      trackerInstance: "multica.acme.dev",
      scope: "ws-1/proj-1",
      enabled: true,
      defaultProgressMode: "card_plus_milestones",
    };

    vi.mocked(previewPublishIssueToRemote).mockResolvedValue({
      title: "本地任务",
      body: "脱敏正文",
      labels: [],
      assignees: [],
      attachmentsNote: null,
      targetSource: multicaSource,
    });

    render(
      <I18nProvider fixedLocale="zh">
        <IssueLinkRemoteDialog
          availableSources={[multicaSource]}
          issueId={10}
          open={true}
          projectId={1}
          onOpenChange={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      screen.getByRole("combobox", { name: "目标来源" }),
    ).toHaveTextContent("Multica · ws-1/proj-1");

    expect(
      await screen.findByText(/不会指派远端 Agent 或 Squad/),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "关联已有条目" }));
    const refInput = screen.getByLabelText("远端 Issue URL 或编号");
    expect(refInput).toHaveAttribute(
      "placeholder",
      expect.stringContaining("MUL-12"),
    );
  });
});

describe("IssueLinkPublishTab", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("defaults isMultica to false when omitted and only renders the Multica safety hint when isMultica is true", async () => {
    vi.mocked(previewPublishIssueToRemote).mockResolvedValue({
      title: "本地任务",
      body: "脱敏正文",
      labels: [],
      assignees: [],
      attachmentsNote: null,
      targetSource: SOURCES[0]!,
    });

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssueLinkPublishTab
          busy={false}
          errorMessage={null}
          issueId={10}
          projectId={1}
          sourceId={101}
          sourceSelector={<div>source-selector</div>}
          onBusyChange={vi.fn()}
          onClose={vi.fn()}
          onErrorChange={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(await screen.findByDisplayValue("本地任务")).toBeInTheDocument();
    expect(
      screen.queryByText(/不会指派远端 Agent 或 Squad/),
    ).not.toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueLinkPublishTab
          busy={false}
          errorMessage={null}
          isMultica={true}
          issueId={10}
          projectId={1}
          sourceId={101}
          sourceSelector={<div>source-selector</div>}
          onBusyChange={vi.fn()}
          onClose={vi.fn()}
          onErrorChange={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      await screen.findByText(/不会指派远端 Agent 或 Squad/),
    ).toBeInTheDocument();
  });
});
