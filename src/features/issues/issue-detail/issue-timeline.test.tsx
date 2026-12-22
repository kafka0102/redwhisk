import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { USER_PROFILE_CHANGED_EVENT } from "../../../shared/commands/user-profile-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import {
  getIssueTimeline,
  type IssueTimelineResponse,
} from "../issue-commands";
import {
  addIssueComment,
  ISSUE_TIMELINE_CHANGED_EVENT,
} from "../issue-timeline-commands";
import { IssueTimeline } from "./issue-timeline";

const eventState = vi.hoisted(() => ({
  listeners: new Map<string, Set<(event: { payload: unknown }) => void>>(),
  listenMock: vi.fn(),
}));

vi.mock("../issue-commands", () => ({
  getIssueTimeline: vi.fn(),
}));

vi.mock("../issue-timeline-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../issue-timeline-commands")>();
  return {
    ...actual,
    addIssueComment: vi.fn(),
  };
});

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: vi.fn((path: string) => `asset://${path}`),
}));

vi.mock("../../../shared/agents/agent-visuals", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../shared/agents/agent-visuals")
    >();
  return {
    ...actual,
    getAgentLogoSrc: vi.fn((agentType: string) => `agent-logo:${agentType}`),
  };
});

vi.mock("@tauri-apps/api/event", () => ({
  listen: (...args: unknown[]) => eventState.listenMock(...args),
}));

const getIssueTimelineMock = vi.mocked(getIssueTimeline);
const addIssueCommentMock = vi.mocked(addIssueComment);

