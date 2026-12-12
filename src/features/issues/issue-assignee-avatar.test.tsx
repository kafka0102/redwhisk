import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  UserProfileChangedEvent,
  UserProfileRecord,
} from "../../shared/commands/user-profile-commands";

const mockState = vi.hoisted(() => ({
  listeners: new Map<
    string,
    Set<(event: { payload: UserProfileChangedEvent }) => void>
  >(),
  listenMock: vi.fn(),
  getUserProfileMock: vi.fn<() => Promise<UserProfileRecord>>(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: (...args: unknown[]) => mockState.listenMock(...args),
}));

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => `asset://${path}`,
}));

vi.mock("../../shared/commands/user-profile-commands", () => ({
  USER_PROFILE_CHANGED_EVENT: "user-profile-changed",
  getUserProfile: () => mockState.getUserProfileMock(),
  updateUserProfile: vi.fn(),
}));

import { USER_PROFILE_CHANGED_EVENT } from "../../shared/commands/user-profile-commands";
import { I18nProvider } from "../../shared/i18n/i18n";
import {
  resetUserProfileAvatarStoreForTests,
  useUserProfileAvatar,
} from "../../shared/user-profile/use-user-profile-avatar";
import { makeIssueBoardRecord } from "../../test/issue-fixture";
import { IssueAssigneeAvatar } from "./issue-assignee-avatar";
import { IssueBoardList } from "./issue-board-list";
import type { IssueStatus } from "./issue-commands";
import type { IssueBoardRecord } from "./issue-mirror-commands";
import { IssuesKanban } from "./issues-kanban";

function emitUserProfileChanged(payload: UserProfileChangedEvent): void {
  const handlers = mockState.listeners.get(USER_PROFILE_CHANGED_EVENT);
  if (!handlers) {
    return;
  }
  for (const handler of Array.from(handlers)) {
    handler({ payload });
  }
}

function renderWithI18n(ui: React.ReactElement) {
  return render(<I18nProvider fixedLocale="en">{ui}</I18nProvider>);
}

