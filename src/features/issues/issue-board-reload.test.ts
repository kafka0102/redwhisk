import type { Dispatch, SetStateAction } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { EMPTY_FORM } from "./issue-activity-types";
import { reloadIssueBoard } from "./issue-board-reload";
import { listIssues, type IssueRecord } from "./issue-commands";
import type { LaneTotalsMap } from "./issue-lane-helpers";
import type { IssueBoardRecord } from "./issue-mirror-commands";
import { toBoardRecord } from "./issue-mirror-fields";
import {
  issuePageStateCache,
  resetIssuePageStateCacheForTests,
} from "./issues-activity-cache";

vi.mock("./issue-commands", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./issue-commands")>();
  return {
    ...actual,
    listIssues: vi.fn(),
  };
});

function makeBoardIssue(
  id: number,
  overrides: Partial<IssueBoardRecord> = {},
): IssueBoardRecord {
  const base: IssueRecord & Partial<IssueBoardRecord> = {
    id,
    number: id,
    projectId: 1,
    title: `任务 ${id}`,
    description: "",
    attachments: [],
    labels: [],
    status: "backlog",
    linkedSessionId: null,
    linkedSessionStatus: null,
    linkedSessionAttention: null,
    linkedSessionLogPath: null,
    linkedSessionLatestOutput: null,
    linkedSessionAgentProfileId: null,
    linkedSessionDisplayMode: null,
    linkedSessionProviderSessionId: null,
    linkedSessionAgentType: null,
    createdAt: 1_700_000_000_000 + id,
    updatedAt: 1_700_000_000_000 + id,
    statusChangedAt: 1_700_000_000_000 + id,
    parentIssueId: null,
    stage: 0,
    source: "local",
    ...overrides,
  };
  return toBoardRecord(base);
}

