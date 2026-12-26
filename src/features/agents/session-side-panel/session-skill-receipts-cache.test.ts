import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const listSessionSkillReceiptsMock = vi.fn();

vi.mock("../../../shared/agent-skills/managed-skill-commands", () => ({
  listSessionSkillReceipts: (...args: unknown[]) =>
    listSessionSkillReceiptsMock(...args),
}));

import type {
  SessionSkillReceiptsResponse,
  SkillDeliveryReceiptRecord,
} from "../../../shared/agent-skills/managed-skill-commands";
import {
  MAX_SESSION_SKILL_RECEIPTS_CACHE_ENTRIES,
  SESSION_SKILL_RECEIPTS_CACHE_TTL_MS,
  clearSessionSkillReceiptsCacheForProject,
  clearSessionSkillReceiptsCacheForSession,
  clearSessionSkillReceiptsCacheForTest,
  fetchSessionSkillReceiptsCached,
  getSessionSkillReceiptsVersionEntryCountForTest,
} from "./session-skill-receipts-cache";

function makeResponse(
  sessionId: number,
  skillName = "tdd",
): SessionSkillReceiptsResponse {
  const receipt: SkillDeliveryReceiptRecord = {
    id: sessionId,
    sessionId,
    skillId: 1,
    sourceKind: "managed",
    skillName,
    deliveryMode: "pointer_cli",
    materializedPath: `.codex/skills/${skillName}`,
    byteSize: 128,
    contentSha256: "abc",
    verified: true,
    createdAt: 1_700_000_000,
  };
  return { receipts: [receipt] };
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

describe("session-skill-receipts-cache", () => {
  beforeEach(() => {
    listSessionSkillReceiptsMock.mockReset();
    clearSessionSkillReceiptsCacheForTest();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("caches receipts until TTL expires and refetches at boundary", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-26T00:00:00.000Z"));

    const first = makeResponse(10, "first");
    const second = makeResponse(10, "second");
    listSessionSkillReceiptsMock
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second);

    await expect(fetchSessionSkillReceiptsCached(10)).resolves.toBe(first);
    expect(listSessionSkillReceiptsMock).toHaveBeenCalledWith({
      sessionId: 10,
    });

    vi.advanceTimersByTime(SESSION_SKILL_RECEIPTS_CACHE_TTL_MS - 1);
    await expect(fetchSessionSkillReceiptsCached(10)).resolves.toBe(first);
    expect(listSessionSkillReceiptsMock).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    await expect(fetchSessionSkillReceiptsCached(10)).resolves.toBe(second);
    expect(listSessionSkillReceiptsMock).toHaveBeenCalledTimes(2);
  });

  it("deduplicates concurrent in-flight requests per sessionId", async () => {
    const req10 = deferred<SessionSkillReceiptsResponse>();
    const req11 = deferred<SessionSkillReceiptsResponse>();
    listSessionSkillReceiptsMock
      .mockImplementationOnce(() => req10.promise)
      .mockImplementationOnce(() => req11.promise);

    const p10a = fetchSessionSkillReceiptsCached(10);
    const p10b = fetchSessionSkillReceiptsCached(10);
    const p11 = fetchSessionSkillReceiptsCached(11);
    expect(listSessionSkillReceiptsMock).toHaveBeenCalledTimes(2);

    const r10 = makeResponse(10, "s10");
    const r11 = makeResponse(11, "s11");
    req10.resolve(r10);
    req11.resolve(r11);

    await expect(Promise.all([p10a, p10b, p11])).resolves.toEqual([
      r10,
      r10,
      r11,
    ]);
  });

  it("does not cache rejections and removes version tracking on failure", async () => {
    listSessionSkillReceiptsMock
      .mockRejectedValueOnce(new Error("db locked"))
      .mockResolvedValueOnce(makeResponse(7, "recovered"));

    await expect(fetchSessionSkillReceiptsCached(7)).rejects.toThrow(
      "db locked",
    );
    expect(getSessionSkillReceiptsVersionEntryCountForTest()).toBe(0);

    await expect(fetchSessionSkillReceiptsCached(7)).resolves.toMatchObject({
      receipts: [expect.objectContaining({ skillName: "recovered" })],
    });
    expect(listSessionSkillReceiptsMock).toHaveBeenCalledTimes(2);
  });

  it("clears a single session without affecting siblings or letting stale requests write back or delete fresh entries", async () => {
    const stale = deferred<SessionSkillReceiptsResponse>();
    const fresh = deferred<SessionSkillReceiptsResponse>();
    listSessionSkillReceiptsMock
      .mockImplementationOnce(() => stale.promise)
      .mockResolvedValueOnce(makeResponse(100, "s100"))
      .mockImplementationOnce(() => fresh.promise);

    const stalePromise = fetchSessionSkillReceiptsCached(10);
    await fetchSessionSkillReceiptsCached(100);

    clearSessionSkillReceiptsCacheForSession(10);
    await fetchSessionSkillReceiptsCached(100);
    expect(listSessionSkillReceiptsMock).toHaveBeenCalledTimes(2);

    const freshPromise = fetchSessionSkillReceiptsCached(10);
    expect(listSessionSkillReceiptsMock).toHaveBeenCalledTimes(3);

    stale.reject(new Error("stale fail"));
    await expect(stalePromise).rejects.toThrow("stale fail");

    const dedupPromise = fetchSessionSkillReceiptsCached(10);
    expect(listSessionSkillReceiptsMock).toHaveBeenCalledTimes(3);

    fresh.resolve(makeResponse(10, "fresh"));
    await expect(Promise.all([freshPromise, dedupPromise])).resolves.toEqual([
      expect.objectContaining({
        receipts: [expect.objectContaining({ skillName: "fresh" })],
      }),
      expect.objectContaining({
        receipts: [expect.objectContaining({ skillName: "fresh" })],
      }),
    ]);

    await fetchSessionSkillReceiptsCached(10);
    expect(listSessionSkillReceiptsMock).toHaveBeenCalledTimes(3);
  });

  it("clears entries associated with a projectId including projectId attached mid-flight or retained across reads", async () => {
    const inFlight = deferred<SessionSkillReceiptsResponse>();
    listSessionSkillReceiptsMock
      .mockResolvedValueOnce(makeResponse(1, "p1-cached"))
      .mockResolvedValueOnce(makeResponse(2, "p2-cached"))
      .mockResolvedValueOnce(makeResponse(3, "unscoped"))
      .mockImplementationOnce(() => inFlight.promise)
      .mockResolvedValueOnce(makeResponse(1, "p1-refetched"))
      .mockResolvedValueOnce(makeResponse(4, "p1-inflight-refetched"));

    await fetchSessionSkillReceiptsCached(1, { projectId: 1 });
    // Reading again without projectId or with a different projectId must retain projectId=1 association.
    await fetchSessionSkillReceiptsCached(1);
    await fetchSessionSkillReceiptsCached(1, { projectId: 2 });
    await fetchSessionSkillReceiptsCached(2, { projectId: 2 });
    await fetchSessionSkillReceiptsCached(3);

    // Start in-flight without projectId, attach projectId=1, and verify projectId=2 does not overwrite it.
    const inFlightA = fetchSessionSkillReceiptsCached(4);
    const inFlightB = fetchSessionSkillReceiptsCached(4, { projectId: 1 });
    const inFlightC = fetchSessionSkillReceiptsCached(4, { projectId: 2 });

    // Clearing project 9 must not touch any entry; clearing project 2 must not clear session 1 or in-flight session 4.
    clearSessionSkillReceiptsCacheForProject(9);
    await fetchSessionSkillReceiptsCached(1);
    await fetchSessionSkillReceiptsCached(2);
    expect(listSessionSkillReceiptsMock).toHaveBeenCalledTimes(4);

    clearSessionSkillReceiptsCacheForProject(1);

    // Project 2 and unscoped stay cached; project 1 cached and in-flight entries clear.
    await fetchSessionSkillReceiptsCached(2);
    await fetchSessionSkillReceiptsCached(3);
    expect(listSessionSkillReceiptsMock).toHaveBeenCalledTimes(4);

    await expect(fetchSessionSkillReceiptsCached(1)).resolves.toMatchObject({
      receipts: [expect.objectContaining({ skillName: "p1-refetched" })],
    });
    inFlight.resolve(makeResponse(4, "stale-inflight"));
    await Promise.all([inFlightA, inFlightB, inFlightC]);

    await expect(fetchSessionSkillReceiptsCached(4)).resolves.toMatchObject({
      receipts: [
        expect.objectContaining({ skillName: "p1-inflight-refetched" }),
      ],
    });
    expect(listSessionSkillReceiptsMock).toHaveBeenCalledTimes(6);

    // Confirm projectId=1 was not overwritten by projectId=2: clearing project 2 leaves session 1 intact.
    await fetchSessionSkillReceiptsCached(1, { projectId: 1 });
    await fetchSessionSkillReceiptsCached(1, { projectId: 2 });
    clearSessionSkillReceiptsCacheForProject(2);
    await fetchSessionSkillReceiptsCached(1);
    expect(listSessionSkillReceiptsMock).toHaveBeenCalledTimes(6);

    // Same overwrite guard for in-flight entries: projectId=2 must not displace projectId=1.
    const guarded = deferred<SessionSkillReceiptsResponse>();
    listSessionSkillReceiptsMock
      .mockImplementationOnce(() => guarded.promise)
      .mockResolvedValueOnce(makeResponse(5, "p5-refetched"));
    const guardedA = fetchSessionSkillReceiptsCached(5, { projectId: 1 });
    const guardedB = fetchSessionSkillReceiptsCached(5, { projectId: 2 });
    clearSessionSkillReceiptsCacheForProject(2);
    guarded.resolve(makeResponse(5, "p5-initial"));
    await Promise.all([guardedA, guardedB]);
    clearSessionSkillReceiptsCacheForProject(1);
    await expect(fetchSessionSkillReceiptsCached(5)).resolves.toMatchObject({
      receipts: [expect.objectContaining({ skillName: "p5-refetched" })],
    });
    expect(listSessionSkillReceiptsMock).toHaveBeenCalledTimes(8);
  });

  it("evicts least-recently-used entries over capacity and bounds version map on failures", async () => {
    listSessionSkillReceiptsMock.mockImplementation(
      async ({ sessionId }: { sessionId: number }) =>
        makeResponse(sessionId, `s-${sessionId}`),
    );

    for (let id = 1; id <= MAX_SESSION_SKILL_RECEIPTS_CACHE_ENTRIES; id += 1) {
      await fetchSessionSkillReceiptsCached(id, { projectId: 1 });
    }
    await fetchSessionSkillReceiptsCached(1);
    await fetchSessionSkillReceiptsCached(
      MAX_SESSION_SKILL_RECEIPTS_CACHE_ENTRIES + 1,
      { projectId: 1 },
    );
    expect(getSessionSkillReceiptsVersionEntryCountForTest()).toBe(
      MAX_SESSION_SKILL_RECEIPTS_CACHE_ENTRIES,
    );

    const callsBefore = listSessionSkillReceiptsMock.mock.calls.length;
    await fetchSessionSkillReceiptsCached(1);
    expect(listSessionSkillReceiptsMock).toHaveBeenCalledTimes(callsBefore);
    await fetchSessionSkillReceiptsCached(2);
    expect(listSessionSkillReceiptsMock).toHaveBeenCalledTimes(callsBefore + 1);

    clearSessionSkillReceiptsCacheForTest();
    listSessionSkillReceiptsMock.mockRejectedValue(new Error("fail"));
    for (
      let id = 1;
      id <= MAX_SESSION_SKILL_RECEIPTS_CACHE_ENTRIES + 25;
      id += 1
    ) {
      await expect(fetchSessionSkillReceiptsCached(id)).rejects.toThrow("fail");
    }
    expect(getSessionSkillReceiptsVersionEntryCountForTest()).toBe(0);
  });
});