async function flushAvatarStore(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function flushAndVerifyAvatarStore(
  expectedAvatarPath: string | null,
): Promise<void> {
  const storeProbe = renderHook(() => useUserProfileAvatar());
  try {
    await flushAvatarStore();
    expect(storeProbe.result.current).toBe(expectedAvatarPath);
  } finally {
    storeProbe.unmount();
  }
}

const DEFAULT_LANE_LOAD_STATE: Record<
  IssueStatus,
  { hasMore: boolean; isLoadingMore: boolean }
> = {
  planning: { hasMore: false, isLoadingMore: false },
  backlog: { hasMore: false, isLoadingMore: false },
  running: { hasMore: false, isLoadingMore: false },
  review: { hasMore: false, isLoadingMore: false },
  blocked: { hasMore: false, isLoadingMore: false },
  completed: { hasMore: false, isLoadingMore: false },
  cancelled: { hasMore: false, isLoadingMore: false },
};

describe("IssueAssigneeAvatar", () => {
  beforeEach(() => {
    resetUserProfileAvatarStoreForTests();
    mockState.listeners.clear();
    mockState.listenMock.mockReset();
    mockState.getUserProfileMock.mockReset();
    mockState.listenMock.mockImplementation(
      (
        eventName: string,
        handler: (event: { payload: UserProfileChangedEvent }) => void,
      ) => {
        const set =
          mockState.listeners.get(eventName) ??
          new Set<(event: { payload: UserProfileChangedEvent }) => void>();
        set.add(handler);
        mockState.listeners.set(eventName, set);
        return Promise.resolve(() => {
          set.delete(handler);
        });
      },
    );
  });

  afterEach(() => {
    resetUserProfileAvatarStoreForTests();
  });

  it("renders configured local user avatar for local issues and preserves label semantics", async () => {
    mockState.getUserProfileMock.mockResolvedValue({
      id: 1,
      name: "Alice",
      avatarPath: "/Users/alice/avatars/profile-1.png",
    });

    const { container } = renderWithI18n(
      <IssueAssigneeAvatar
        issue={makeIssueBoardRecord({ id: 1, source: "local" })}
      />,
    );

    const avatarHost = screen.getByRole("img", { name: "Assign to me" });
    expect(avatarHost.getAttribute("title")).toBe("Assign to me");

    await waitFor(() => {
      const img = container.querySelector("img");
      expect(img).not.toBeNull();
      expect(img).toHaveAttribute("alt", "");
      expect(img).toHaveAttribute(
        "src",
        "asset:///Users/alice/avatars/profile-1.png",
      );
    });
    expect(container.querySelector(".issue-assignee__glyph")).toBeNull();
  });

  it("renders default glyph for local issues when avatarPath is null or blank", async () => {
    mockState.getUserProfileMock.mockResolvedValueOnce({
      id: 1,
      name: "Alice",
      avatarPath: null,
    });

    const { container, unmount } = renderWithI18n(
      <IssueAssigneeAvatar
        issue={makeIssueBoardRecord({ id: 2, source: "local" })}
      />,
    );

    await flushAndVerifyAvatarStore(null);
    expect(mockState.getUserProfileMock).toHaveBeenCalledTimes(1);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector(".issue-assignee__glyph")).not.toBeNull();

    unmount();
    resetUserProfileAvatarStoreForTests();
    mockState.getUserProfileMock.mockResolvedValueOnce({
      id: 1,
      name: "Alice",
      avatarPath: "   ",
    });

    const blankRender = renderWithI18n(
      <IssueAssigneeAvatar
        issue={makeIssueBoardRecord({ id: 3, source: "local" })}
      />,
    );
    await flushAndVerifyAvatarStore(null);
    expect(mockState.getUserProfileMock).toHaveBeenCalledTimes(2);
    expect(blankRender.container.querySelector("img")).toBeNull();
    expect(
      blankRender.container.querySelector(".issue-assignee__glyph"),
    ).not.toBeNull();
  });

  it("falls back to default glyph on local avatar img error and recovers when user-profile-changed updates path", async () => {
    mockState.getUserProfileMock.mockResolvedValue({
      id: 1,
      name: "Alice",
      avatarPath: "/Users/alice/avatars/profile-1.png",
    });

    const { container } = renderWithI18n(
      <IssueAssigneeAvatar
        issue={makeIssueBoardRecord({ id: 4, source: "local" })}
      />,
    );

    await waitFor(() => {
      expect(container.querySelector("img")?.getAttribute("src")).toBe(
        "asset:///Users/alice/avatars/profile-1.png",
      );
    });

    const brokenImg = container.querySelector("img");
    expect(brokenImg).not.toBeNull();
    fireEvent.error(brokenImg!);

    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector(".issue-assignee__glyph")).not.toBeNull();

    act(() => {
      emitUserProfileChanged({
        profileId: 1,
        name: "Alice",
        avatarPath: "/Users/alice/avatars/profile-2.png",
      });
    });

    await waitFor(() => {
      const recoveredImg = container.querySelector("img");
      expect(recoveredImg).not.toBeNull();
      expect(recoveredImg).toHaveAttribute("alt", "");
      expect(recoveredImg).toHaveAttribute(
        "src",
        "asset:///Users/alice/avatars/profile-2.png",
      );
    });
    expect(container.querySelector(".issue-assignee__glyph")).toBeNull();
  });

  it("renders remote avatarUrl for assigned remote issues even when local avatar is configured", async () => {
    mockState.getUserProfileMock.mockResolvedValue({
      id: 1,
      name: "Alice",
      avatarPath: "/Users/alice/avatars/profile-local.png",
    });

    const { container } = renderWithI18n(
      <IssueAssigneeAvatar
        issue={makeIssueBoardRecord({
          id: 5,
          source: "remote",
          provider: "github",
          externalNumber: 42,
          remoteAssignee: {
            login: "octocat",
            name: "  ",
            avatarUrl: "  https://avatars.example/octocat.png  ",
          },
        })}
      />,
    );

    await flushAndVerifyAvatarStore("/Users/alice/avatars/profile-local.png");
    expect(mockState.getUserProfileMock).toHaveBeenCalledTimes(1);

    const avatarHost = screen.getByRole("img", {
      name: "Assignee octocat @octocat",
    });
    expect(avatarHost.getAttribute("title")).toBe("octocat @octocat");

    const img = container.querySelector("img");
    expect(img).not.toBeNull();
    expect(img).toHaveAttribute("alt", "");
    expect(img).toHaveAttribute("src", "https://avatars.example/octocat.png");
    expect(container.querySelector(".issue-assignee__glyph")).toBeNull();
  });

  it("falls back to default glyph on remote img error without using local avatar, and recovers when remote avatarUrl changes", async () => {
    mockState.getUserProfileMock.mockResolvedValue({
      id: 1,
      name: "Alice",
      avatarPath: "/Users/alice/avatars/profile-local.png",
    });

    const initialIssue = makeIssueBoardRecord({
      id: 6,
      source: "remote",
      provider: "github",
      externalNumber: 43,
      remoteAssignee: {
        login: "octocat",
        name: "Octo Cat",
        avatarUrl: "https://avatars.example/broken.png",
      },
    });

    const { container, rerender } = renderWithI18n(
      <IssueAssigneeAvatar issue={initialIssue} />,
    );

    await flushAndVerifyAvatarStore("/Users/alice/avatars/profile-local.png");
    expect(mockState.getUserProfileMock).toHaveBeenCalledTimes(1);

    const brokenImg = container.querySelector("img");
    expect(brokenImg).not.toBeNull();
    fireEvent.error(brokenImg!);

    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector(".issue-assignee__glyph")).not.toBeNull();

    const updatedIssue = makeIssueBoardRecord({
      id: 6,
      source: "remote",
      provider: "github",
      externalNumber: 43,
      remoteAssignee: {
        login: "octocat",
        name: "Octo Cat",
        avatarUrl: "https://avatars.example/recovered.png",
      },
    });

    rerender(
      <I18nProvider fixedLocale="en">
        <IssueAssigneeAvatar issue={updatedIssue} />
      </I18nProvider>,
    );

    const recoveredImg = container.querySelector("img");
    expect(recoveredImg).not.toBeNull();
    expect(recoveredImg).toHaveAttribute("alt", "");
    expect(recoveredImg).toHaveAttribute(
      "src",
      "https://avatars.example/recovered.png",
    );
    expect(container.querySelector(".issue-assignee__glyph")).toBeNull();
  });

  it("renders default glyph for assigned remote issue with null or blank avatarUrl without falling back to local avatar", async () => {
    mockState.getUserProfileMock.mockResolvedValue({
      id: 1,
      name: "Alice",
      avatarPath: "/Users/alice/avatars/profile-local.png",
    });

    const { container, rerender } = renderWithI18n(
      <IssueAssigneeAvatar
        issue={makeIssueBoardRecord({
          id: 7,
          source: "remote",
          provider: "gitlab",
          externalNumber: 44,
          remoteAssignee: {
            login: "bob",
            name: "Bob",
            avatarUrl: null,
          },
        })}
      />,
    );

    await flushAndVerifyAvatarStore("/Users/alice/avatars/profile-local.png");
    expect(mockState.getUserProfileMock).toHaveBeenCalledTimes(1);

    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector(".issue-assignee__glyph")).not.toBeNull();

    rerender(
      <I18nProvider fixedLocale="en">
        <IssueAssigneeAvatar
          issue={makeIssueBoardRecord({
            id: 7,
            source: "remote",
            provider: "gitlab",
            externalNumber: 44,
            remoteAssignee: {
              login: "bob",
              name: "Bob",
              avatarUrl: "   ",
            },
          })}
        />
      </I18nProvider>,
    );

    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector(".issue-assignee__glyph")).not.toBeNull();
  });

  it("renders nothing for unassigned remote issues even when local avatar is configured", async () => {
    mockState.getUserProfileMock.mockResolvedValue({
      id: 1,
      name: "Alice",
      avatarPath: "/Users/alice/avatars/profile-local.png",
    });

    const { container, rerender } = renderWithI18n(
      <IssueAssigneeAvatar
        issue={makeIssueBoardRecord({
          id: 8,
          source: "remote",
          provider: "github",
          externalNumber: 45,
          remoteAssignee: null,
        })}
      />,
    );

    await flushAndVerifyAvatarStore("/Users/alice/avatars/profile-local.png");
    expect(mockState.getUserProfileMock).toHaveBeenCalledTimes(1);
    expect(container.firstChild).toBeNull();

    rerender(
      <I18nProvider fixedLocale="en">
        <IssueAssigneeAvatar
          issue={makeIssueBoardRecord({
            id: 9,
            source: "remote",
            provider: "github",
            externalNumber: 46,
            remoteAssignee: {
              login: "   ",
              name: "Blank",
              avatarUrl: "https://avatars.example/should-not-render.png",
            },
          })}
        />
      </I18nProvider>,
    );
    expect(container.firstChild).toBeNull();
  });

  it("renders local, remote-with-avatar, remote-without-avatar, and unassigned-remote avatars consistently across IssuesKanban and IssueBoardList", async () => {
    mockState.getUserProfileMock.mockResolvedValue({
      id: 1,
      name: "Alice",
      avatarPath: "/Users/alice/avatars/profile-1.png",
    });

    const issues: IssueBoardRecord[] = [
      makeIssueBoardRecord({ id: 101, title: "Local Issue", source: "local" }),
      makeIssueBoardRecord({
        id: 102,
        title: "Remote Assigned With Avatar",
        source: "remote",
        provider: "github",
        externalNumber: 12,
        remoteAssignee: {
          login: "octocat",
          name: "Octocat",
          avatarUrl: "https://avatars.example/octocat.png",
        },
      }),
      makeIssueBoardRecord({
        id: 103,
        title: "Remote Assigned Without Avatar",
        source: "remote",
        provider: "gitlab",
        externalNumber: 13,
        remoteAssignee: {
          login: "bob",
          name: "Bob",
          avatarUrl: null,
        },
      }),
      makeIssueBoardRecord({
        id: 104,
        title: "Remote Unassigned",
        source: "remote",
        provider: "github",
        externalNumber: 14,
        remoteAssignee: null,
      }),
    ];

    const kanbanView = renderWithI18n(
      <IssuesKanban
        canRunIssue={() => false}
        cardRefs={{ current: new Map<number, HTMLButtonElement>() }}
        isLoading={false}
        laneLoadState={DEFAULT_LANE_LOAD_STATE}
        lanes={[
          {
            status: "backlog",
            label: "Backlog",
            issues,
            total: issues.length,
          },
        ]}
        renderIssueProjectBadge={(issue) => (
          <span>Project {issue.projectId}</span>
        )}
        selectedIssueId={null}
        toDescriptionExcerpt={(text) => text}
        onLoadMore={vi.fn()}
        onOpenIssue={vi.fn()}
        onRunIssue={vi.fn()}
      />,
    );

    await waitFor(() => {
      const localCard = kanbanView.container
        .querySelector('[aria-label="Local Issue"]')
        ?.closest(".issue-card__shell");
      expect(localCard?.querySelector("img")?.getAttribute("src")).toBe(
        "asset:///Users/alice/avatars/profile-1.png",
      );
    });

    const remoteWithAvatarCard = kanbanView.container
      .querySelector('[aria-label="Remote Assigned With Avatar"]')
      ?.closest(".issue-card__shell");
    expect(
      remoteWithAvatarCard?.querySelector("img")?.getAttribute("src"),
    ).toBe("https://avatars.example/octocat.png");

    const remoteNoAvatarCard = kanbanView.container
      .querySelector('[aria-label="Remote Assigned Without Avatar"]')
      ?.closest(".issue-card__shell");
    expect(remoteNoAvatarCard?.querySelector("img")).toBeNull();
    expect(
      remoteNoAvatarCard?.querySelector(".issue-assignee__glyph"),
    ).not.toBeNull();

    const remoteUnassignedCard = kanbanView.container
      .querySelector('[aria-label="Remote Unassigned"]')
      ?.closest(".issue-card__shell");
    expect(remoteUnassignedCard?.querySelector(".issue-assignee")).toBeNull();

    kanbanView.unmount();

    const listView = renderWithI18n(
      <IssueBoardList
        bucket="open"
        isLoading={false}
        issues={issues}
        selectedIssueId={null}
        toDescriptionExcerpt={(text) => text}
        onOpenIssue={vi.fn()}
      />,
    );

    await waitFor(() => {
      const localRow = listView.container
        .querySelector('[aria-label="Local Issue"]')
        ?.closest(".issue-list-row");
      expect(localRow?.querySelector("img")?.getAttribute("src")).toBe(
        "asset:///Users/alice/avatars/profile-1.png",
      );
    });

    const remoteWithAvatarRow = listView.container
      .querySelector('[aria-label="Remote Assigned With Avatar"]')
      ?.closest(".issue-list-row");
    expect(remoteWithAvatarRow?.querySelector("img")?.getAttribute("src")).toBe(
      "https://avatars.example/octocat.png",
    );

    const remoteNoAvatarRow = listView.container
      .querySelector('[aria-label="Remote Assigned Without Avatar"]')
      ?.closest(".issue-list-row");
    expect(remoteNoAvatarRow?.querySelector("img")).toBeNull();
    expect(
      remoteNoAvatarRow?.querySelector(".issue-assignee__glyph"),
    ).not.toBeNull();

    const remoteUnassignedRow = listView.container
      .querySelector('[aria-label="Remote Unassigned"]')
      ?.closest(".issue-list-row");
    expect(remoteUnassignedRow?.querySelector(".issue-assignee")).toBeNull();
  });
});
