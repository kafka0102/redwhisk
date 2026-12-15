import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { afterEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import type { IssueLinkRecord } from "./issue-detail-commands";
import {
  pushIssueTextToRemote,
  refreshIssueLinkCapabilities,
  retryIssueLinkOutbox,
  unlinkIssueLink,
} from "./issue-link-commands";
import { IssueProjectLinksCard } from "./issue-project-links-card";

vi.mock("./issue-link-commands", () => ({
  refreshIssueLinkCapabilities: vi.fn(),
  retryIssueLinkOutbox: vi.fn(),
  pushIssueTextToRemote: vi.fn(),
  unlinkIssueLink: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(),
}));

function makeLink(overrides: Partial<IssueLinkRecord> = {}): IssueLinkRecord {
  return {
    id: 1,
    trackerKind: "github",
    trackerInstance: "github.com",
    scope: "acme/redwhisk",
    externalId: "128",
    externalNumber: 128,
    externalKey: "GH #128",
    externalUrl: "https://github.com/acme/redwhisk/issues/128",
    role: "origin",
    remoteLifecycle: "started",
    remoteStatusRaw: "open",
    remoteRevision: "rev-1",
    authorLogin: "lin",
    assignees: ["octocat"],
    labels: ["bug"],
    textSync: "pull",
    progressMode: "milestone_and_summary",
    syncStatus: "healthy",
    canWrite: true,
    canEditComment: true,
    pendingOutboxCount: 0,
    failedOutboxCount: 0,
    lastOutboxError: null,
    syncedAt: 1700000000,
    ...overrides,
  };
}

describe("IssueProjectLinksCard", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("renders local tracking empty state when links is empty", () => {
    render(
      <I18nProvider fixedLocale="zh">
        <IssueProjectLinksCard
          issueId={10}
          links={[]}
          projectId={1}
          projectName="RedWhisk"
          onOpenLinkRemote={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("RedWhisk")).toBeInTheDocument();
    expect(screen.getByText("仅本地追踪（尚未关联远端）")).toBeInTheDocument();
  });

  it("renders multiple links with origin, published, and mirror role badges", () => {
    render(
      <I18nProvider fixedLocale="zh">
        <IssueProjectLinksCard
          issueId={10}
          links={[
            makeLink({
              id: 11,
              externalKey: "GH #128",
              role: "origin",
              scope: "acme/redwhisk",
              textSync: "pull",
            }),
            makeLink({
              id: 12,
              trackerKind: "gitlab",
              externalKey: "GL #7",
              externalUrl: "https://gitlab.com/acme/redwhisk/-/issues/7",
              role: "mirror",
              scope: "acme/mirror",
              textSync: "manual_push",
            }),
            makeLink({
              id: 13,
              externalKey: "GH #200",
              role: "published",
              scope: "acme/public",
              textSync: "manual_push",
            }),
          ]}
          projectId={1}
          projectName="RedWhisk"
          onOpenLinkRemote={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("GH #128")).toBeInTheDocument();
    expect(screen.getByText("GL #7")).toBeInTheDocument();
    expect(screen.getByText("GH #200")).toBeInTheDocument();
    expect(screen.getByText("来源")).toBeInTheDocument();
    expect(screen.getByText("镜像")).toBeInTheDocument();
    expect(screen.getByText("已推送")).toBeInTheDocument();
    expect(
      screen.getByText("正文以远端为准（下次同步覆盖）"),
    ).toBeInTheDocument();
  });

  it("refreshes capabilities for only the clicked read_only link id", async () => {
    const user = userEvent.setup();
    const onRefreshDetail = vi.fn();
    vi.mocked(refreshIssueLinkCapabilities).mockResolvedValue(
      makeLink({ id: 22, syncStatus: "healthy" }),
    );

    render(
      <I18nProvider fixedLocale="zh">
        <IssueProjectLinksCard
          issueId={10}
          links={[
            makeLink({ id: 21, externalKey: "GH #1", syncStatus: "healthy" }),
            makeLink({
              id: 22,
              externalKey: "GL #2",
              syncStatus: "read_only",
            }),
          ]}
          projectId={1}
          projectName="RedWhisk"
          onOpenLinkRemote={vi.fn()}
          onRefreshDetail={onRefreshDetail}
        />
      </I18nProvider>,
    );

    const refreshButtons = screen.getAllByRole("button", {
      name: "只读 · 刷新",
    });
    expect(refreshButtons).toHaveLength(1);

    await user.click(refreshButtons[0]!);

    expect(refreshIssueLinkCapabilities).toHaveBeenCalledTimes(1);
    expect(refreshIssueLinkCapabilities).toHaveBeenCalledWith({
      projectId: 1,
      issueId: 10,
      linkId: 22,
    });
    await waitFor(() => {
      expect(onRefreshDetail).toHaveBeenCalledTimes(1);
    });
  });

  it("displays outbox backlog and retries via retryIssueLinkOutbox", async () => {
    const user = userEvent.setup();
    const onRefreshDetail = vi.fn();
    vi.mocked(retryIssueLinkOutbox).mockResolvedValue({
      projection: null,
      linkedChangeRequests: [],
      writebackPending: false,
      writebackError: null,
      unavailableBanner: null,
      links: [],
      availableSources: [],
    });

    render(
      <I18nProvider fixedLocale="zh">
        <IssueProjectLinksCard
          issueId={10}
          links={[
            makeLink({
              id: 31,
              pendingOutboxCount: 2,
              failedOutboxCount: 1,
              lastOutboxError: "rateLimited",
            }),
          ]}
          projectId={1}
          projectName="RedWhisk"
          onOpenLinkRemote={vi.fn()}
          onRefreshDetail={onRefreshDetail}
        />
      </I18nProvider>,
    );

    expect(screen.getByText(/3 条进展未同步/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重试" }));

    expect(retryIssueLinkOutbox).toHaveBeenCalledWith({
      projectId: 1,
      issueId: 10,
      linkId: 31,
    });
    await waitFor(() => {
      expect(onRefreshDetail).toHaveBeenCalledTimes(1);
    });
  });

  it("requires confirmation before unlinking a link", async () => {
    const user = userEvent.setup();
    const onRefreshDetail = vi.fn();
    vi.mocked(unlinkIssueLink).mockResolvedValue({
      projection: null,
      linkedChangeRequests: [],
      writebackPending: false,
      writebackError: null,
      unavailableBanner: null,
      links: [],
      availableSources: [],
    });

    render(
      <I18nProvider fixedLocale="zh">
        <IssueProjectLinksCard
          issueId={10}
          links={[makeLink({ id: 41, externalKey: "GH #128" })]}
          projectId={1}
          projectName="RedWhisk"
          onOpenLinkRemote={vi.fn()}
          onRefreshDetail={onRefreshDetail}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "解除关联" }));
    expect(unlinkIssueLink).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(unlinkIssueLink).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "解除关联" }));
    await user.click(screen.getByRole("button", { name: "确认解除" }));

    expect(unlinkIssueLink).toHaveBeenCalledWith({
      projectId: 1,
      issueId: 10,
      linkId: 41,
    });
    await waitFor(() => {
      expect(onRefreshDetail).toHaveBeenCalledTimes(1);
    });
  });

  it("pushes issue text and supports forceOverwrite confirmation on revision conflict", async () => {
    const user = userEvent.setup();
    const onRefreshDetail = vi.fn();
    vi.mocked(pushIssueTextToRemote)
      .mockRejectedValueOnce({
        code: "ISSUE_PERSISTENCE_FAILED",
        reason: "issueLinkRevisionConflict",
        message: "Revision conflict",
      })
      .mockResolvedValueOnce(
        makeLink({
          id: 51,
          textSync: "manual_push",
          remoteRevision: "rev-2",
        }),
      );

    render(
      <I18nProvider fixedLocale="zh">
        <IssueProjectLinksCard
          issueId={10}
          links={[
            makeLink({
              id: 51,
              textSync: "manual_push",
              remoteRevision: "rev-1",
            }),
          ]}
          projectId={1}
          projectName="RedWhisk"
          onOpenLinkRemote={vi.fn()}
          onRefreshDetail={onRefreshDetail}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "推送正文" }));

    expect(pushIssueTextToRemote).toHaveBeenNthCalledWith(1, {
      projectId: 1,
      issueId: 10,
      linkId: 51,
      expectedRev: "rev-1",
      forceOverwrite: false,
    });

    const forceButton = await screen.findByRole("button", {
      name: "强制覆盖",
    });
    expect(screen.getByRole("alert")).toBeInTheDocument();

    await user.click(forceButton);
    expect(pushIssueTextToRemote).toHaveBeenNthCalledWith(2, {
      projectId: 1,
      issueId: 10,
      linkId: 51,
      expectedRev: "rev-1",
      forceOverwrite: true,
    });
    await waitFor(() => {
      expect(onRefreshDetail).toHaveBeenCalledTimes(1);
    });
  });

  it("opens external url, dismisses revision conflict, shows pendingMerge and error-only outbox", async () => {
    const user = userEvent.setup();
    vi.mocked(pushIssueTextToRemote).mockRejectedValueOnce({
      code: "ISSUE_PERSISTENCE_FAILED",
      reason: "issueLinkRevisionConflict",
      message: "Revision conflict",
    });

    render(
      <I18nProvider fixedLocale="zh">
        <IssueProjectLinksCard
          issueId={10}
          links={[
            makeLink({
              id: 61,
              trackerKind: "gitlab",
              externalKey: "GL #61",
              externalUrl: "https://gitlab.com/acme/repo/-/issues/61",
              textSync: "manual_push",
              pendingOutboxCount: 0,
              failedOutboxCount: 0,
              lastOutboxError: "writebackOffline",
            }),
          ]}
          pendingMerge={true}
          projectId={1}
          projectName="RedWhisk"
          onOpenLinkRemote={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("PR 待合并")).toBeInTheDocument();
    expect(screen.getByText("网络不可用，完成写回失败。")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "打开 GitLab" }));
    expect(openUrl).toHaveBeenCalledWith(
      "https://gitlab.com/acme/repo/-/issues/61",
    );

    await user.click(screen.getByRole("button", { name: "推送正文" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("handles null authorLogin, unknown outbox error fallback, non-conflict push error, and legacy writeback without retry callback", async () => {
    const user = userEvent.setup();
    vi.mocked(pushIssueTextToRemote).mockRejectedValueOnce(
      new Error("network down"),
    );

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssueProjectLinksCard
          issueId={10}
          links={[
            makeLink({
              id: 71,
              authorLogin: null,
              assignees: [],
              textSync: "manual_push",
              lastOutboxError: "customRawError",
            }),
          ]}
          projectId={1}
          projectName="RedWhisk"
          onOpenLinkRemote={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getAllByText("未指派")).toHaveLength(2);
    expect(screen.getByText("customRawError")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "推送正文" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("network down");
    expect(screen.queryByRole("button", { name: "强制覆盖" })).toBeNull();

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueProjectLinksCard
          issueId={10}
          links={[]}
          projectId={1}
          projectName="RedWhisk"
          projection={{
            provider: "github",
            repo: "acme/redwhisk",
            externalUrl: "https://github.com/acme/redwhisk/issues/10",
            remoteState: "open",
            authorLogin: null,
            assignees: [],
            labels: [],
          }}
          writebackError={null}
          writebackPending={true}
          onOpenLinkRemote={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getAllByText("待写回")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "重试写回" })).toBeNull();
  });

  it("clears stale revision conflict state when a subsequent link action fails with another error", async () => {
    const user = userEvent.setup();
    vi.mocked(pushIssueTextToRemote).mockRejectedValueOnce({
      code: "ISSUE_PERSISTENCE_FAILED",
      reason: "issueLinkRevisionConflict",
      message: "Revision conflict",
    });
    vi.mocked(retryIssueLinkOutbox).mockRejectedValueOnce(
      new Error("outbox retry failed"),
    );

    render(
      <I18nProvider fixedLocale="zh">
        <IssueProjectLinksCard
          issueId={10}
          links={[
            makeLink({
              id: 52,
              textSync: "manual_push",
              remoteRevision: "rev-1",
              pendingOutboxCount: 1,
              failedOutboxCount: 0,
              lastOutboxError: null,
            }),
          ]}
          projectId={1}
          projectName="RedWhisk"
          onOpenLinkRemote={vi.fn()}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "推送正文" }));
    expect(
      await screen.findByRole("button", { name: "强制覆盖" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("alert")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "重试" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "outbox retry failed",
    );
    expect(screen.queryByRole("button", { name: "强制覆盖" })).toBeNull();
  });

  it("does not display pendingMerge when row remoteLifecycle or remoteStatusRaw is closed", () => {
    render(
      <I18nProvider fixedLocale="zh">
        <IssueProjectLinksCard
          issueId={10}
          links={[
            makeLink({
              id: 81,
              externalKey: "GH #81",
              remoteLifecycle: "closed",
              remoteStatusRaw: "merged",
            }),
            makeLink({
              id: 82,
              externalKey: "GH #82",
              remoteLifecycle: "started",
              remoteStatusRaw: "closed",
            }),
          ]}
          pendingMerge={true}
          projectId={1}
          projectName="RedWhisk"
          onOpenLinkRemote={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.queryByText("PR 待合并")).toBeNull();
    expect(screen.getByText("merged")).toBeInTheDocument();
    expect(screen.getByText("closed")).toBeInTheDocument();
  });

  it("renders unsynced outbox count without error separator when lastOutboxError is null", () => {
    render(
      <I18nProvider fixedLocale="zh">
        <IssueProjectLinksCard
          issueId={10}
          links={[
            makeLink({
              id: 91,
              pendingOutboxCount: 2,
              failedOutboxCount: 0,
              lastOutboxError: null,
            }),
          ]}
          projectId={1}
          projectName="RedWhisk"
          onOpenLinkRemote={vi.fn()}
        />
      </I18nProvider>,
    );

    const notice = screen.getByText("2 条进展未同步");
    expect(notice.textContent).toBe("2 条进展未同步");
    expect(notice.textContent).not.toContain(" · ");
  });

  it("renders multica link with MUL badge, Open Multica button, and projection fallback", () => {
    render(
      <I18nProvider fixedLocale="zh">
        <IssueProjectLinksCard
          issueId={10}
          links={[
            makeLink({
              id: 101,
              trackerKind: "multica",
              trackerInstance: "multica.acme.dev",
              scope: "ws-1/proj-1",
              externalId: "uuid-12",
              externalNumber: 12,
              externalKey: "MUL-12",
              externalUrl: "https://multica.acme.dev/ws/issues/MUL-12",
            }),
          ]}
          projectId={1}
          projectName="RedWhisk"
          onOpenLinkRemote={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("MUL-12")).toBeInTheDocument();
    expect(screen.getByText("MUL")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "打开 Multica" }),
    ).toBeInTheDocument();
  });

  it("renders Multica projection fallback when links is empty", () => {
    render(
      <I18nProvider fixedLocale="zh">
        <IssueProjectLinksCard
          issueId={10}
          links={[]}
          projectId={1}
          projectName="RedWhisk"
          projection={{
            provider: "multica",
            repo: "ws-1/proj-1",
            externalUrl: "https://multica.acme.dev/ws/issues/MUL-12",
            remoteState: "in_progress",
            authorLogin: null,
            assignees: [],
            labels: [],
          }}
          onOpenLinkRemote={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("Multica")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "打开 Multica" }),
    ).toBeInTheDocument();
  });

  it("renders GitLab and GitHub projection fallbacks when links is empty", () => {
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssueProjectLinksCard
          issueId={10}
          links={[]}
          projectId={1}
          projectName="RedWhisk"
          projection={{
            provider: "gitlab",
            repo: "acme/mirror",
            externalUrl: "https://gitlab.com/acme/mirror/-/issues/1",
            remoteState: "opened",
            authorLogin: null,
            assignees: [],
            labels: [],
          }}
          onOpenLinkRemote={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByText("GitLab")).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueProjectLinksCard
          issueId={10}
          links={[]}
          projectId={1}
          projectName="RedWhisk"
          projection={{
            provider: "github",
            repo: "acme/redwhisk",
            externalUrl: "https://github.com/acme/redwhisk/issues/1",
            remoteState: "open",
            authorLogin: null,
            assignees: [],
            labels: [],
          }}
          onOpenLinkRemote={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByText("GitHub")).toBeInTheDocument();
  });
});