function emitTauriEvent(name: string, payload: unknown): void {
  const handlers = eventState.listeners.get(name);
  if (!handlers) {
    return;
  }
  for (const handler of Array.from(handlers)) {
    handler({ payload });
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderTimeline(issueId = 2, projectId = 1) {
  return render(
    <I18nProvider fixedLocale="en">
      <IssueTimeline issueId={issueId} projectId={projectId} />
    </I18nProvider>,
  );
}

describe("IssueTimeline", () => {
  beforeEach(() => {
    eventState.listeners.clear();
    eventState.listenMock.mockReset();
    getIssueTimelineMock.mockReset();
    addIssueCommentMock.mockReset();
    addIssueCommentMock.mockResolvedValue(undefined);
    eventState.listenMock.mockImplementation(
      (eventName: string, handler: (event: { payload: unknown }) => void) => {
        const set =
          eventState.listeners.get(eventName) ??
          new Set<(event: { payload: unknown }) => void>();
        set.add(handler);
        eventState.listeners.set(eventName, set);
        return Promise.resolve(() => {
          set.delete(handler);
        });
      },
    );
  });

  it("renders empty state and composer when no entries exist instead of hiding", async () => {
    getIssueTimelineMock.mockResolvedValue({ entries: [] });

    renderTimeline();

    const region = screen.getByRole("region", { name: "Comments & Activity" });
    expect(region).toBeVisible();
    expect(
      await within(region).findByRole("heading", {
        name: "Comments & Activity (0)",
      }),
    ).toBeVisible();
    expect(
      await within(region).findByText("No comments or activity yet"),
    ).toBeVisible();
    await act(async () => {
      await Promise.resolve();
    });
    expect(getIssueTimelineMock).toHaveBeenCalledWith({
      issueId: 2,
      projectId: 1,
    });
    expect(
      within(region).queryByText("Append in chronological order"),
    ).toBeNull();
    expect(within(region).queryByText("按时间正序追加")).toBeNull();
    expect(region.querySelector(".issue-timeline__hint")).toBeNull();
    expect(within(region).getByPlaceholderText("Add a comment…")).toBeVisible();
  });

  it("renders the created entry with a user initial fallback avatar and relative time", async () => {
    getIssueTimelineMock.mockResolvedValue({
      entries: [
        {
          actionType: "issue_created",
          actor: { name: "Alice", avatarPath: null, actorKind: "user" },
          createdAt: Date.now() - 120_000,
          source: "local",
        },
      ],
    });

    renderTimeline();

    expect(
      await screen.findByRole("region", { name: "Comments & Activity" }),
    ).toBeVisible();
    expect(await screen.findByText("Alice")).toBeVisible();
    expect(screen.getByText("created this Issue")).toBeVisible();
    expect(screen.getByText("2m ago")).toBeVisible();
    const avatarBox = document.querySelector(
      '.issue-timeline__avatar-box[data-avatar-kind="user"]',
    );
    expect(avatarBox).not.toBeNull();
    expect(avatarBox).toHaveTextContent("A");
  });

  it("renders month and year relative times", async () => {
    getIssueTimelineMock.mockResolvedValue({
      entries: [
        {
          actionType: "issue_created",
          actor: { name: "Alice", avatarPath: null, actorKind: "user" },
          createdAt: Date.now() - 400 * 86_400_000,
          source: "local",
        },
      ],
    });

    renderTimeline();

    expect(await screen.findByText("1y ago")).toBeVisible();
  });

  it("renders the agent actor with the agent logo instead of the user avatar", async () => {
    getIssueTimelineMock.mockResolvedValue({
      entries: [
        {
          actionType: "agent_session_started",
          actor: {
            name: "Codex",
            avatarPath: null,
            actorKind: "agent",
            agentType: "codex",
          },
          createdAt: Date.now() - 120_000,
          source: "local",
        },
      ],
    });

    renderTimeline();

    expect(await screen.findByText("Codex")).toBeVisible();
    const avatar = document.querySelector(".issue-timeline__avatar");
    expect(avatar).not.toBeNull();
    expect(avatar).toHaveAttribute("src", "agent-logo:codex");
  });

  it("renders the comment body for an agent comment entry", async () => {
    getIssueTimelineMock.mockResolvedValue({
      entries: [
        {
          actionType: "issue_comment_added",
          actor: {
            name: "Codex",
            avatarPath: null,
            actorKind: "agent",
            agentType: "codex",
          },
          commentBody: "已完成提交并验证通过",
          createdAt: Date.now() - 120_000,
          source: "local",
        },
      ],
    });

    renderTimeline();

    expect(await screen.findByText("已完成提交并验证通过")).toBeVisible();
    expect(
      document.querySelector(".issue-timeline__comment .forge-markdown"),
    ).toBeVisible();
  });

  it("lays out multi-line comments below the meta row, not inline with the avatar", async () => {
    const longBody = [
      "按 `matt-dev-workflow` 进入阶段 0。",
      "",
      "- 全量导入：`TodoMiggoImportService.importAllFromView`",
      "",
      "---",
      "",
      "「最新 n 条」按什么取？",
    ].join("\n");

    getIssueTimelineMock.mockResolvedValue({
      entries: [
        {
          actionType: "issue_comment_added",
          actor: {
            name: "codex",
            avatarPath: null,
            actorKind: "agent",
            agentType: "codex",
          },
          commentBody: longBody,
          createdAt: Date.now() - 120_000,
          source: "local",
        },
      ],
    });

    renderTimeline();

    expect(await screen.findByText(/进入阶段 0/)).toBeVisible();
    const entry = document.querySelector(".issue-timeline__entry--comment");
    expect(entry).not.toBeNull();
    expect(entry?.querySelector(".issue-timeline__meta")).not.toBeNull();
    expect(entry?.querySelector(".issue-timeline__comment")).not.toBeNull();
    // 元信息行与评论正文是兄弟节点，避免横向 flex 挤压 Markdown
    const meta = entry?.querySelector(".issue-timeline__meta");
    const comment = entry?.querySelector(".issue-timeline__comment");
    expect(meta?.nextElementSibling).toBe(comment);
    expect(screen.getByText("codex")).toBeVisible();
    // 评论条目不再把 action 文案塞进 meta
    expect(screen.queryByText("commented")).toBeNull();
  });

  it("shows a remote comment as remote instead of a local comment", async () => {
    getIssueTimelineMock.mockResolvedValue({
      entries: [
        {
          actionType: "remote_comment",
          actor: { name: "maya", avatarPath: null, actorKind: "remote" },
          commentBody: "mixed numbering",
          createdAt: Date.now() - 120_000,
          source: "remote",
        },
      ],
    });

    renderTimeline();

    expect(await screen.findByText("mixed numbering")).toBeVisible();
    expect(screen.getByText("Remote")).toBeVisible();
    expect(screen.queryByText("added a comment")).toBeNull();
  });

  it("shows a remote system event with a remote source", async () => {
    getIssueTimelineMock.mockResolvedValue({
      entries: [
        {
          actionType: "remote_event",
          actor: { name: "lin", avatarPath: null, actorKind: "remote" },
          createdAt: Date.now() - 120_000,
          source: "remote",
        },
      ],
    });

    renderTimeline();

    expect(await screen.findByText("recorded a system event")).toBeVisible();
    expect(screen.getByText("Remote")).toBeVisible();
    expect(screen.queryByText("added a comment")).toBeNull();
  });

  it("shows a local agent delivery as local", async () => {
    getIssueTimelineMock.mockResolvedValue({
      entries: [
        {
          actionType: "issue_comment_added",
          actor: {
            name: "Codex",
            avatarPath: null,
            actorKind: "agent",
            agentType: "codex",
          },
          commentBody: "local delivery",
          createdAt: Date.now() - 120_000,
          source: "local",
        },
      ],
    });

    renderTimeline();

    expect(await screen.findByText("local delivery")).toBeVisible();
    expect(screen.getByText("Local")).toBeVisible();
    expect(screen.queryByText("Remote")).toBeNull();
    expect(screen.queryByText("added a comment")).toBeNull();
  });

  it("renders remote avatarUrl and falls back to initial avatar on error without using local avatar", async () => {
    getIssueTimelineMock.mockResolvedValue({
      entries: [
        {
          actionType: "issue_created",
          actor: {
            name: "Alice",
            avatarPath: "/Users/alice/avatars/local-1.png",
            actorKind: "user",
          },
          createdAt: Date.now() - 180_000,
          source: "local",
        },
        {
          actionType: "remote_comment",
          actor: {
            name: "maya",
            avatarPath: null,
            avatarUrl: "https://avatars.githubusercontent.com/u/42",
            actorKind: "remote",
          },
          commentBody: "hello",
          createdAt: Date.now() - 120_000,
          source: "remote",
        },
        {
          actionType: "remote_event",
          actor: {
            name: "ghost",
            avatarPath: null,
            avatarUrl: "   ",
            actorKind: "remote",
          },
          createdAt: Date.now() - 60_000,
          source: "remote",
        },
        {
          actionType: "remote_event",
          actor: {
            name: "lin",
            avatarPath: null,
            avatarUrl: null,
            actorKind: "remote",
          },
          createdAt: Date.now() - 50_000,
          source: "remote",
        },
        {
          actionType: "remote_comment",
          actor: {
            name: "no-avatar-field",
            avatarPath: null,
            actorKind: "remote",
          },
          commentBody: "omitted avatarUrl",
          createdAt: Date.now() - 40_000,
          source: "remote",
        },
      ],
    });

    const { container } = renderTimeline();
    await screen.findByText("maya");

    const avatarBoxes = Array.from(
      container.querySelectorAll<HTMLElement>(".issue-timeline__avatar-box"),
    );
    expect(avatarBoxes).toHaveLength(5);
    expect(
      avatarBoxes[0].querySelector(".issue-timeline__avatar"),
    ).toHaveAttribute("src", "asset:///Users/alice/avatars/local-1.png");
    const mayaImg = avatarBoxes[1].querySelector(".issue-timeline__avatar")!;
    expect(mayaImg).toHaveAttribute(
      "src",
      "https://avatars.githubusercontent.com/u/42",
    );
    expect(avatarBoxes[2]).toHaveTextContent("G");
    expect(avatarBoxes[3]).toHaveTextContent("L");
    expect(avatarBoxes[4]).toHaveTextContent("N");

    fireEvent.error(mayaImg);
    expect(avatarBoxes[1].querySelector(".issue-timeline__avatar")).toBeNull();
    expect(avatarBoxes[1]).toHaveTextContent("M");
  });

  it("falls back local user avatar to initial on error and defaults missing agentType to codex", async () => {
    getIssueTimelineMock.mockResolvedValue({
      entries: [
        {
          actionType: "issue_created",
          actor: {
            name: "Alice",
            avatarPath: "/Users/alice/avatars/broken.png",
            actorKind: "user",
          },
          createdAt: Date.now() - 180_000,
          source: "local",
        },
        {
          actionType: "issue_comment_added",
          actor: {
            name: "Bob",
            avatarPath: "   ",
            actorKind: "user",
          },
          commentBody: "blank path",
          createdAt: Date.now() - 120_000,
          source: "local",
        },
        {
          actionType: "agent_session_started",
          actor: {
            name: "Agent",
            avatarPath: null,
            actorKind: "agent",
          },
          createdAt: Date.now() - 60_000,
          source: "local",
        },
      ],
    });

    const { container } = renderTimeline();
    await screen.findByText("Alice");

    const avatarBoxes = Array.from(
      container.querySelectorAll<HTMLElement>(".issue-timeline__avatar-box"),
    );
    const aliceImg = avatarBoxes[0].querySelector(".issue-timeline__avatar")!;
    expect(aliceImg).toHaveAttribute(
      "src",
      "asset:///Users/alice/avatars/broken.png",
    );
    expect(avatarBoxes[1]).toHaveTextContent("B");
    expect(
      avatarBoxes[2].querySelector(".issue-timeline__avatar"),
    ).toHaveAttribute("src", "agent-logo:codex");

    fireEvent.error(aliceImg);
    expect(avatarBoxes[0].querySelector(".issue-timeline__avatar")).toBeNull();
    expect(avatarBoxes[0]).toHaveTextContent("A");
  });

  it("reloads on valid user-profile-changed and issue-timeline-changed events and recovers from failedSrc", async () => {
    const now = Date.now();
    getIssueTimelineMock
      .mockResolvedValueOnce({
        entries: [
          {
            actionType: "issue_created",
            actor: {
              name: "Alice",
              avatarPath: "/Users/alice/avatars/profile-1.png",
              actorKind: "user",
            },
            createdAt: now - 120_000,
            source: "local",
          },
        ],
      })
      .mockResolvedValueOnce({
        entries: [
          {
            actionType: "issue_created",
            actor: {
              name: "Alice",
              avatarPath: "/Users/alice/avatars/profile-2.png",
              actorKind: "user",
            },
            createdAt: now - 120_000,
            source: "local",
          },
        ],
      })
      .mockResolvedValueOnce({
        entries: [
          {
            actionType: "issue_created",
            actor: {
              name: "Alice",
              avatarPath: "/Users/alice/avatars/profile-3.png",
              actorKind: "user",
            },
            createdAt: now - 120_000,
            source: "local",
          },
          {
            actionType: "remote_comment",
            actor: {
              name: "maya",
              avatarPath: null,
              avatarUrl: "https://avatars.githubusercontent.com/u/10",
              actorKind: "remote",
            },
            commentBody: "first remote avatar",
            createdAt: now - 60_000,
            source: "remote",
          },
        ],
      })
      .mockResolvedValueOnce({
        entries: [
          {
            actionType: "issue_created",
            actor: {
              name: "Alice",
              avatarPath: "/Users/alice/avatars/profile-3.png",
              actorKind: "user",
            },
            createdAt: now - 120_000,
            source: "local",
          },
          {
            actionType: "remote_comment",
            actor: {
              name: "maya",
              avatarPath: null,
              avatarUrl: "https://avatars.githubusercontent.com/u/11",
              actorKind: "remote",
            },
            commentBody: "updated remote avatar",
            createdAt: now - 60_000,
            source: "remote",
          },
        ],
      })
      .mockResolvedValueOnce({
        entries: [
          {
            actionType: "issue_created",
            actor: {
              name: "Alice",
              avatarPath: "/Users/alice/avatars/profile-3.png",
              actorKind: "user",
            },
            createdAt: now - 120_000,
            source: "local",
          },
          {
            actionType: "remote_comment",
            actor: {
              name: "maya",
              avatarPath: null,
              avatarUrl: "https://avatars.githubusercontent.com/u/12",
              actorKind: "remote",
            },
            commentBody: "session-only payload reload",
            createdAt: now - 60_000,
            source: "remote",
          },
        ],
      });

    const { container } = renderTimeline(2, 1);
    await screen.findByText("Alice");
    const avatarBoxes = container.querySelectorAll<HTMLElement>(
      ".issue-timeline__avatar-box",
    );
    const aliceBox = avatarBoxes[0];
    const aliceInitialImg = aliceBox.querySelector<HTMLImageElement>(
      ".issue-timeline__avatar",
    )!;
    fireEvent.error(aliceInitialImg);
    expect(aliceBox.querySelector(".issue-timeline__avatar")).toBeNull();
    expect(aliceBox).toHaveTextContent("A");

    await act(async () => {
      emitTauriEvent(USER_PROFILE_CHANGED_EVENT, null);
      emitTauriEvent(USER_PROFILE_CHANGED_EVENT, "invalid");
      emitTauriEvent(USER_PROFILE_CHANGED_EVENT, []);
      emitTauriEvent(ISSUE_TIMELINE_CHANGED_EVENT, { issueId: 999 });
      await Promise.resolve();
    });
    expect(getIssueTimelineMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      emitTauriEvent(USER_PROFILE_CHANGED_EVENT, {
        profileId: 1,
        name: "Alice",
        avatarPath: "/Users/alice/avatars/profile-2.png",
      });
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(aliceBox.querySelector(".issue-timeline__avatar")).toHaveAttribute(
        "src",
        "asset:///Users/alice/avatars/profile-2.png",
      );
    });
    expect(getIssueTimelineMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      emitTauriEvent(ISSUE_TIMELINE_CHANGED_EVENT, null);
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(aliceBox.querySelector(".issue-timeline__avatar")).toHaveAttribute(
        "src",
        "asset:///Users/alice/avatars/profile-3.png",
      );
    });
    expect(getIssueTimelineMock).toHaveBeenCalledTimes(3);

    const boxesAfterNullReload = container.querySelectorAll<HTMLElement>(
      ".issue-timeline__avatar-box",
    );
    const mayaFirstImg =
      boxesAfterNullReload[1].querySelector<HTMLImageElement>(
        ".issue-timeline__avatar",
      )!;
    expect(mayaFirstImg).toHaveAttribute(
      "src",
      "https://avatars.githubusercontent.com/u/10",
    );
    fireEvent.error(mayaFirstImg);
    expect(boxesAfterNullReload[1]).toHaveTextContent("M");

    await act(async () => {
      emitTauriEvent(ISSUE_TIMELINE_CHANGED_EVENT, {
        issueId: 2,
        sessionId: null,
      });
      await Promise.resolve();
    });
    await waitFor(() => {
      const updatedBoxes = container.querySelectorAll<HTMLElement>(
        ".issue-timeline__avatar-box",
      );
      expect(
        updatedBoxes[1].querySelector(".issue-timeline__avatar"),
      ).toHaveAttribute("src", "https://avatars.githubusercontent.com/u/11");
    });
    expect(getIssueTimelineMock).toHaveBeenCalledTimes(4);

    await act(async () => {
      emitTauriEvent(ISSUE_TIMELINE_CHANGED_EVENT, { sessionId: 7 });
      await Promise.resolve();
    });
    await waitFor(() => {
      const latestBoxes = container.querySelectorAll<HTMLElement>(
        ".issue-timeline__avatar-box",
      );
      expect(
        latestBoxes[1].querySelector(".issue-timeline__avatar"),
      ).toHaveAttribute("src", "https://avatars.githubusercontent.com/u/12");
    });
    expect(getIssueTimelineMock).toHaveBeenCalledTimes(5);
  });

  it("ignores stale responses when reload or issueId changes and tolerates failed requests", async () => {
    const initial = deferred<IssueTimelineResponse>();
    const refreshed = deferred<IssueTimelineResponse>();
    const nextIssue = deferred<IssueTimelineResponse>();
    getIssueTimelineMock
      .mockReturnValueOnce(initial.promise)
      .mockReturnValueOnce(refreshed.promise)
      .mockReturnValueOnce(nextIssue.promise);

    const { rerender, unmount } = renderTimeline(2, 1);
    await waitFor(() => {
      expect(eventState.listeners.has(USER_PROFILE_CHANGED_EVENT)).toBe(true);
    });

    await act(async () => {
      emitTauriEvent(USER_PROFILE_CHANGED_EVENT, {
        profileId: 1,
        name: "Alice",
        avatarPath: "/new.png",
      });
      await Promise.resolve();
    });

    await act(async () => {
      refreshed.resolve({
        entries: [
          {
            actionType: "issue_created",
            actor: { name: "FreshUser", avatarPath: null, actorKind: "user" },
            createdAt: Date.now() - 60_000,
            source: "local",
          },
        ],
      });
      await Promise.resolve();
    });
    expect(await screen.findByText("FreshUser")).toBeVisible();

    await act(async () => {
      initial.resolve({
        entries: [
          {
            actionType: "issue_created",
            actor: { name: "StaleUser", avatarPath: null, actorKind: "user" },
            createdAt: Date.now() - 60_000,
            source: "local",
          },
        ],
      });
      await Promise.resolve();
    });
    expect(screen.queryByText("StaleUser")).toBeNull();
    expect(screen.getByText("FreshUser")).toBeVisible();

    rerender(
      <I18nProvider fixedLocale="en">
        <IssueTimeline issueId={99} projectId={1} />
      </I18nProvider>,
    );
    expect(screen.queryByText("FreshUser")).toBeNull();

    await act(async () => {
      nextIssue.reject(new Error("boom"));
      await Promise.resolve();
    });
    expect(screen.queryByText("FreshUser")).toBeNull();
    expect(
      screen.getByRole("heading", { name: "Comments & Activity (0)" }),
    ).toBeVisible();

    const lateUnmount = deferred<IssueTimelineResponse>();
    getIssueTimelineMock.mockReturnValueOnce(lateUnmount.promise);
    const second = renderTimeline(100, 1);
    second.unmount();
    unmount();
    await act(async () => {
      lateUnmount.resolve({ entries: [] });
      await Promise.resolve();
    });
  });

  it("renders system (RedWhisk & Workflow Engine), agent (logo & abbr fallback), and user (with blank-name U fallback) avatars distinctly", async () => {
    getIssueTimelineMock.mockResolvedValue({
      entries: [
        {
          actionType: "issue_status_changed",
          actor: { name: "RedWhisk", avatarPath: null, actorKind: "system" },
          createdAt: Date.now() - 240_000,
          source: "local",
        },
        {
          actionType: "remote_origin",
          actor: {
            name: "工作流引擎",
            avatarPath: null,
            actorKind: "system",
          },
          commentBody: "#42",
          createdAt: Date.now() - 180_000,
          source: "local",
        },
        {
          actionType: "agent_session_started",
          actor: {
            name: "架构师",
            avatarPath: null,
            actorKind: "agent",
            agentType: "claude",
          },
          createdAt: Date.now() - 120_000,
          source: "local",
        },
        {
          actionType: "issue_comment_added",
          actor: {
            name: "Alice",
            avatarPath: null,
            actorKind: "user",
          },
          commentBody: "看起来不错",
          createdAt: Date.now() - 60_000,
          source: "local",
        },
        {
          actionType: "issue_comment_added",
          actor: {
            name: "   ",
            avatarPath: null,
            actorKind: "user",
          },
          commentBody: "匿名评论",
          createdAt: Date.now() - 30_000,
          source: "local",
        },
      ],
    });

    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <IssueTimeline issueId={2} projectId={1} />
      </I18nProvider>,
    );
    await screen.findByText("RedWhisk");
    expect(screen.getByText(/曾是远程 Issue #42/)).toBeInTheDocument();

    const sysBoxes = container.querySelectorAll(
      '.issue-timeline__avatar-box[data-avatar-kind="system"]',
    );
    expect(sysBoxes).toHaveLength(2);
    expect(sysBoxes[0]?.querySelector("svg")).not.toBeNull();
    expect(sysBoxes[1]?.querySelector("svg")).not.toBeNull();

    const agentBox = container.querySelector(
      '.issue-timeline__avatar-box[data-avatar-kind="agent"]',
    );
    expect(agentBox).not.toBeNull();
    const agentImg = agentBox?.querySelector("img.issue-timeline__avatar");
    expect(agentImg).toHaveAttribute("src", "agent-logo:claude");
    fireEvent.error(agentImg!);
    expect(agentBox?.querySelector("img")).toBeNull();
    expect(agentBox).toHaveTextContent("CC");

    const userBoxes = container.querySelectorAll(
      '.issue-timeline__avatar-box[data-avatar-kind="user"]',
    );
    expect(userBoxes).toHaveLength(2);
    expect(userBoxes[0]).toHaveTextContent("A");
    expect(userBoxes[1]).toHaveTextContent("U");
  });

  it("supports comment submission, Cmd/Ctrl+Enter, blank guard, error preservation, and resets draft on issueId switch", async () => {
    const user = userEvent.setup();
    getIssueTimelineMock.mockResolvedValue({ entries: [] });
    const pendingSubmit = deferred<void>();
    addIssueCommentMock
      .mockReturnValueOnce(pendingSubmit.promise)
      .mockRejectedValueOnce(new Error("comment failed"))
      .mockResolvedValueOnce(undefined);

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssueTimeline issueId={2} projectId={1} />
      </I18nProvider>,
    );

    const input = await screen.findByPlaceholderText("追加评论…");
    const submitBtn = screen.getByRole("button", { name: "评论" });
    expect(submitBtn).toBeDisabled();

    // 空白输入拦截
    await user.type(input, "   ");
    expect(submitBtn).toBeDisabled();
    fireEvent.submit(submitBtn.closest("form")!);
    expect(addIssueCommentMock).not.toHaveBeenCalled();

    // 正常提交期间防重，成功后清空草稿
    await user.clear(input);
    await user.type(input, "第一条本地评论");
    expect(submitBtn).toBeEnabled();
    await user.click(submitBtn);
    expect(addIssueCommentMock).toHaveBeenCalledTimes(1);
    expect(addIssueCommentMock).toHaveBeenCalledWith({
      projectId: 1,
      issueId: 2,
      body: "第一条本地评论",
    });
    expect(submitBtn).toBeDisabled();

    await act(async () => {
      pendingSubmit.resolve();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(input).toHaveValue("");
    });

    // 提交失败保留输入并内联提示
    await user.type(input, "失败后需保留");
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(addIssueCommentMock).toHaveBeenCalledTimes(2);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "comment failed",
    );
    expect(input).toHaveValue("失败后需保留");

    // 切换 issueId 重置草稿与错误态
    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueTimeline issueId={3} projectId={1} />
      </I18nProvider>,
    );
    expect(screen.getByPlaceholderText("追加评论…")).toHaveValue("");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("renders progress and delivery commentKind markdown bodies with progress style and skips empty body container", async () => {
    getIssueTimelineMock.mockResolvedValue({
      entries: [
        {
          actionType: "issue_comment_added",
          actor: {
            name: "Codex",
            avatarPath: null,
            actorKind: "agent",
            agentType: "codex",
          },
          commentBody: "### 阶段进展\n- 完成单测",
          commentKind: "progress",
          sourceLabel: "progress",
          runId: 11,
          createdAt: Date.now() - 180_000,
          source: "local",
        },
        {
          actionType: "issue_comment_added",
          actor: {
            name: "Claude",
            avatarPath: null,
            actorKind: "agent",
            agentType: "claude",
          },
          commentBody: "**交付摘要**：已通过全部门禁",
          commentKind: "delivery",
          sourceLabel: "delivery",
          runId: 12,
          createdAt: Date.now() - 120_000,
          source: "local",
        },
        {
          actionType: "issue_comment_added",
          actor: {
            name: "Codex",
            avatarPath: null,
            actorKind: "agent",
            agentType: "codex",
          },
          commentKind: "progress",
          sourceLabel: "progress",
          createdAt: Date.now() - 60_000,
          source: "local",
        },
      ],
    });

    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <IssueTimeline issueId={2} projectId={1} />
      </I18nProvider>,
    );

    await screen.findByText(/阶段进展/);
    const entries = container.querySelectorAll("li.issue-timeline__entry");
    expect(entries).toHaveLength(3);

    expect(entries[0]).toHaveClass("issue-timeline__entry--progress");
    expect(
      within(entries[0] as HTMLElement).getByRole("heading", {
        level: 3,
        name: "阶段进展",
      }),
    ).toBeVisible();

    expect(entries[1]).toHaveClass("issue-timeline__entry--progress");
    expect(
      within(entries[1] as HTMLElement).getByText("交付摘要").tagName,
    ).toBe("STRONG");
    expect(
      within(entries[1] as HTMLElement).getByText(/已通过全部门禁/),
    ).toBeVisible();

    expect(entries[2]).toHaveClass("issue-timeline__entry--progress");
    expect(entries[2]?.querySelector(".issue-timeline__comment")).toBeNull();
  });

  it("maps sourceLabel for GitHub, GitLab, Multica, progress, delivery, local and falls back to source", async () => {
    getIssueTimelineMock.mockResolvedValue({
      entries: [
        {
          actionType: "remote_comment",
          actor: { name: "Octocat", avatarPath: null, actorKind: "remote" },
          commentBody: "from github",
          sourceLabel: "GitHub",
          createdAt: Date.now() - 80_000,
          source: "remote",
        },
        {
          actionType: "remote_comment",
          actor: { name: "Tanuki", avatarPath: null, actorKind: "remote" },
          commentBody: "from gitlab",
          sourceLabel: "GitLab",
          createdAt: Date.now() - 70_000,
          source: "remote",
        },
        {
          actionType: "remote_comment",
          actor: { name: "Multi", avatarPath: null, actorKind: "remote" },
          commentBody: "from multica",
          sourceLabel: "Multica",
          createdAt: Date.now() - 60_000,
          source: "remote",
        },
        {
          actionType: "issue_comment_added",
          actor: {
            name: "Codex",
            avatarPath: null,
            actorKind: "agent",
            agentType: "codex",
          },
          commentBody: "progress note",
          commentKind: "progress",
          sourceLabel: "progress",
          createdAt: Date.now() - 50_000,
          source: "local",
        },
        {
          actionType: "issue_comment_added",
          actor: {
            name: "Codex",
            avatarPath: null,
            actorKind: "agent",
            agentType: "codex",
          },
          commentBody: "delivery note",
          commentKind: "delivery",
          sourceLabel: "delivery",
          createdAt: Date.now() - 40_000,
          source: "local",
        },
        {
          actionType: "issue_comment_added",
          actor: { name: "Alice", avatarPath: null, actorKind: "user" },
          commentBody: "local explicit",
          sourceLabel: "local",
          createdAt: Date.now() - 30_000,
          source: "local",
        },
        {
          actionType: "remote_comment",
          actor: { name: "Bob", avatarPath: null, actorKind: "remote" },
          commentBody: "remote fallback",
          createdAt: Date.now() - 20_000,
          source: "remote",
        },
        {
          actionType: "issue_comment_added",
          actor: { name: "Carol", avatarPath: null, actorKind: "user" },
          commentBody: "local fallback",
          createdAt: Date.now() - 10_000,
          source: "local",
        },
      ],
    });

    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <IssueTimeline issueId={2} projectId={1} />
      </I18nProvider>,
    );

    await screen.findByText("from github");
    const sources = Array.from(
      container.querySelectorAll(".issue-timeline__source"),
    ).map((node) => node.textContent);

    expect(sources).toEqual([
      "GitHub",
      "GitLab",
      "Multica",
      "自动进度",
      "单会话完成",
      "本地",
      "远程",
      "本地",
    ]);
  });

  it("renders Linear HTML linkback comment as a clickable link without exposing comments or raw HTML", async () => {
    const linkUrl =
      "https://linear.app/kafka1989/issue/KAF-52/治理已上架古典电子书抽取异常分级重抽清单并推进未上架-278-本筛选与候选上架";
    getIssueTimelineMock.mockResolvedValue({
      entries: [
        {
          actionType: "remote_comment",
          actor: { name: "Linear", avatarPath: null, actorKind: "remote" },
          commentBody: `<!-- linear-linkback --> <p><a href="${linkUrl}">KAF-52</a></p>`,
          sourceLabel: "Linear",
          createdAt: Date.now() - 10_000,
          source: "remote",
        },
      ],
    });

    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <IssueTimeline issueId={2} projectId={1} />
      </I18nProvider>,
    );

    const link = await screen.findByRole("link", { name: "KAF-52" });
    expect(link).toHaveAttribute("href", linkUrl);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noreferrer");
    expect(container.textContent).not.toContain("linear-linkback");
    expect(container.textContent).not.toContain("<!--");
    expect(container.textContent).not.toContain("<p>");
    expect(container.textContent).not.toContain("</a>");
    expect(container.textContent).not.toContain("按时间正序追加");
    expect(container.querySelector(".issue-timeline__hint")).toBeNull();
  });
});
