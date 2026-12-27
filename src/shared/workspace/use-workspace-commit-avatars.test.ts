import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { commitAuthorKey } from "./commit-author-avatar-model";
import {
  resetWorkspaceCommitAvatarCacheForTests,
  useWorkspaceCommitAvatars,
} from "./use-workspace-commit-avatars";
import {
  resolveWorkspaceCommitAuthorAvatars,
  type WorkspaceCommitRecord,
} from "./workspace-commands";

vi.mock("./workspace-commands", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./workspace-commands")>();
  return {
    ...actual,
    resolveWorkspaceCommitAuthorAvatars: vi.fn(),
  };
});

const resolveAvatarsMock = vi.mocked(resolveWorkspaceCommitAuthorAvatars);

function createCommit(
  overrides: Partial<WorkspaceCommitRecord> = {},
): WorkspaceCommitRecord {
  return {
    hash: "1111111111111111111111111111111111111111",
    shortHash: "1111111",
    message: "feat: sample commit",
    authorName: "Alice",
    authorEmail: "alice@example.com",
    committedAt: 1_700_000_000,
    files: [],
    isPushed: false,
    pushedTo: null,
    isCreatedInWorktree: true,
    ...overrides,
  };
}

describe("useWorkspaceCommitAvatars", () => {
  beforeEach(() => {
    resolveAvatarsMock.mockReset();
    resetWorkspaceCommitAvatarCacheForTests();
  });

  it("resolves avatars when enabled prop is omitted (default = true) for Changes Activity input without sessionId", async () => {
    resolveAvatarsMock.mockResolvedValue({
      avatars: [
        {
          authorKey: "email:alice@example.com",
          avatarUrl: "https://avatars.example/alice.png",
        },
      ],
    });

    const commits = [createCommit()];
    const { result } = renderHook(() =>
      useWorkspaceCommitAvatars(
        { projectId: 11, workspacePath: "/tmp/repo-main" },
        commits,
      ),
    );

    await waitFor(() => {
      expect(result.current.get("email:alice@example.com")).toBe(
        "https://avatars.example/alice.png",
      );
    });

    expect(resolveAvatarsMock).toHaveBeenCalledTimes(1);
    expect(resolveAvatarsMock).toHaveBeenCalledWith({
      projectId: 11,
      sessionId: null,
      workspacePath: "/tmp/repo-main",
      authors: [
        {
          authorName: "Alice",
          authorEmail: "alice@example.com",
          commitHash: "1111111111111111111111111111111111111111",
        },
      ],
    });
  });

  it("supports Session side input with sessionId", async () => {
    resolveAvatarsMock.mockResolvedValue({
      avatars: [
        {
          authorKey: "name:bob",
          avatarUrl: "https://avatars.example/bob.png",
        },
      ],
    });

    const commits = [
      createCommit({
        hash: "22222222",
        authorName: "Bob",
        authorEmail: null,
      }),
    ];

    const { result } = renderHook(() =>
      useWorkspaceCommitAvatars(
        { projectId: 22, sessionId: 99, workspacePath: "/tmp/wt-99" },
        commits,
        true,
      ),
    );

    await waitFor(() => {
      expect(result.current.get("name:bob")).toBe(
        "https://avatars.example/bob.png",
      );
    });

    expect(resolveAvatarsMock).toHaveBeenCalledWith({
      projectId: 22,
      sessionId: 99,
      workspacePath: "/tmp/wt-99",
      authors: [
        {
          authorName: "Bob",
          authorEmail: null,
          commitHash: "22222222",
        },
      ],
    });
  });

  it("does not invoke IPC when enabled is false, workspaceInput is null, commits is empty, or all authors are blank", () => {
    renderHook(() =>
      useWorkspaceCommitAvatars(
        { projectId: 1, workspacePath: "/tmp/a" },
        [createCommit()],
        false,
      ),
    );
    renderHook(() => useWorkspaceCommitAvatars(null, [createCommit()], true));
    renderHook(() =>
      useWorkspaceCommitAvatars(
        { projectId: 1, workspacePath: "/tmp/a" },
        [],
        true,
      ),
    );
    renderHook(() =>
      useWorkspaceCommitAvatars(
        { projectId: 1, workspacePath: "/tmp/a" },
        [createCommit({ authorName: "   ", authorEmail: "  " })],
        true,
      ),
    );

    expect(resolveAvatarsMock).not.toHaveBeenCalled();
  });

  it("deduplicates same author commits keeping first commitHash, deduplicates in-flight, and reuses cache on refresh", async () => {
    let resolvePending!: (value: {
      avatars: Array<{ authorKey: string; avatarUrl: string }>;
    }) => void;
    resolveAvatarsMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePending = resolve;
        }),
    );

    const commits = [
      createCommit({
        hash: "newest-hash",
        authorName: "Alice",
        authorEmail: "Alice@Example.com",
      }),
      createCommit({
        hash: "older-hash",
        authorName: "Alice Old",
        authorEmail: "alice@example.com",
      }),
      createCommit({
        hash: "blank-hash",
        authorName: "   ",
        authorEmail: "  ",
      }),
      createCommit({
        hash: "bob-hash",
        authorName: "Bob",
        authorEmail: null,
      }),
    ];

    const { result, rerender } = renderHook(
      ({ items }) =>
        useWorkspaceCommitAvatars(
          { projectId: 33, workspacePath: "/tmp/repo" },
          items,
          true,
        ),
      { initialProps: { items: commits } },
    );

    expect(resolveAvatarsMock).toHaveBeenCalledTimes(1);
    expect(resolveAvatarsMock).toHaveBeenCalledWith({
      projectId: 33,
      sessionId: null,
      workspacePath: "/tmp/repo",
      authors: [
        {
          authorName: "Alice",
          authorEmail: "Alice@Example.com",
          commitHash: "newest-hash",
        },
        {
          authorName: "Bob",
          authorEmail: null,
          commitHash: "bob-hash",
        },
      ],
    });

    // Polling rerender while in-flight must not issue duplicate request
    rerender({ items: [...commits] });
    expect(resolveAvatarsMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolvePending({
        avatars: [
          {
            authorKey: commitAuthorKey("Alice", "Alice@Example.com"),
            avatarUrl: "https://avatars.example/alice.png",
          },
        ],
      });
    });

    await waitFor(() => {
      expect(result.current.get("email:alice@example.com")).toBe(
        "https://avatars.example/alice.png",
      );
      expect(result.current.get("name:bob")).toBeNull();
    });

    // Polling rerender after cache hit and negative cache hit must not issue IPC
    rerender({ items: [...commits] });
    expect(resolveAvatarsMock).toHaveBeenCalledTimes(1);
  });

  it("writes cache without warning when unmounted before resolution and reuses cache immediately on remount", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    let resolvePending!: (value: {
      avatars: Array<{ authorKey: string; avatarUrl: string }>;
    }) => void;
    resolveAvatarsMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePending = resolve;
        }),
    );

    const commits = [createCommit()];
    const first = renderHook(() =>
      useWorkspaceCommitAvatars(
        { projectId: 44, workspacePath: "/tmp/repo-44" },
        commits,
      ),
    );

    first.unmount();

    await act(async () => {
      resolvePending({
        avatars: [
          {
            authorKey: "email:alice@example.com",
            avatarUrl: "https://avatars.example/alice-cached.png",
          },
        ],
      });
    });

    const second = renderHook(() =>
      useWorkspaceCommitAvatars(
        { projectId: 44, workspacePath: "/tmp/repo-44" },
        commits,
      ),
    );

    expect(second.result.current.get("email:alice@example.com")).toBe(
      "https://avatars.example/alice-cached.png",
    );
    expect(resolveAvatarsMock).toHaveBeenCalledTimes(1);
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("isolates cache across projectIds and negative-caches rejected IPC without leaving in-flight stuck", async () => {
    resolveAvatarsMock
      .mockRejectedValueOnce(new Error("ipc failed"))
      .mockResolvedValueOnce({
        avatars: [
          {
            authorKey: "email:alice@example.com",
            avatarUrl: "https://avatars.example/alice-p2.png",
          },
        ],
      });

    const commits = [createCommit()];
    const { result, rerender } = renderHook(
      ({ projectId }) =>
        useWorkspaceCommitAvatars(
          { projectId, workspacePath: `/tmp/repo-${projectId}` },
          commits,
        ),
      { initialProps: { projectId: 101 } },
    );

    await waitFor(() => {
      expect(result.current.has("email:alice@example.com")).toBe(true);
    });
    expect(result.current.get("email:alice@example.com")).toBeNull();

    // Same projectId does not re-query negative-cached author
    rerender({ projectId: 101 });
    expect(resolveAvatarsMock).toHaveBeenCalledTimes(1);

    // Different projectId does not reuse project 101 cache
    rerender({ projectId: 102 });
    await waitFor(() => {
      expect(result.current.get("email:alice@example.com")).toBe(
        "https://avatars.example/alice-p2.png",
      );
    });
    expect(resolveAvatarsMock).toHaveBeenCalledTimes(2);
  });

  it("normalizes omitted workspacePath to null and clears in-flight when mock returns non-thenable", async () => {
    resolveAvatarsMock
      .mockReturnValueOnce(undefined as never)
      .mockResolvedValueOnce({
        avatars: [
          {
            authorKey: "email:alice@example.com",
            avatarUrl: "https://avatars.example/alice-12.png",
          },
        ],
      });

    const commits = [createCommit()];
    const { result, rerender } = renderHook(
      ({ items }) => useWorkspaceCommitAvatars({ projectId: 12 }, items),
      { initialProps: { items: commits } },
    );

    expect(resolveAvatarsMock).toHaveBeenCalledTimes(1);
    expect(resolveAvatarsMock).toHaveBeenCalledWith({
      projectId: 12,
      sessionId: null,
      workspacePath: null,
      authors: [
        {
          authorName: "Alice",
          authorEmail: "alice@example.com",
          commitHash: "1111111111111111111111111111111111111111",
        },
      ],
    });

    rerender({ items: [...commits] });
    await waitFor(() => {
      expect(result.current.get("email:alice@example.com")).toBe(
        "https://avatars.example/alice-12.png",
      );
    });
    expect(resolveAvatarsMock).toHaveBeenCalledTimes(2);
  });

  it("caps projectStores at 24, refreshes order on access, and evicts oldest idle store", async () => {
    resolveAvatarsMock.mockImplementation(async (input) => ({
      avatars: input.authors.map((author) => ({
        authorKey: commitAuthorKey(author.authorName, author.authorEmail),
        avatarUrl: `https://avatars.example/p${input.projectId}.png`,
      })),
    }));

    const commits = [createCommit()];
    for (let projectId = 1; projectId <= 24; projectId += 1) {
      const hook = renderHook(() =>
        useWorkspaceCommitAvatars(
          { projectId, workspacePath: `/tmp/repo-${projectId}` },
          commits,
        ),
      );
      await waitFor(() => {
        expect(hook.result.current.get("email:alice@example.com")).toBe(
          `https://avatars.example/p${projectId}.png`,
        );
      });
      hook.unmount();
    }

    // Touch project 1 so project 2 becomes oldest
    const touchP1 = renderHook(() =>
      useWorkspaceCommitAvatars(
        { projectId: 1, workspacePath: "/tmp/repo-1" },
        commits,
      ),
    );
    expect(touchP1.result.current.get("email:alice@example.com")).toBe(
      "https://avatars.example/p1.png",
    );
    touchP1.unmount();

    const p25 = renderHook(() =>
      useWorkspaceCommitAvatars(
        { projectId: 25, workspacePath: "/tmp/repo-25" },
        commits,
      ),
    );
    await waitFor(() => {
      expect(p25.result.current.get("email:alice@example.com")).toBe(
        "https://avatars.example/p25.png",
      );
    });
    p25.unmount();

    const callsBeforeRemount = resolveAvatarsMock.mock.calls.length;
    const remountP1 = renderHook(() =>
      useWorkspaceCommitAvatars(
        { projectId: 1, workspacePath: "/tmp/repo-1" },
        commits,
      ),
    );
    expect(remountP1.result.current.get("email:alice@example.com")).toBe(
      "https://avatars.example/p1.png",
    );
    expect(resolveAvatarsMock).toHaveBeenCalledTimes(callsBeforeRemount);
    remountP1.unmount();

    const remountP2 = renderHook(() =>
      useWorkspaceCommitAvatars(
        { projectId: 2, workspacePath: "/tmp/repo-2" },
        commits,
      ),
    );
    await waitFor(() => {
      expect(remountP2.result.current.get("email:alice@example.com")).toBe(
        "https://avatars.example/p2.png",
      );
    });
    expect(resolveAvatarsMock).toHaveBeenCalledTimes(callsBeforeRemount + 1);
    remountP2.unmount();
  });

  it("protects projectStores with active listeners when idle stores overflow 24", async () => {
    resolveAvatarsMock.mockImplementation(async (input) => ({
      avatars: input.authors.map((author) => ({
        authorKey: commitAuthorKey(author.authorName, author.authorEmail),
        avatarUrl: `https://avatars.example/p${input.projectId}.png`,
      })),
    }));

    const commits = [createCommit()];
    const activeP1 = renderHook(() =>
      useWorkspaceCommitAvatars(
        { projectId: 1, workspacePath: "/tmp/repo-1" },
        commits,
      ),
    );
    await waitFor(() => {
      expect(activeP1.result.current.get("email:alice@example.com")).toBe(
        "https://avatars.example/p1.png",
      );
    });

    for (let projectId = 2; projectId <= 25; projectId += 1) {
      const hook = renderHook(() =>
        useWorkspaceCommitAvatars(
          { projectId, workspacePath: `/tmp/repo-${projectId}` },
          commits,
        ),
      );
      await waitFor(() => {
        expect(hook.result.current.get("email:alice@example.com")).toBe(
          `https://avatars.example/p${projectId}.png`,
        );
      });
      hook.unmount();
    }

    const callsBeforeRemount = resolveAvatarsMock.mock.calls.length;
    activeP1.unmount();
    const remountP1 = renderHook(() =>
      useWorkspaceCommitAvatars(
        { projectId: 1, workspacePath: "/tmp/repo-1" },
        commits,
      ),
    );
    expect(remountP1.result.current.get("email:alice@example.com")).toBe(
      "https://avatars.example/p1.png",
    );
    expect(resolveAvatarsMock).toHaveBeenCalledTimes(callsBeforeRemount);
    remountP1.unmount();

    const remountP2 = renderHook(() =>
      useWorkspaceCommitAvatars(
        { projectId: 2, workspacePath: "/tmp/repo-2" },
        commits,
      ),
    );
    await waitFor(() => {
      expect(remountP2.result.current.get("email:alice@example.com")).toBe(
        "https://avatars.example/p2.png",
      );
    });
    expect(resolveAvatarsMock).toHaveBeenCalledTimes(callsBeforeRemount + 1);
    remountP2.unmount();
  });

  it("protects unmounted projectStores with in-flight requests when stores overflow 24", async () => {
    let resolveP1!: (value: {
      avatars: Array<{ authorKey: string; avatarUrl: string }>;
    }) => void;
    resolveAvatarsMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveP1 = resolve;
        }),
    );
    resolveAvatarsMock.mockImplementation(async (input) => ({
      avatars: input.authors.map((author) => ({
        authorKey: commitAuthorKey(author.authorName, author.authorEmail),
        avatarUrl: `https://avatars.example/p${input.projectId}.png`,
      })),
    }));

    const commits = [createCommit()];
    const p1 = renderHook(() =>
      useWorkspaceCommitAvatars(
        { projectId: 1, workspacePath: "/tmp/repo-1" },
        commits,
      ),
    );
    p1.unmount();

    for (let projectId = 2; projectId <= 25; projectId += 1) {
      const hook = renderHook(() =>
        useWorkspaceCommitAvatars(
          { projectId, workspacePath: `/tmp/repo-${projectId}` },
          commits,
        ),
      );
      await waitFor(() => {
        expect(hook.result.current.get("email:alice@example.com")).toBe(
          `https://avatars.example/p${projectId}.png`,
        );
      });
      hook.unmount();
    }

    await act(async () => {
      resolveP1({
        avatars: [
          {
            authorKey: "email:alice@example.com",
            avatarUrl: "https://avatars.example/p1-inflight.png",
          },
        ],
      });
    });

    const callsBeforeRemount = resolveAvatarsMock.mock.calls.length;
    const remountP1 = renderHook(() =>
      useWorkspaceCommitAvatars(
        { projectId: 1, workspacePath: "/tmp/repo-1" },
        commits,
      ),
    );
    expect(remountP1.result.current.get("email:alice@example.com")).toBe(
      "https://avatars.example/p1-inflight.png",
    );
    expect(resolveAvatarsMock).toHaveBeenCalledTimes(callsBeforeRemount);
    remountP1.unmount();
  });

  it("caps store.cache at 300, refreshes hit order, trims before snapshot, and protects in-flight authors", async () => {
    const authors300 = Array.from({ length: 300 }, (_, index) =>
      createCommit({
        hash: `hash-${index + 1}`,
        authorName: `Author ${index + 1}`,
        authorEmail: `a${index + 1}@example.com`,
      }),
    );
    const author301 = createCommit({
      hash: "hash-301",
      authorName: "Author 301",
      authorEmail: "a301@example.com",
    });

    resolveAvatarsMock.mockImplementation(async (input) => ({
      avatars: input.authors.map((author) => ({
        authorKey: commitAuthorKey(author.authorName, author.authorEmail),
        avatarUrl: `https://avatars.example/${author.authorEmail}.png`,
      })),
    }));

    const { result, rerender } = renderHook(
      ({ items }) =>
        useWorkspaceCommitAvatars(
          { projectId: 500, workspacePath: "/tmp/repo-500" },
          items,
        ),
      { initialProps: { items: authors300 } },
    );

    await waitFor(() => {
      expect(result.current.size).toBe(300);
    });

    // Touch a1 so a2 becomes oldest, then fetch a301
    rerender({ items: [authors300[0]!, author301] });
    await waitFor(() => {
      expect(result.current.has("email:a301@example.com")).toBe(true);
    });

    expect(result.current.size).toBe(300);
    expect(result.current.has("email:a1@example.com")).toBe(true);
    expect(result.current.has("email:a2@example.com")).toBe(false);

    // Verify in-flight author protection inside store.cache
    resetWorkspaceCommitAvatarCacheForTests();
    resolveAvatarsMock.mockReset();

    let resolveInFlight!: (value: {
      avatars: Array<{ authorKey: string; avatarUrl: string }>;
    }) => void;
    let resolveOverflowBatch!: (value: {
      avatars: Array<{ authorKey: string; avatarUrl: string }>;
    }) => void;
    resolveAvatarsMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveInFlight = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOverflowBatch = resolve;
          }),
      );

    const protectedAuthor = createCommit({
      hash: "protected-hash",
      authorName: "Protected",
      authorEmail: "protected@example.com",
    });

    const guardedHook = renderHook(
      ({ items }) =>
        useWorkspaceCommitAvatars(
          { projectId: 501, workspacePath: "/tmp/repo-501" },
          items,
        ),
      { initialProps: { items: [protectedAuthor] } },
    );

    guardedHook.rerender({ items: authors300 });

    await act(async () => {
      resolveOverflowBatch({
        avatars: [
          {
            authorKey: "email:protected@example.com",
            avatarUrl: "https://avatars.example/protected.png",
          },
          ...authors300.map((_, index) => ({
            authorKey: `email:a${index + 1}@example.com`,
            avatarUrl: `https://avatars.example/a${index + 1}.png`,
          })),
        ],
      });
    });

    await waitFor(() => {
      expect(guardedHook.result.current.size).toBe(300);
    });
    expect(guardedHook.result.current.get("email:protected@example.com")).toBe(
      "https://avatars.example/protected.png",
    );
    expect(guardedHook.result.current.has("email:a1@example.com")).toBe(false);

    await act(async () => {
      resolveInFlight({
        avatars: [
          {
            authorKey: "email:protected@example.com",
            avatarUrl: "https://avatars.example/protected.png",
          },
        ],
      });
    });
    guardedHook.unmount();
  });
});
