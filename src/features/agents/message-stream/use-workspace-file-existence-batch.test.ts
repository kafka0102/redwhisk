import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WorkspaceFileExistenceBatchResponse } from "../../../shared/workspace/workspace-commands";
import type { SessionFileLinks } from "./session-file-links";
import {
  clearWorkspaceFileExistenceCacheForProject,
  clearWorkspaceFileExistenceCacheForSession,
  clearWorkspaceFileExistenceCacheForTest,
  MAX_BATCH_STAT_CONCURRENCY,
  MAX_BATCH_STAT_PATHS,
  useWorkspaceFileExistence,
} from "./use-workspace-file-existence";

vi.mock("../../../shared/workspace/workspace-commands", () => ({
  statProjectWorktreeFile: vi.fn(() => Promise.reject(new Error("legacy"))),
  statProjectWorktreeFiles: vi.fn(),
}));

const { statProjectWorktreeFile, statProjectWorktreeFiles } =
  await import("../../../shared/workspace/workspace-commands");
const legacyStatMock = vi.mocked(statProjectWorktreeFile);
const batchStatMock = vi.mocked(statProjectWorktreeFiles);

function fileLinks(sessionId: number, projectId = 1): SessionFileLinks {
  return {
    projectId,
    sessionId,
    workspacePath: "/Users/tester/repo",
    homePath: "/Users/tester",
    openFilePath: () => {},
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function existingBatch(
  filePaths: readonly string[],
  exists = true,
): WorkspaceFileExistenceBatchResponse {
  return {
    entries: filePaths.map((filePath) => ({ filePath, exists })),
  };
}

function renderExistence(
  sessionFileLinks: SessionFileLinks | undefined,
  candidatePaths: string[],
  debounceMs = 0,
) {
  return renderHook(
    (props: {
      sessionFileLinks: SessionFileLinks | undefined;
      candidatePaths: string[];
      debounceMs: number;
    }) =>
      useWorkspaceFileExistence(
        props.sessionFileLinks,
        props.candidatePaths,
        props.debounceMs,
      ),
    { initialProps: { sessionFileLinks, candidatePaths, debounceMs } },
  );
}

beforeEach(() => {
  vi.useRealTimers();
  legacyStatMock.mockReset();
  batchStatMock.mockReset();
  batchStatMock.mockImplementation(async ({ filePaths }) =>
    existingBatch(filePaths, true),
  );
  clearWorkspaceFileExistenceCacheForTest();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useWorkspaceFileExistence batching", () => {
  it("merges multiple paths from one message into a single deduplicated IPC call", async () => {
    batchStatMock.mockResolvedValue({
      entries: [
        { filePath: "src/a.ts", exists: true },
        { filePath: "src/b.ts", exists: false },
        { filePath: "src/c.ts", exists: true },
      ],
    });

    const { result } = renderExistence(fileLinks(7, 1), [
      "src/a.ts",
      "src/b.ts",
      "src/a.ts",
      "src/c.ts",
    ]);

    await waitFor(() => {
      expect(result.current("src/a.ts")).toBe(true);
      expect(result.current("src/c.ts")).toBe(true);
    });
    expect(result.current("src/b.ts")).toBe(false);
    expect(legacyStatMock).not.toHaveBeenCalled();
    expect(batchStatMock).toHaveBeenCalledTimes(1);
    expect(batchStatMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 7,
      filePaths: ["src/a.ts", "src/b.ts", "src/c.ts"],
    });
  });

  it("merges paths from multiple components mounted in the same frame into one IPC call per scope", async () => {
    const first = renderExistence(fileLinks(3, 1), [
      "src/one.ts",
      "src/shared.ts",
    ]);
    const second = renderExistence(fileLinks(3, 1), [
      "src/shared.ts",
      "src/two.ts",
    ]);
    const otherSession = renderExistence(fileLinks(4, 1), ["src/other.ts"]);

    await waitFor(() => {
      expect(first.result.current("src/one.ts")).toBe(true);
      expect(second.result.current("src/two.ts")).toBe(true);
      expect(otherSession.result.current("src/other.ts")).toBe(true);
    });

    expect(batchStatMock).toHaveBeenCalledTimes(2);
    expect(batchStatMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 3,
      filePaths: ["src/one.ts", "src/shared.ts", "src/two.ts"],
    });
    expect(batchStatMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 4,
      filePaths: ["src/other.ts"],
    });
  });

  it("chunks more than 100 paths and caps concurrent batch IPC requests at 2", async () => {
    expect(MAX_BATCH_STAT_PATHS).toBe(100);
    expect(MAX_BATCH_STAT_CONCURRENCY).toBe(2);
    const paths = Array.from(
      { length: 250 },
      (_, index) => `src/f-${index}.ts`,
    );
    let activeCount = 0;
    let maxActiveCount = 0;
    const deferreds: Array<{
      paths: string[];
      deferred: ReturnType<
        typeof createDeferred<WorkspaceFileExistenceBatchResponse>
      >;
    }> = [];

    batchStatMock.mockImplementation(({ filePaths }) => {
      activeCount += 1;
      maxActiveCount = Math.max(maxActiveCount, activeCount);
      const deferred = createDeferred<WorkspaceFileExistenceBatchResponse>();
      deferreds.push({ paths: filePaths, deferred });
      return deferred.promise.finally(() => {
        activeCount -= 1;
      });
    });

    const { result } = renderExistence(fileLinks(9, 1), paths);

    await waitFor(() => {
      expect(batchStatMock).toHaveBeenCalledTimes(2);
    });
    expect(deferreds[0]?.paths).toHaveLength(100);
    expect(deferreds[1]?.paths).toHaveLength(100);
    expect(maxActiveCount).toBe(2);

    await act(async () => {
      deferreds[0]?.deferred.resolve(existingBatch(deferreds[0].paths, true));
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(batchStatMock).toHaveBeenCalledTimes(3);
    });
    expect(deferreds[2]?.paths).toHaveLength(50);
    expect(maxActiveCount).toBe(2);

    await act(async () => {
      deferreds[1]?.deferred.resolve(existingBatch(deferreds[1].paths, true));
      deferreds[2]?.deferred.resolve(existingBatch(deferreds[2].paths, true));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(result.current("src/f-0.ts")).toBe(true);
      expect(result.current("src/f-150.ts")).toBe(true);
      expect(result.current("src/f-249.ts")).toBe(true);
    });
  });

  it("does not cache workspace-level rejections so subsequent mounts can retry", async () => {
    batchStatMock
      .mockRejectedValueOnce(new Error("workspace unavailable"))
      .mockResolvedValueOnce(existingBatch(["src/retry.ts"], true));

    const first = renderExistence(fileLinks(12, 2), ["src/retry.ts"]);
    await waitFor(() => {
      expect(batchStatMock).toHaveBeenCalledTimes(1);
    });
    expect(first.result.current("src/retry.ts")).toBe(false);
    first.unmount();

    const second = renderExistence(fileLinks(12, 2), ["src/retry.ts"]);
    await waitFor(() => {
      expect(second.result.current("src/retry.ts")).toBe(true);
    });
    expect(batchStatMock).toHaveBeenCalledTimes(2);
  });

  it("caches per-path exists: false responses without issuing duplicate IPC calls", async () => {
    batchStatMock.mockResolvedValueOnce(
      existingBatch(["src/missing.ts"], false),
    );

    const first = renderExistence(fileLinks(15, 1), ["src/missing.ts"]);
    await waitFor(() => {
      expect(batchStatMock).toHaveBeenCalledTimes(1);
    });
    expect(first.result.current("src/missing.ts")).toBe(false);
    first.unmount();

    const second = renderExistence(fileLinks(15, 1), ["src/missing.ts"]);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(second.result.current("src/missing.ts")).toBe(false);
    expect(batchStatMock).toHaveBeenCalledTimes(1);
  });

  it("deduplicates in-flight paths across microtasks and notifies both callers", async () => {
    const deferred = createDeferred<WorkspaceFileExistenceBatchResponse>();
    batchStatMock.mockReturnValueOnce(deferred.promise);

    const first = renderExistence(fileLinks(20, 1), ["src/inflight.ts"]);
    await act(async () => {
      await Promise.resolve();
    });
    expect(batchStatMock).toHaveBeenCalledTimes(1);

    const second = renderExistence(fileLinks(20, 1), ["src/inflight.ts"]);
    await act(async () => {
      await Promise.resolve();
    });
    expect(batchStatMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      deferred.resolve(existingBatch(["src/inflight.ts"], true));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(first.result.current("src/inflight.ts")).toBe(true);
      expect(second.result.current("src/inflight.ts")).toBe(true);
    });
  });

  it("drops queued microtask entries on project/session cleanup without affecting other scopes", async () => {
    const p1 = renderExistence(fileLinks(1, 1), ["src/drop-p1.ts"]);
    const p2 = renderExistence(fileLinks(1, 2), ["src/keep-p2.ts"]);
    const s9 = renderExistence(fileLinks(9, 2), ["src/drop-s9.ts"]);

    clearWorkspaceFileExistenceCacheForProject(1);
    clearWorkspaceFileExistenceCacheForSession(9);

    await waitFor(() => {
      expect(p2.result.current("src/keep-p2.ts")).toBe(true);
    });
    expect(batchStatMock).toHaveBeenCalledTimes(1);
    expect(batchStatMock).toHaveBeenCalledWith({
      projectId: 2,
      sessionId: 1,
      filePaths: ["src/keep-p2.ts"],
    });
    expect(p1.result.current("src/drop-p1.ts")).toBe(false);
    expect(s9.result.current("src/drop-s9.ts")).toBe(false);
  });

  it("prevents stale in-flight batch responses from writing after cleanup epoch bump", async () => {
    const staleDeferred = createDeferred<WorkspaceFileExistenceBatchResponse>();
    const freshDeferred = createDeferred<WorkspaceFileExistenceBatchResponse>();
    batchStatMock
      .mockReturnValueOnce(staleDeferred.promise)
      .mockReturnValueOnce(freshDeferred.promise);

    const first = renderExistence(fileLinks(2, 5), ["src/epoch.ts"]);
    await act(async () => {
      await Promise.resolve();
    });
    expect(batchStatMock).toHaveBeenCalledTimes(1);

    clearWorkspaceFileExistenceCacheForProject(5);
    first.unmount();

    const second = renderExistence(fileLinks(2, 5), ["src/epoch.ts"]);
    await act(async () => {
      await Promise.resolve();
    });
    expect(batchStatMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      staleDeferred.resolve(existingBatch(["src/epoch.ts"], true));
      await Promise.resolve();
    });
    expect(second.result.current("src/epoch.ts")).toBe(false);

    // Confirm the stale finally handler did not clear the fresh in-flight probe.
    const third = renderExistence(fileLinks(2, 5), ["src/epoch.ts"]);
    await act(async () => {
      await Promise.resolve();
    });
    expect(batchStatMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      freshDeferred.resolve(existingBatch(["src/epoch.ts"], true));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(second.result.current("src/epoch.ts")).toBe(true);
      expect(third.result.current("src/epoch.ts")).toBe(true);
    });
  });

  it("batches debounced paths through statProjectWorktreeFiles when debounceMs elapses", async () => {
    vi.useFakeTimers();

    const { result, rerender } = renderExistence(
      fileLinks(31, 1),
      ["src/a.ts", "src/half"],
      300,
    );
    expect(batchStatMock).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(100);
    });
    rerender({
      sessionFileLinks: fileLinks(31, 1),
      candidatePaths: ["src/a.ts", "src/b.ts"],
      debounceMs: 300,
    });

    await act(async () => {
      vi.advanceTimersByTime(300);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(batchStatMock).toHaveBeenCalledTimes(1);
    expect(batchStatMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 31,
      filePaths: ["src/a.ts", "src/b.ts"],
    });
    expect(result.current("src/a.ts")).toBe(true);
    expect(result.current("src/b.ts")).toBe(true);
  });

  it("does not schedule debounce timers when all candidate paths are already cached", async () => {
    vi.useFakeTimers();

    const first = renderExistence(fileLinks(32, 1), ["src/cached.ts"], 0);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(first.result.current("src/cached.ts")).toBe(true);
    first.unmount();

    batchStatMock.mockClear();
    const second = renderExistence(fileLinks(32, 1), ["src/cached.ts"], 300);
    expect(second.result.current("src/cached.ts")).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(batchStatMock).not.toHaveBeenCalled();
  });

  it("skips queued chunks after epoch bump without removing newer in-flight probes", async () => {
    const paths = Array.from(
      { length: 250 },
      (_, index) => `src/q-${index}.ts`,
    );
    const deferreds: Array<
      ReturnType<typeof createDeferred<WorkspaceFileExistenceBatchResponse>>
    > = [];
    batchStatMock.mockImplementation(() => {
      const deferred = createDeferred<WorkspaceFileExistenceBatchResponse>();
      deferreds.push(deferred);
      return deferred.promise;
    });

    const first = renderExistence(fileLinks(50, 1), paths);
    await waitFor(() => {
      expect(batchStatMock).toHaveBeenCalledTimes(2);
    });

    // Bump epoch via an unrelated project cleanup so chunk 2's in-flight entries still match.
    clearWorkspaceFileExistenceCacheForProject(999);
    await act(async () => {
      deferreds[0]?.resolve(existingBatch([], true));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(batchStatMock).toHaveBeenCalledTimes(2);

    // Clean up remaining active deferred before testing replacement in-flight protection.
    await act(async () => {
      deferreds[1]?.resolve(existingBatch([], true));
      await Promise.resolve();
    });
    first.unmount();

    // Restart chunk 2 path after project 1 cleanup so stale queued chunk sees a newer promise.
    clearWorkspaceFileExistenceCacheForTest();
    batchStatMock.mockReset();
    deferreds.length = 0;
    batchStatMock.mockImplementation(() => {
      const deferred = createDeferred<WorkspaceFileExistenceBatchResponse>();
      deferreds.push(deferred);
      return deferred.promise;
    });

    const second = renderExistence(fileLinks(51, 1), paths);
    await waitFor(() => {
      expect(batchStatMock).toHaveBeenCalledTimes(2);
    });
    clearWorkspaceFileExistenceCacheForProject(1);
    const replacement = renderExistence(fileLinks(51, 1), ["src/q-200.ts"]);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(batchStatMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      deferreds[0]?.resolve(existingBatch([], true));
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(batchStatMock).toHaveBeenCalledTimes(3);
    });

    await act(async () => {
      deferreds[1]?.resolve(existingBatch([], true));
      deferreds[2]?.resolve(existingBatch(["src/q-200.ts"], true));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(replacement.result.current("src/q-200.ts")).toBe(true);
    });
    second.unmount();
  });

  it("does not cache missing entries if backend omits a requested path", async () => {
    batchStatMock
      .mockResolvedValueOnce({
        entries: [{ filePath: "src/present.ts", exists: true }],
      })
      .mockResolvedValueOnce({
        entries: [{ filePath: "src/omitted.ts", exists: true }],
      });

    const first = renderExistence(fileLinks(40, 1), [
      "src/present.ts",
      "src/omitted.ts",
    ]);
    await waitFor(() => {
      expect(first.result.current("src/present.ts")).toBe(true);
    });
    expect(first.result.current("src/omitted.ts")).toBe(false);
    first.unmount();

    const second = renderExistence(fileLinks(40, 1), ["src/omitted.ts"]);
    await waitFor(() => {
      expect(second.result.current("src/omitted.ts")).toBe(true);
    });
    expect(batchStatMock).toHaveBeenCalledTimes(2);
  });
});
