import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { USER_PROFILE_CHANGED_EVENT } from "../../../shared/commands/user-profile-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import {
  getIssueTimeline,
  type IssueTimelineResponse,
} from "../issue-commands";
import { ISSUE_TIMELINE_CHANGED_EVENT } from "../issue-timeline-commands";
import { IssueTimeline } from "./issue-timeline";

const eventState = vi.hoisted(() => ({
  listeners: new Map<string, Set<(event: { payload: unknown }) => void>>(),
  listenMock: vi.fn(),
}));

vi.mock("../issue-commands", () => ({
  getIssueTimeline: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: vi.fn((path: string) => `asset://${path}`),
}));

vi.mock("../../agents/agent-visuals", () => ({
  getAgentLogoSrc: vi.fn((agentType: string) => `agent-logo:${agentType}`),
}));

vi.mock("../../agents/message-stream/agent-markdown", () => ({
  AgentMarkdown: (props: { children: string }) => (
    <div data-testid="agent-markdown">{props.children}</div>
  ),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: (...args: unknown[]) => eventState.listenMock(...args),
}));

const getIssueTimelineMock = vi.mocked(getIssueTimeline);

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

  it("does not render the activity module when no entries exist", async () => {
    getIssueTimelineMock.mockResolvedValue({ entries: [] });

    renderTimeline();

    await waitFor(() => {
      expect(getIssueTimelineMock).toHaveBeenCalledWith({
        issueId: 2,
        projectId: 1,
      });
    });
    expect(screen.queryByRole("region", { name: "Activity" })).toBeNull();
    expect(screen.queryByText("Activity")).toBeNull();
  });

  it("renders the created entry with a fallback avatar and relative time", async () => {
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
      await screen.findByRole("region", { name: "Activity" }),
    ).toBeVisible();
    expect(screen.getByText("Alice")).toBeVisible();
    expect(screen.getByText("created this Issue")).toBeVisible();
    expect(screen.getByText("2m ago")).toBeVisible();
    expect(document.querySelector(".issue-timeline__avatar")).toHaveAttribute(
      "src",
      expect.stringContaining("default_user_profile"),
    );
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
    expect(screen.getByTestId("agent-markdown")).toBeVisible();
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

  it("renders remote avatarUrl and falls back to default avatar on error without using local avatar", async () => {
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

    const avatars = Array.from(
      container.querySelectorAll<HTMLImageElement>(".issue-timeline__avatar"),
    );
    expect(avatars).toHaveLength(5);
    expect(avatars[0]).toHaveAttribute(
      "src",
      "asset:///Users/alice/avatars/local-1.png",
    );
    expect(avatars[1]).toHaveAttribute(
      "src",
      "https://avatars.githubusercontent.com/u/42",
    );
    expect(avatars[2]).toHaveAttribute(
      "src",
      expect.stringContaining("default_user_profile"),
    );
    expect(avatars[3]).toHaveAttribute(
      "src",
      expect.stringContaining("default_user_profile"),
    );
    expect(avatars[4]).toHaveAttribute(
      "src",
      expect.stringContaining("default_user_profile"),
    );

    fireEvent.error(avatars[1]);
    expect(avatars[1]).toHaveAttribute(
      "src",
      expect.stringContaining("default_user_profile"),
    );
    expect(avatars[1].getAttribute("src")).not.toContain("local-1.png");
    expect(avatars[3].getAttribute("src")).not.toContain("local-1.png");
    expect(avatars[4].getAttribute("src")).not.toContain("local-1.png");
  });

  it("falls back local user avatar on error without looping on default fallback and defaults missing agentType to codex", async () => {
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

    const avatars = Array.from(
      container.querySelectorAll<HTMLImageElement>(".issue-timeline__avatar"),
    );
    expect(avatars[0]).toHaveAttribute(
      "src",
      "asset:///Users/alice/avatars/broken.png",
    );
    expect(avatars[1]).toHaveAttribute(
      "src",
      expect.stringContaining("default_user_profile"),
    );
    expect(avatars[2]).toHaveAttribute("src", "agent-logo:codex");

    fireEvent.error(avatars[0]);
    expect(avatars[0]).toHaveAttribute(
      "src",
      expect.stringContaining("default_user_profile"),
    );
    fireEvent.error(avatars[0]);
    expect(avatars[0]).toHaveAttribute(
      "src",
      expect.stringContaining("default_user_profile"),
    );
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
    const avatar = container.querySelector<HTMLImageElement>(
      ".issue-timeline__avatar",
    )!;
    fireEvent.error(avatar);
    expect(avatar).toHaveAttribute(
      "src",
      expect.stringContaining("default_user_profile"),
    );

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
      expect(avatar).toHaveAttribute(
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
      expect(avatar).toHaveAttribute(
        "src",
        "asset:///Users/alice/avatars/profile-3.png",
      );
    });
    expect(getIssueTimelineMock).toHaveBeenCalledTimes(3);

    const avatarsAfterNullReload = container.querySelectorAll<HTMLImageElement>(
      ".issue-timeline__avatar",
    );
    expect(avatarsAfterNullReload[1]).toHaveAttribute(
      "src",
      "https://avatars.githubusercontent.com/u/10",
    );
    fireEvent.error(avatarsAfterNullReload[1]);
    expect(avatarsAfterNullReload[1]).toHaveAttribute(
      "src",
      expect.stringContaining("default_user_profile"),
    );

    await act(async () => {
      emitTauriEvent(ISSUE_TIMELINE_CHANGED_EVENT, {
        issueId: 2,
        sessionId: null,
      });
      await Promise.resolve();
    });
    await waitFor(() => {
      const updatedAvatars = container.querySelectorAll<HTMLImageElement>(
        ".issue-timeline__avatar",
      );
      expect(updatedAvatars[1]).toHaveAttribute(
        "src",
        "https://avatars.githubusercontent.com/u/11",
      );
    });
    expect(getIssueTimelineMock).toHaveBeenCalledTimes(4);

    await act(async () => {
      emitTauriEvent(ISSUE_TIMELINE_CHANGED_EVENT, { sessionId: 7 });
      await Promise.resolve();
    });
    await waitFor(() => {
      const latestAvatars = container.querySelectorAll<HTMLImageElement>(
        ".issue-timeline__avatar",
      );
      expect(latestAvatars[1]).toHaveAttribute(
        "src",
        "https://avatars.githubusercontent.com/u/12",
      );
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
    expect(screen.queryByRole("region", { name: "Activity" })).toBeNull();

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
});