function createStateHarness(initialIssues: IssueBoardRecord[] = []) {
  let issues = initialIssues;
  let laneTotals: LaneTotalsMap = {
    planning: 0,
    backlog: 0,
    running: 0,
    review: 0,
    blocked: 0,
    completed: 0,
    cancelled: 0,
  };
  const setIssues = vi.fn<Dispatch<SetStateAction<IssueBoardRecord[]>>>(
    (updater) => {
      issues = typeof updater === "function" ? updater(issues) : updater;
    },
  );
  const setLaneTotals = vi.fn<Dispatch<SetStateAction<LaneTotalsMap>>>(
    (updater) => {
      laneTotals =
        typeof updater === "function" ? updater(laneTotals) : updater;
    },
  );
  return {
    getIssues: () => issues,
    getLaneTotals: () => laneTotals,
    setIssues,
    setLaneTotals,
  };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("reloadIssueBoard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetIssuePageStateCacheForTests();
  });

  it("省略 activeProjectIdRef 时正常更新 issues 与 laneTotals", async () => {
    const serverIssue = makeBoardIssue(1, { title: "首屏任务" });
    vi.mocked(listIssues).mockResolvedValue({
      issues: [serverIssue],
      statusTotals: {
        planning: 0,
        backlog: 1,
        running: 2,
        review: 0,
        blocked: 0,
        completed: 3,
        cancelled: 0,
      },
    });
    const harness = createStateHarness([]);

    reloadIssueBoard(1, "all", harness.setIssues, harness.setLaneTotals);
    await flushMicrotasks();

    expect(harness.setIssues).toHaveBeenCalledTimes(1);
    expect(harness.getIssues().map((item) => item.id)).toEqual([1]);
    expect(harness.getLaneTotals()).toEqual({
      planning: 0,
      backlog: 1,
      running: 2,
      review: 0,
      blocked: 0,
      completed: 3,
      cancelled: 0,
    });
  });

  it("传入匹配的 activeProjectIdRef 时正常更新", async () => {
    const serverIssue = makeBoardIssue(2, { title: "匹配项目任务" });
    vi.mocked(listIssues).mockResolvedValue({
      issues: [serverIssue],
      statusTotals: {
        planning: 0,
        backlog: 1,
        running: 0,
        review: 0,
        blocked: 0,
        completed: 0,
        cancelled: 0,
      },
    });
    const harness = createStateHarness([]);
    const activeProjectIdRef = { current: 1 };

    reloadIssueBoard(
      1,
      "all",
      harness.setIssues,
      harness.setLaneTotals,
      activeProjectIdRef,
    );
    await flushMicrotasks();

    expect(harness.setIssues).toHaveBeenCalledTimes(1);
    expect(harness.getIssues().map((item) => item.id)).toEqual([2]);
  });

  it("传入不匹配的 activeProjectIdRef 时跳过更新（防项目切换竞态）", async () => {
    vi.mocked(listIssues).mockResolvedValue({
      issues: [makeBoardIssue(3)],
      statusTotals: {
        planning: 0,
        backlog: 1,
        running: 0,
        review: 0,
        blocked: 0,
        completed: 0,
        cancelled: 0,
      },
    });
    const initialIssue = makeBoardIssue(99);
    const harness = createStateHarness([initialIssue]);
    const activeProjectIdRef = { current: 2 };

    reloadIssueBoard(
      1,
      "all",
      harness.setIssues,
      harness.setLaneTotals,
      activeProjectIdRef,
    );
    await flushMicrotasks();

    expect(harness.setIssues).not.toHaveBeenCalled();
    expect(harness.setLaneTotals).not.toHaveBeenCalled();
    expect(harness.getIssues()).toEqual([initialIssue]);
  });

  it("无缓存时直接使用服务端 nextIssues，不保留已移除的旧列表项", async () => {
    const oldOnly = makeBoardIssue(55);
    const serverIssue = makeBoardIssue(1);
    vi.mocked(listIssues).mockResolvedValue({
      issues: [serverIssue],
      statusTotals: {
        planning: 0,
        backlog: 1,
        running: 0,
        review: 0,
        blocked: 0,
        completed: 0,
        cancelled: 0,
      },
    });
    const harness = createStateHarness([oldOnly]);

    reloadIssueBoard(1, "all", harness.setIssues, harness.setLaneTotals);
    await flushMicrotasks();

    expect(harness.getIssues().map((item) => item.id)).toEqual([1]);
  });

  it("缓存处于 dialogMode === create 时直接使用 nextIssues", async () => {
    const staleInList = makeBoardIssue(55);
    const serverIssue = makeBoardIssue(1);
    issuePageStateCache.set(1, {
      dialogMode: "create",
      form: EMPTY_FORM,
      previousSelectedIssueId: 55,
      selectedIssueId: 55,
      isReadOnlyEditRequested: false,
      issueSnapshot: staleInList,
    });
    vi.mocked(listIssues).mockResolvedValue({
      issues: [serverIssue],
      statusTotals: {
        planning: 0,
        backlog: 1,
        running: 0,
        review: 0,
        blocked: 0,
        completed: 0,
        cancelled: 0,
      },
    });
    const harness = createStateHarness([staleInList]);

    reloadIssueBoard(1, "all", harness.setIssues, harness.setLaneTotals);
    await flushMicrotasks();

    expect(harness.getIssues().map((item) => item.id)).toEqual([1]);
  });

  it("缓存为 dialogMode === edit 但 selectedIssueId 为 null 时直接使用 nextIssues", async () => {
    const snapshot = makeBoardIssue(55);
    const serverIssue = makeBoardIssue(1);
    issuePageStateCache.set(1, {
      dialogMode: "edit",
      form: EMPTY_FORM,
      previousSelectedIssueId: null,
      selectedIssueId: null,
      isReadOnlyEditRequested: false,
      issueSnapshot: snapshot,
    });
    vi.mocked(listIssues).mockResolvedValue({
      issues: [serverIssue],
      statusTotals: {
        planning: 0,
        backlog: 1,
        running: 0,
        review: 0,
        blocked: 0,
        completed: 0,
        cancelled: 0,
      },
    });
    const harness = createStateHarness([snapshot]);

    reloadIssueBoard(1, "all", harness.setIssues, harness.setLaneTotals);
    await flushMicrotasks();

    expect(harness.getIssues().map((item) => item.id)).toEqual([1]);
  });

  it("nextIssues 已包含 selectedId 时采用服务端最新版本而非旧内存快照", async () => {
    const oldCurrent = makeBoardIssue(55, { title: "旧列表版本" });
    const oldSnapshot = makeBoardIssue(55, { title: "旧缓存快照" });
    const serverLatest = makeBoardIssue(55, { title: "服务端最新版本" });
    issuePageStateCache.set(1, {
      dialogMode: "edit",
      form: EMPTY_FORM,
      previousSelectedIssueId: null,
      selectedIssueId: 55,
      isReadOnlyEditRequested: false,
      issueSnapshot: oldSnapshot,
    });
    vi.mocked(listIssues).mockResolvedValue({
      issues: [serverLatest],
      statusTotals: {
        planning: 0,
        backlog: 1,
        running: 0,
        review: 0,
        blocked: 0,
        completed: 0,
        cancelled: 0,
      },
    });
    const harness = createStateHarness([oldCurrent]);

    reloadIssueBoard(1, "all", harness.setIssues, harness.setLaneTotals);
    await flushMicrotasks();

    expect(harness.getIssues()).toHaveLength(1);
    expect(harness.getIssues()[0]?.title).toBe("服务端最新版本");
  });

  it("nextIssues 不含 selectedId 时优先保留 currentIssues 中的对应 Issue", async () => {
    const currentVersion = makeBoardIssue(55, { title: "当前列表版本" });
    const snapshotVersion = makeBoardIssue(55, { title: "缓存快照版本" });
    const serverFirstPage = makeBoardIssue(1, { title: "首屏任务" });
    issuePageStateCache.set(1, {
      dialogMode: "edit",
      form: EMPTY_FORM,
      previousSelectedIssueId: null,
      selectedIssueId: 55,
      isReadOnlyEditRequested: false,
      issueSnapshot: snapshotVersion,
    });
    vi.mocked(listIssues).mockResolvedValue({
      issues: [serverFirstPage],
      statusTotals: {
        planning: 0,
        backlog: 2,
        running: 0,
        review: 0,
        blocked: 0,
        completed: 0,
        cancelled: 0,
      },
    });
    const harness = createStateHarness([currentVersion]);

    reloadIssueBoard(1, "all", harness.setIssues, harness.setLaneTotals);
    await flushMicrotasks();

    const retained = harness.getIssues().find((item) => item.id === 55);
    expect(retained?.title).toBe("当前列表版本");
    expect(harness.getIssues().map((item) => item.id)).toEqual([55, 1]);
  });

  it("nextIssues 与 currentIssues 均不含 selectedId 时回落到匹配的 issueSnapshot", async () => {
    const snapshotVersion = makeBoardIssue(55, { title: "缓存快照版本" });
    const serverFirstPage = makeBoardIssue(1, { title: "首屏任务" });
    issuePageStateCache.set(1, {
      dialogMode: "edit",
      form: EMPTY_FORM,
      previousSelectedIssueId: null,
      selectedIssueId: 55,
      isReadOnlyEditRequested: false,
      issueSnapshot: snapshotVersion,
    });
    vi.mocked(listIssues).mockResolvedValue({
      issues: [serverFirstPage],
      statusTotals: {
        planning: 0,
        backlog: 2,
        running: 0,
        review: 0,
        blocked: 0,
        completed: 0,
        cancelled: 0,
      },
    });
    const harness = createStateHarness([]);

    reloadIssueBoard(1, "all", harness.setIssues, harness.setLaneTotals);
    await flushMicrotasks();

    const retained = harness.getIssues().find((item) => item.id === 55);
    expect(retained?.title).toBe("缓存快照版本");
    expect(harness.getIssues().map((item) => item.id)).toEqual([55, 1]);
  });

  it("issueSnapshot.id 与 selectedId 不一致时不误合并", async () => {
    const mismatchedSnapshot = makeBoardIssue(99, { title: "错配快照" });
    const serverFirstPage = makeBoardIssue(1, { title: "首屏任务" });
    issuePageStateCache.set(1, {
      dialogMode: "edit",
      form: EMPTY_FORM,
      previousSelectedIssueId: null,
      selectedIssueId: 55,
      isReadOnlyEditRequested: false,
      issueSnapshot: mismatchedSnapshot,
    });
    vi.mocked(listIssues).mockResolvedValue({
      issues: [serverFirstPage],
      statusTotals: {
        planning: 0,
        backlog: 1,
        running: 0,
        review: 0,
        blocked: 0,
        completed: 0,
        cancelled: 0,
      },
    });
    const harness = createStateHarness([]);

    reloadIssueBoard(1, "all", harness.setIssues, harness.setLaneTotals);
    await flushMicrotasks();

    expect(harness.getIssues().map((item) => item.id)).toEqual([1]);
  });

  it("currentIssues 与 issueSnapshot 均缺失时不报错并保持服务端列表", async () => {
    const serverFirstPage = makeBoardIssue(1, { title: "首屏任务" });
    issuePageStateCache.set(1, {
      dialogMode: "edit",
      form: EMPTY_FORM,
      previousSelectedIssueId: null,
      selectedIssueId: 55,
      isReadOnlyEditRequested: false,
      issueSnapshot: null,
    });
    vi.mocked(listIssues).mockResolvedValue({
      issues: [serverFirstPage],
      statusTotals: {
        planning: 0,
        backlog: 1,
        running: 0,
        review: 0,
        blocked: 0,
        completed: 0,
        cancelled: 0,
      },
    });
    const harness = createStateHarness([]);

    reloadIssueBoard(1, "all", harness.setIssues, harness.setLaneTotals);
    await flushMicrotasks();

    expect(harness.getIssues().map((item) => item.id)).toEqual([1]);
  });

  it("listIssues reject 时静默收口不抛出未捕获 rejection", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      vi.mocked(listIssues).mockRejectedValue(new Error("network failed"));
      const harness = createStateHarness([makeBoardIssue(1)]);

      reloadIssueBoard(1, "all", harness.setIssues, harness.setLaneTotals);
      await flushMicrotasks();

      expect(unhandled).not.toHaveBeenCalled();
      expect(harness.setIssues).not.toHaveBeenCalled();
      expect(harness.setLaneTotals).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });
});
