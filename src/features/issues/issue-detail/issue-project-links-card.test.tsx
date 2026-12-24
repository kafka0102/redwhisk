import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { afterEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import type {
  IssueLinkRecord,
  ProjectIssueSourceSummary,
} from "./issue-detail-commands";
import {
  refreshIssueLinkCapabilities,
  retryIssueLinkOutbox,
} from "./issue-link-commands";
import { IssueProjectLinkRow } from "./issue-project-link-row";
import { IssueProjectLinksCard } from "./issue-project-links-card";

vi.mock("./issue-link-commands", () => ({
  refreshIssueLinkCapabilities: vi.fn(),
  retryIssueLinkOutbox: vi.fn(),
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

function makeSource(
  overrides: Partial<ProjectIssueSourceSummary> = {},
): ProjectIssueSourceSummary {
  return {
    id: 1,
    trackerKind: "github",
    trackerInstance: "github.com",
    scope: "acme/redwhisk",
    enabled: true,
    defaultProgressMode: "milestone_and_summary",
    ...overrides,
  };
}

describe("IssueProjectLinksCard", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("renders zh empty remote issue card with default link action and triggers onOpenLinkRemote", async () => {
    const user = userEvent.setup();
    const onOpenLinkRemote = vi.fn();
    render(
      <I18nProvider fixedLocale="zh">
        <IssueProjectLinksCard
          issueId={10}
          links={[]}
          projectId={1}
          projectName="RedWhisk"
          onOpenLinkRemote={onOpenLinkRemote}
        />
      </I18nProvider>,
    );

    const region = screen.getByRole("region", { name: "远端 Issue" });
    expect(region).toHaveClass(
      "issue-detail-side-card",
      "session-issue-panel__card",
    );
    expect(
      within(region).getByRole("heading", { name: "远端 Issue" }),
    ).toBeInTheDocument();
    expect(within(region).getByText("所属项目")).toBeInTheDocument();
    expect(within(region).getByText("RedWhisk")).toBeInTheDocument();
    expect(
      within(region).getByText("仅本地追踪（尚未关联远端）"),
    ).toBeInTheDocument();

    await user.click(within(region).getByRole("button", { name: "关联远端" }));
    expect(onOpenLinkRemote).toHaveBeenCalledTimes(1);
  });

  it("renders en empty remote issue card copy", () => {
    render(
      <I18nProvider fixedLocale="en">
        <IssueProjectLinksCard
          availableSources={[makeSource({ trackerKind: "github" })]}
          issueId={10}
          links={[]}
          projectId={1}
          projectName="RedWhisk"
          onOpenLinkRemote={vi.fn()}
        />
      </I18nProvider>,
    );

    const region = screen.getByRole("region", { name: "Remote Issue" });
    expect(
      within(region).getByRole("heading", { name: "Remote Issue" }),
    ).toBeInTheDocument();
    expect(
      within(region).getByRole("button", { name: "Link GitHub" }),
    ).toBeInTheDocument();
  });

  it.each<{
    label: string;
    locale: "zh" | "en";
    sources: ProjectIssueSourceSummary[];
    expectedButton: string;
  }>([
    {
      label: "single enabled github (zh)",
      locale: "zh",
      sources: [makeSource({ id: 1, trackerKind: "github", enabled: true })],
      expectedButton: "关联 GitHub",
    },
    {
      label: "single enabled gitlab (zh)",
      locale: "zh",
      sources: [makeSource({ id: 2, trackerKind: "gitlab", enabled: true })],
      expectedButton: "关联 GitLab",
    },
    {
      label: "single enabled gitlab (en)",
      locale: "en",
      sources: [makeSource({ id: 2, trackerKind: "gitlab", enabled: true })],
      expectedButton: "Link GitLab",
    },
    {
      label: "single enabled multica (zh)",
      locale: "zh",
      sources: [makeSource({ id: 3, trackerKind: "multica", enabled: true })],
      expectedButton: "关联 Multica",
    },
    {
      label: "single enabled multica (en)",
      locale: "en",
      sources: [makeSource({ id: 3, trackerKind: "multica", enabled: true })],
      expectedButton: "Link Multica",
    },
    {
      label: "one enabled github plus disabled gitlab",
      locale: "zh",
      sources: [
        makeSource({ id: 1, trackerKind: "github", enabled: true }),
        makeSource({ id: 2, trackerKind: "gitlab", enabled: false }),
      ],
      expectedButton: "关联 GitHub",
    },
    {
      label: "empty sources array",
      locale: "zh",
      sources: [],
      expectedButton: "关联远端",
    },
    {
      label: "empty sources array (en)",
      locale: "en",
      sources: [],
      expectedButton: "Link Remote",
    },
    {
      label: "only disabled sources",
      locale: "zh",
      sources: [makeSource({ id: 1, trackerKind: "github", enabled: false })],
      expectedButton: "关联远端",
    },
    {
      label: "two enabled sources",
      locale: "zh",
      sources: [
        makeSource({ id: 1, trackerKind: "github", enabled: true }),
        makeSource({ id: 2, trackerKind: "gitlab", enabled: true }),
      ],
      expectedButton: "关联远端",
    },
    {
      label: "single enabled unknown trackerKind",
      locale: "zh",
      sources: [makeSource({ id: 4, trackerKind: "jira", enabled: true })],
      expectedButton: "关联远端",
    },
  ])(
    "resolves link action button for $label",
    ({ locale, sources, expectedButton }) => {
      render(
        <I18nProvider fixedLocale={locale}>
          <IssueProjectLinksCard
            availableSources={sources}
            issueId={10}
            links={[]}
            projectId={1}
            projectName="RedWhisk"
            onOpenLinkRemote={vi.fn()}
          />
        </I18nProvider>,
      );

      expect(
        screen.getByRole("button", { name: expectedButton }),
      ).toBeInTheDocument();
    },
  );

  it("renders flat sibling platform cards without wrapper shell, link action, project row, or removed controls", () => {
    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <IssueProjectLinksCard
          availableSources={[makeSource({ trackerKind: "github" })]}
          issueId={10}
          links={[
            makeLink({
              id: 11,
              trackerKind: "github",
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
              trackerKind: "multica",
              externalKey: "MUL-12",
              externalUrl: "https://multica.acme.dev/ws/issues/MUL-12",
              role: "published",
              scope: "ws-1/proj-1",
              textSync: "manual_push",
            }),
          ]}
          projectId={1}
          projectName="RedWhisk"
          onOpenLinkRemote={vi.fn()}
        />
      </I18nProvider>,
    );

    const sections = Array.from(container.querySelectorAll("section"));
    expect(sections).toHaveLength(3);
    for (const section of sections) {
      expect(section).toHaveClass(
        "issue-detail-side-card",
        "session-issue-panel__card",
      );
      expect(section.parentElement).toBe(container);
    }

    expect(container.querySelector(".issue-project-links__item")).toBeNull();
    expect(screen.queryByRole("region", { name: /^项目与关联$/ })).toBeNull();
    expect(screen.queryByRole("region", { name: "远端 Issue" })).toBeNull();
    expect(screen.queryByRole("button", { name: "关联远端" })).toBeNull();
    expect(screen.queryByRole("button", { name: "关联 GitHub" })).toBeNull();
    expect(screen.queryByText("所属项目")).toBeNull();
    expect(screen.queryByText("RedWhisk")).toBeNull();

    expect(screen.queryByRole("button", { name: /^解除关联$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^确认解除$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^推送正文$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^强制覆盖$/ })).toBeNull();
    expect(screen.queryByText(/^正文以远端为准（下次同步覆盖）$/)).toBeNull();

    const ghCard = screen.getByRole("region", { name: "GitHub Issue" });
    expect(
      within(ghCard).getByRole("heading", { name: "GitHub Issue" }),
    ).toBeInTheDocument();
    expect(
      within(ghCard).getByRole("button", { name: "打开 GitHub" }),
    ).toBeInTheDocument();
    const ghDts = Array.from(ghCard.querySelectorAll("dt")).map(
      (node) => node.textContent,
    );
    expect(ghDts).toEqual(["编号", "仓库", "远端状态", "作者", "指派"]);
    const ghFirstDd = ghCard.querySelector("dd");
    expect(within(ghFirstDd!).getByText("GH #128")).toBeInTheDocument();
    expect(within(ghFirstDd!).getByText("来源")).toBeInTheDocument();
    expect(within(ghFirstDd!).queryByText("MUL")).toBeNull();

    const glCard = screen.getByRole("region", { name: "GitLab Issue" });
    expect(
      within(glCard).getByRole("heading", { name: "GitLab Issue" }),
    ).toBeInTheDocument();
    expect(
      within(glCard).getByRole("button", { name: "打开 GitLab" }),
    ).toBeInTheDocument();
    expect(within(glCard).getByText("GL #7")).toBeInTheDocument();
    expect(within(glCard).getByText("镜像")).toBeInTheDocument();

    const mulCard = screen.getByRole("region", { name: "Multica Issue" });
    expect(
      within(mulCard).getByRole("heading", { name: "Multica Issue" }),
    ).toBeInTheDocument();
    expect(
      within(mulCard).getByRole("button", { name: "打开 Multica" }),
    ).toBeInTheDocument();
    expect(within(mulCard).getByText("MUL-12")).toBeInTheDocument();
    expect(within(mulCard).getByText("MUL")).toBeInTheDocument();
    expect(within(mulCard).getByText("已推送")).toBeInTheDocument();
  });

  it("renders en meta key label Issue and falls back unknown trackerKind to GitHub Issue", () => {
    render(
      <I18nProvider fixedLocale="en">
        <IssueProjectLinksCard
          issueId={10}
          links={[
            makeLink({
              id: 14,
              trackerKind: "custom",
              externalKey: "CUS-1",
            }),
          ]}
          projectId={1}
          projectName="RedWhisk"
          onOpenLinkRemote={vi.fn()}
        />
      </I18nProvider>,
    );

    const card = screen.getByRole("region", { name: "GitHub Issue" });
    const dts = Array.from(card.querySelectorAll("dt")).map(
      (node) => node.textContent,
    );
    expect(dts[0]).toBe("Issue");
    expect(within(card).getByText("CUS-1")).toBeInTheDocument();
    expect(
      within(card).getByRole("button", { name: "Open GitHub" }),
    ).toBeInTheDocument();
  });

  it("refreshes capabilities for only the clicked read_only link and renders error alerts", async () => {
    const user = userEvent.setup();
    const onRefreshDetail = vi.fn();
    vi.mocked(refreshIssueLinkCapabilities)
      .mockResolvedValueOnce(makeLink({ id: 22, syncStatus: "healthy" }))
      .mockRejectedValueOnce(new Error("refresh failed"));

    render(
      <I18nProvider fixedLocale="zh">
        <IssueProjectLinksCard
          issueId={10}
          links={[
            makeLink({ id: 21, externalKey: "GH #1", syncStatus: "healthy" }),
            makeLink({
              id: 22,
              trackerKind: "gitlab",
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

    const glCard = screen.getByRole("region", { name: "GitLab Issue" });
    const actionButtons = within(glCard).getAllByRole("button");
    expect(actionButtons.map((btn) => btn.textContent)).toEqual([
      "只读 · 刷新",
      "打开 GitLab",
    ]);

    await user.click(refreshButtons[0]!);
    expect(refreshIssueLinkCapabilities).toHaveBeenCalledWith({
      projectId: 1,
      issueId: 10,
      linkId: 22,
    });
    await waitFor(() => {
      expect(onRefreshDetail).toHaveBeenCalledTimes(1);
    });

    await user.click(refreshButtons[0]!);
    expect(await within(glCard).findByRole("alert")).toHaveTextContent(
      "refresh failed",
    );
    expect(
      within(screen.getByRole("region", { name: "GitHub Issue" })).queryByRole(
        "alert",
      ),
    ).toBeNull();
  });

  it("hides read_only refresh, role badge, and outbox notice for projection fallback rows", () => {
    render(
      <I18nProvider fixedLocale="zh">
        <IssueProjectLinkRow
          isBusy={false}
          isProjectionFallback={true}
          link={makeLink({
            id: -1,
            syncStatus: "read_only",
            pendingOutboxCount: 2,
            lastOutboxError: "rateLimited",
          })}
          linkError={null}
          pendingMerge={false}
          writebackError={null}
          writebackPending={false}
          onRefreshCapabilities={vi.fn()}
          onRetryOutbox={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.queryByRole("button", { name: "只读 · 刷新" })).toBeNull();
    expect(screen.queryByText("来源")).toBeNull();
    expect(screen.queryByText(/2 条进展未同步/)).toBeNull();
  });

  it("displays outbox backlog, count-only notice, error-only notice, unknown fallback, and retries outbox", async () => {
    const user = userEvent.setup();
    const onRefreshDetail = vi.fn();
    vi.mocked(retryIssueLinkOutbox).mockResolvedValueOnce({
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
            makeLink({
              id: 32,
              trackerKind: "gitlab",
              externalKey: "GL #32",
              pendingOutboxCount: 2,
              failedOutboxCount: 0,
              lastOutboxError: null,
            }),
            makeLink({
              id: 33,
              trackerKind: "multica",
              externalKey: "MUL-33",
              pendingOutboxCount: 0,
              failedOutboxCount: 0,
              lastOutboxError: "customRawError",
              authorLogin: null,
              assignees: [],
            }),
          ]}
          projectId={1}
          projectName="RedWhisk"
          onOpenLinkRemote={vi.fn()}
          onRefreshDetail={onRefreshDetail}
        />
      </I18nProvider>,
    );

    const ghCard = screen.getByRole("region", { name: "GitHub Issue" });
    expect(within(ghCard).getByText(/3 条进展未同步 · /)).toBeInTheDocument();

    const glCard = screen.getByRole("region", { name: "GitLab Issue" });
    const countOnly = within(glCard).getByText("2 条进展未同步");
    expect(countOnly.textContent).toBe("2 条进展未同步");

    const mulCard = screen.getByRole("region", { name: "Multica Issue" });
    expect(within(mulCard).getByText("customRawError")).toBeInTheDocument();
    expect(within(mulCard).getAllByText("未指派")).toHaveLength(2);

    await user.click(within(ghCard).getByRole("button", { name: "重试" }));
    expect(retryIssueLinkOutbox).toHaveBeenCalledWith({
      projectId: 1,
      issueId: 10,
      linkId: 31,
    });
    await waitFor(() => {
      expect(onRefreshDetail).toHaveBeenCalledTimes(1);
    });
  });

  it("opens external url and handles pendingMerge and remote state fallbacks", async () => {
    const user = userEvent.setup();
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
              remoteLifecycle: "started",
              remoteStatusRaw: "open",
            }),
            makeLink({
              id: 62,
              externalKey: "GH #62",
              remoteLifecycle: "closed",
              remoteStatusRaw: "merged",
            }),
            makeLink({
              id: 63,
              externalKey: "GH #63",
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

    const glCard = screen.getByRole("region", { name: "GitLab Issue" });
    expect(within(glCard).getByText("PR 待合并")).toBeInTheDocument();
    await user.click(
      within(glCard).getByRole("button", { name: "打开 GitLab" }),
    );
    expect(openUrl).toHaveBeenCalledWith(
      "https://gitlab.com/acme/repo/-/issues/61",
    );

    expect(screen.getAllByText("PR 待合并")).toHaveLength(1);
    expect(screen.getByText("merged")).toBeInTheDocument();
    expect(screen.getByText("closed")).toBeInTheDocument();
  });

  it("maps empty, bogus, and unavailable remote status strings to unavailable and handles outbox retry failure without onRefreshDetail", async () => {
    const user = userEvent.setup();
    vi.mocked(retryIssueLinkOutbox).mockRejectedValueOnce(
      new Error("retry failed"),
    );

    render(
      <I18nProvider fixedLocale="zh">
        <IssueProjectLinksCard
          issueId={10}
          links={[
            makeLink({
              id: 64,
              externalKey: "GH #64",
              remoteLifecycle: "unavailable",
              remoteStatusRaw: "open",
            }),
            makeLink({
              id: 65,
              externalKey: "GH #65",
              remoteLifecycle: "started",
              remoteStatusRaw: "",
              pendingOutboxCount: 1,
            }),
            makeLink({
              id: 66,
              trackerKind: "gitlab",
              externalKey: "GL #66",
              remoteLifecycle: "started",
              remoteStatusRaw: "bogus",
            }),
            makeLink({
              id: 68,
              trackerKind: "multica",
              externalKey: "MUL-68",
              remoteLifecycle: "started",
              remoteStatusRaw: "unavailable",
            }),
          ]}
          projectId={1}
          projectName="RedWhisk"
          onOpenLinkRemote={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getAllByText("不可用")).toHaveLength(4);
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(
      await within(
        screen.getAllByRole("region", { name: "GitHub Issue" })[1]!,
      ).findByRole("alert"),
    ).toHaveTextContent("retry failed");
  });

  it("succeeds on refreshCapabilities even when onRefreshDetail is omitted", async () => {
    const user = userEvent.setup();
    vi.mocked(refreshIssueLinkCapabilities).mockResolvedValueOnce(
      makeLink({ id: 67, syncStatus: "healthy" }),
    );

    render(
      <I18nProvider fixedLocale="zh">
        <IssueProjectLinksCard
          issueId={10}
          links={[makeLink({ id: 67, syncStatus: "read_only" })]}
          projectId={1}
          projectName="RedWhisk"
          onOpenLinkRemote={vi.fn()}
        />
      </I18nProvider>,
    );

    const refreshButton = screen.getByRole("button", { name: "只读 · 刷新" });
    await user.click(refreshButton);
    expect(refreshIssueLinkCapabilities).toHaveBeenCalledWith({
      projectId: 1,
      issueId: 10,
      linkId: 67,
    });
    await waitFor(() => {
      expect(refreshButton).toBeEnabled();
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows legacy writeback only for projection fallback with retry and no-retry branches", async () => {
    const user = userEvent.setup();
    const onRetryWriteback = vi.fn();

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssueProjectLinksCard
          issueId={10}
          links={[makeLink({ id: 70 })]}
          projectId={1}
          projectName="RedWhisk"
          writebackError="writebackOffline"
          writebackPending={true}
          onOpenLinkRemote={vi.fn()}
          onRetryWriteback={onRetryWriteback}
        />
      </I18nProvider>,
    );

    expect(screen.queryByText("待写回")).toBeNull();
    expect(screen.queryByRole("button", { name: "重试写回" })).toBeNull();

    rerender(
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
            remoteState: "unavailable",
            authorLogin: null,
            assignees: [],
            labels: [],
          }}
          writebackError="writebackOffline"
          writebackPending={true}
          onOpenLinkRemote={vi.fn()}
          onRetryWriteback={onRetryWriteback}
        />
      </I18nProvider>,
    );

    const glCard = screen.getByRole("region", { name: "GitLab Issue" });
    expect(within(glCard).getByText("GitLab")).toBeInTheDocument();
    expect(within(glCard).getByText("不可用")).toBeInTheDocument();
    expect(within(glCard).getByText("待写回")).toBeInTheDocument();
    expect(
      within(glCard).getByText("网络不可用，完成写回失败。"),
    ).toBeInTheDocument();
    await user.click(within(glCard).getByRole("button", { name: "重试写回" }));
    expect(onRetryWriteback).toHaveBeenCalledTimes(1);

    rerender(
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
          writebackError={null}
          writebackPending={true}
          onOpenLinkRemote={vi.fn()}
        />
      </I18nProvider>,
    );

    const mulCard = screen.getByRole("region", { name: "Multica Issue" });
    expect(within(mulCard).getByText("Multica")).toBeInTheDocument();
    expect(within(mulCard).getByText("MUL")).toBeInTheDocument();
    expect(within(mulCard).getAllByText("待写回")).toHaveLength(2);
    expect(
      within(mulCard).queryByRole("button", { name: "重试写回" }),
    ).toBeNull();
    expect(within(mulCard).queryByText("来源")).toBeNull();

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
    expect(
      screen.getByRole("region", { name: "GitHub Issue" }),
    ).toBeInTheDocument();
    expect(screen.getByText("GitHub")).toBeInTheDocument();
  });
});
