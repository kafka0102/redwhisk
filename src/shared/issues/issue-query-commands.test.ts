import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeCommandMock = vi.fn();

vi.mock("../commands/command-client", () => ({
  invokeCommand: (...args: unknown[]) => invokeCommandMock(...args),
}));

import {
  ISSUE_DETAIL_CHANGED_EVENT,
  ISSUE_QUERY_CACHE_TTL_MS,
  ISSUE_SYNC_CHANGED_EVENT,
  MAX_ISSUE_QUERY_CACHE_ENTRIES,
  clearIssueQueryCacheForTest,
  fetchIssueByIdCached,
  getIssue,
  getIssueQueryVersionEntryCountForTest,
  invalidateIssueQueryCacheEntry,
  invalidateIssueQueryCacheForProject,
} from "./issue-query-commands";
import type { IssueRecord } from "./issue-record-types";

function makeIssue(overrides: Partial<IssueRecord> = {}): IssueRecord {
  return {
    id: 1,
    number: 1,
    projectId: 1,
    title: "Issue 1",
    description: "Description",
    attachments: [],
    labels: [],
    status: "running",
    linkedSessionId: null,
    linkedSessionStatus: null,
    linkedSessionAttention: null,
    linkedSessionLogPath: null,
    linkedSessionLatestOutput: null,
    linkedSessionAgentProfileId: null,
    linkedSessionDisplayMode: null,
    linkedSessionProviderSessionId: null,
    linkedSessionAgentType: null,
    createdAt: 1,
    updatedAt: 1,
    statusChangedAt: 1,
    parentIssueId: null,
    stage: 0,
    ...overrides,
  };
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

describe("issue-query-commands", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
    clearIssueQueryCacheForTest();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("exports stable event names and forwards getIssue input to get_issue", async () => {
    expect(ISSUE_SYNC_CHANGED_EVENT).toBe("issue-sync-changed");
    expect(ISSUE_DETAIL_CHANGED_EVENT).toBe("issue-detail-changed");

    const record = makeIssue({ id: 42, projectId: 7, title: "Target" });
    invokeCommandMock.mockResolvedValueOnce(record);

    const result = await getIssue({ projectId: 7, issueId: 42 });
    expect(invokeCommandMock).toHaveBeenCalledWith("get_issue", {
      input: { projectId: 7, issueId: 42 },
    });
    expect(result).toBe(record);
  });

  it("hits cache before TTL expires and refetches once TTL boundary is reached", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-26T00:00:00.000Z"));

    const first = makeIssue({ id: 10, projectId: 1, title: "v1" });
    const second = makeIssue({ id: 10, projectId: 1, title: "v2" });
    invokeCommandMock
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second);

    await expect(
      fetchIssueByIdCached({ projectId: 1, issueId: 10 }),
    ).resolves.toBe(first);
    vi.advanceTimersByTime(ISSUE_QUERY_CACHE_TTL_MS - 1);
    await expect(
      fetchIssueByIdCached({ projectId: 1, issueId: 10 }),
    ).resolves.toBe(first);
    expect(invokeCommandMock).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    await expect(
      fetchIssueByIdCached({ projectId: 1, issueId: 10 }),
    ).resolves.toBe(second);
    expect(invokeCommandMock).toHaveBeenCalledTimes(2);
  });

  it("deduplicates concurrent in-flight requests per (projectId, issueId)", async () => {
    const req1 = deferred<IssueRecord>();
    const req2 = deferred<IssueRecord>();
    invokeCommandMock
      .mockImplementationOnce(() => req1.promise)
      .mockImplementationOnce(() => req2.promise);

    const p1a = fetchIssueByIdCached({ projectId: 1, issueId: 10 });
    const p1b = fetchIssueByIdCached({ projectId: 1, issueId: 10 });
    const p2 = fetchIssueByIdCached({ projectId: 2, issueId: 10 });

    expect(invokeCommandMock).toHaveBeenCalledTimes(2);

    const r1 = makeIssue({ projectId: 1, id: 10, title: "p1" });
    const r2 = makeIssue({ projectId: 2, id: 10, title: "p2" });
    req1.resolve(r1);
    req2.resolve(r2);

    await expect(Promise.all([p1a, p1b, p2])).resolves.toEqual([r1, r1, r2]);
  });

  it("does not cache rejections and clears version tracking on failure", async () => {
    invokeCommandMock
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(makeIssue({ id: 5, projectId: 1, title: "ok" }));

    await expect(
      fetchIssueByIdCached({ projectId: 1, issueId: 5 }),
    ).rejects.toThrow("boom");
    expect(getIssueQueryVersionEntryCountForTest()).toBe(0);

    await expect(
      fetchIssueByIdCached({ projectId: 1, issueId: 5 }),
    ).resolves.toMatchObject({ title: "ok" });
    expect(invokeCommandMock).toHaveBeenCalledTimes(2);
  });

  it("invalidates by project prefix without touching sibling projects or stale writeback", async () => {
    const staleP1 = deferred<IssueRecord>();
    const freshP1 = deferred<IssueRecord>();
    invokeCommandMock
      .mockImplementationOnce(() => staleP1.promise)
      .mockResolvedValueOnce(makeIssue({ projectId: 10, id: 1, title: "p10" }))
      .mockResolvedValueOnce(makeIssue({ projectId: 2, id: 1, title: "p2" }))
      .mockImplementationOnce(() => freshP1.promise);

    const stalePromise = fetchIssueByIdCached({ projectId: 1, issueId: 1 });
    await fetchIssueByIdCached({ projectId: 10, issueId: 1 });
    await fetchIssueByIdCached({ projectId: 2, issueId: 1 });

    invalidateIssueQueryCacheForProject(1);

    // Project 10 and 2 remain cached despite prefix similarity (1 vs 10).
    await fetchIssueByIdCached({ projectId: 10, issueId: 1 });
    await fetchIssueByIdCached({ projectId: 2, issueId: 1 });
    expect(invokeCommandMock).toHaveBeenCalledTimes(3);

    const freshPromise = fetchIssueByIdCached({ projectId: 1, issueId: 1 });
    expect(invokeCommandMock).toHaveBeenCalledTimes(4);

    staleP1.resolve(makeIssue({ projectId: 1, id: 1, title: "stale" }));
    freshP1.resolve(makeIssue({ projectId: 1, id: 1, title: "fresh" }));
    await stalePromise;
    await freshPromise;

    await expect(
      fetchIssueByIdCached({ projectId: 1, issueId: 1 }),
    ).resolves.toMatchObject({ title: "fresh" });
    expect(invokeCommandMock).toHaveBeenCalledTimes(4);
  });

  it("invalidates a single entry without evicting sibling issues or allowing stale failure cleanup", async () => {
    const stale = deferred<IssueRecord>();
    const fresh = deferred<IssueRecord>();
    invokeCommandMock
      .mockImplementationOnce(() => stale.promise)
      .mockResolvedValueOnce(makeIssue({ projectId: 1, id: 2, title: "two" }))
      .mockImplementationOnce(() => fresh.promise);

    const stalePromise = fetchIssueByIdCached({ projectId: 1, issueId: 1 });
    await fetchIssueByIdCached({ projectId: 1, issueId: 2 });

    invalidateIssueQueryCacheEntry({ projectId: 1, issueId: 1 });

    await fetchIssueByIdCached({ projectId: 1, issueId: 2 });
    expect(invokeCommandMock).toHaveBeenCalledTimes(2);

    const freshPromise = fetchIssueByIdCached({ projectId: 1, issueId: 1 });
    expect(invokeCommandMock).toHaveBeenCalledTimes(3);

    stale.reject(new Error("stale failed"));
    await expect(stalePromise).rejects.toThrow("stale failed");

    // In-flight deduplication for the fresh request must still be intact.
    const dedupPromise = fetchIssueByIdCached({ projectId: 1, issueId: 1 });
    expect(invokeCommandMock).toHaveBeenCalledTimes(3);

    fresh.resolve(makeIssue({ projectId: 1, id: 1, title: "fresh" }));
    await expect(Promise.all([freshPromise, dedupPromise])).resolves.toEqual([
      expect.objectContaining({ title: "fresh" }),
      expect.objectContaining({ title: "fresh" }),
    ]);

    await expect(
      fetchIssueByIdCached({ projectId: 1, issueId: 1 }),
    ).resolves.toMatchObject({ title: "fresh" });
    expect(invokeCommandMock).toHaveBeenCalledTimes(3);
  });

  it("evicts least-recently-used entries over capacity and bounds version map on failures", async () => {
    invokeCommandMock.mockImplementation(
      async (
        _cmd: string,
        args: { input: { projectId: number; issueId: number } },
      ) =>
        makeIssue({
          projectId: args.input.projectId,
          id: args.input.issueId,
          title: `Issue ${args.input.issueId}`,
        }),
    );

    for (let id = 1; id <= MAX_ISSUE_QUERY_CACHE_ENTRIES; id += 1) {
      await fetchIssueByIdCached({ projectId: 1, issueId: id });
    }
    // Touch entry 1 so entry 2 becomes the oldest.
    await fetchIssueByIdCached({ projectId: 1, issueId: 1 });
    expect(invokeCommandMock).toHaveBeenCalledTimes(
      MAX_ISSUE_QUERY_CACHE_ENTRIES,
    );

    await fetchIssueByIdCached({
      projectId: 1,
      issueId: MAX_ISSUE_QUERY_CACHE_ENTRIES + 1,
    });
    expect(getIssueQueryVersionEntryCountForTest()).toBe(
      MAX_ISSUE_QUERY_CACHE_ENTRIES,
    );

    // Entry 1 should still hit cache; entry 2 should refetch.
    const callsBefore = invokeCommandMock.mock.calls.length;
    await fetchIssueByIdCached({ projectId: 1, issueId: 1 });
    expect(invokeCommandMock).toHaveBeenCalledTimes(callsBefore);
    await fetchIssueByIdCached({ projectId: 1, issueId: 2 });
    expect(invokeCommandMock).toHaveBeenCalledTimes(callsBefore + 1);

    // Failing requests must not leak entries into latestVersionByKey.
    clearIssueQueryCacheForTest();
    invokeCommandMock.mockRejectedValue(new Error("fail"));
    for (let id = 1; id <= MAX_ISSUE_QUERY_CACHE_ENTRIES + 25; id += 1) {
      await expect(
        fetchIssueByIdCached({ projectId: 1, issueId: id }),
      ).rejects.toThrow("fail");
    }
    expect(getIssueQueryVersionEntryCountForTest()).toBe(0);
  });
});
