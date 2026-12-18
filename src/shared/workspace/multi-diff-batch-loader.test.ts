import { afterEach, describe, expect, it, vi } from "vitest";

import {
  applyMultiDiffBatch,
  createInitialMultiDiffFiles,
  loadMultiDiffPatch,
  runBatchedMultiDiffLoad,
} from "./multi-diff-batch-loader";
import type { MultiDiffFileState } from "./multi-diff-types";
import type {
  WorkspaceCommitChangedFile,
  WorkspaceDiffContent,
} from "./workspace-commands";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("runBatchedMultiDiffLoad", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("batches completed items using the default 50ms window and flushes the trailing batch immediately on completion", async () => {
    vi.useFakeTimers();
    const d1 = createDeferred<string>();
    const d2 = createDeferred<string>();
    const d3 = createDeferred<string>();
    const deferreds = new Map([
      ["a", d1],
      ["b", d2],
      ["c", d3],
    ]);
    const flushes: string[][] = [];

    const runPromise = runBatchedMultiDiffLoad({
      items: ["a", "b", "c"],
      concurrency: 3,
      isCancelled: () => false,
      loadItem: (item) => deferreds.get(item)!.promise,
      onFlush: (batch) => {
        flushes.push([...batch]);
      },
    });

    d1.resolve("patch-a");
    d2.resolve("patch-b");
    await Promise.resolve();
    await Promise.resolve();

    // 49ms 时尚未到达默认 50ms 窗口，不提前 flush
    await vi.advanceTimersByTimeAsync(49);
    expect(flushes).toEqual([]);

    // 到达 50ms 窗口，前两项合为一次 flush
    await vi.advanceTimersByTimeAsync(1);
    expect(flushes).toEqual([["patch-a", "patch-b"]]);

    // 第三项完成，pool 结束应立即同步 flush 尾批而无需再等 50ms
    d3.resolve("patch-c");
    await runPromise;

    expect(flushes).toEqual([["patch-a", "patch-b"], ["patch-c"]]);
  });

  it("respects a custom batchWindowMs override", async () => {
    vi.useFakeTimers();
    const d1 = createDeferred<string>();
    const d2 = createDeferred<string>();
    const flushes: string[][] = [];

    const runPromise = runBatchedMultiDiffLoad({
      items: ["a", "b"],
      concurrency: 2,
      batchWindowMs: 120,
      isCancelled: () => false,
      loadItem: (item) => (item === "a" ? d1.promise : d2.promise),
      onFlush: (batch) => {
        flushes.push([...batch]);
      },
    });

    d1.resolve("patch-a");
    await Promise.resolve();
    await Promise.resolve();

    await vi.advanceTimersByTimeAsync(60);
    expect(flushes).toEqual([]);

    await vi.advanceTimersByTimeAsync(60);
    expect(flushes).toEqual([["patch-a"]]);

    d2.resolve("patch-b");
    await runPromise;
    expect(flushes).toEqual([["patch-a"], ["patch-b"]]);
  });

  it("stops starting queued workers and skips flushing when cancelled", async () => {
    vi.useFakeTimers();
    let cancelled = false;
    const d1 = createDeferred<string>();
    const loadItem = vi.fn((item: string) => {
      if (item === "a") {
        return d1.promise;
      }
      return Promise.resolve(`patch-${item}`);
    });
    const onFlush = vi.fn();

    const runPromise = runBatchedMultiDiffLoad({
      items: ["a", "b", "c"],
      concurrency: 1,
      isCancelled: () => cancelled,
      loadItem,
      onFlush,
    });

    expect(loadItem).toHaveBeenCalledTimes(1);
    expect(loadItem).toHaveBeenCalledWith("a");

    // a 完成前先缓冲但不立即 flush；随后在 timer/后续 worker 前取消
    d1.resolve("patch-a");
    cancelled = true;
    await runPromise;
    await vi.advanceTimersByTimeAsync(100);

    expect(loadItem).toHaveBeenCalledTimes(1);
    expect(onFlush).not.toHaveBeenCalled();
  });

  it("drops a pending timer batch if cancelled before the window fires", async () => {
    vi.useFakeTimers();
    let cancelled = false;
    const d1 = createDeferred<string>();
    const d2 = createDeferred<string>();
    const onFlush = vi.fn();

    const runPromise = runBatchedMultiDiffLoad({
      items: ["a", "b"],
      concurrency: 2,
      isCancelled: () => cancelled,
      loadItem: (item) => (item === "a" ? d1.promise : d2.promise),
      onFlush,
    });

    d1.resolve("patch-a");
    await Promise.resolve();
    await Promise.resolve();

    cancelled = true;
    await vi.advanceTimersByTimeAsync(60);
    d2.resolve("patch-b");
    await runPromise;

    expect(onFlush).not.toHaveBeenCalled();
  });

  it("handles empty items without calling loadItem or onFlush", async () => {
    const loadItem = vi.fn();
    const onFlush = vi.fn();

    await runBatchedMultiDiffLoad({
      items: [],
      concurrency: 5,
      isCancelled: () => false,
      loadItem,
      onFlush,
    });

    expect(loadItem).not.toHaveBeenCalled();
    expect(onFlush).not.toHaveBeenCalled();
  });

  it("createInitialMultiDiffFiles initializes loading states from commit files", () => {
    const commitFiles: WorkspaceCommitChangedFile[] = [
      {
        filePath: "src/a.ts",
        oldPath: null,
        fileName: "a.ts",
        kind: "modified",
        status: "M",
      },
    ];
    expect(createInitialMultiDiffFiles(commitFiles)).toEqual([
      {
        fileName: "a.ts",
        filePath: "src/a.ts",
        status: "M",
        kind: "modified",
        diff: null,
        isLoading: true,
        errorMessage: null,
      },
    ]);
  });

  it("loadMultiDiffPatch normalizes both fulfilled diffs and rejected errors", async () => {
    const diff: WorkspaceDiffContent = {
      filePath: "src/a.ts",
      oldPath: null,
      kind: "modified",
      language: "typescript",
      originalContent: "a",
      modifiedContent: "b",
      isBinary: false,
      isTooLarge: false,
      previewKind: null,
      originalPreviewBytesBase64: "",
      modifiedPreviewBytesBase64: "",
    };

    await expect(
      loadMultiDiffPatch(
        "src/a.ts",
        async () => diff,
        (error) => String(error),
      ),
    ).resolves.toEqual({
      filePath: "src/a.ts",
      patch: { diff, errorMessage: null, isLoading: false },
    });

    await expect(
      loadMultiDiffPatch(
        "src/b.ts",
        async () => {
          throw new Error("boom");
        },
        (error) => (error instanceof Error ? error.message : "err"),
      ),
    ).resolves.toEqual({
      filePath: "src/b.ts",
      patch: { errorMessage: "boom", isLoading: false },
    });
  });

  it("applyMultiDiffBatch updates matching entries while keeping untouched entry references", () => {
    const fileA: MultiDiffFileState = {
      fileName: "a.ts",
      filePath: "src/a.ts",
      status: "M",
      kind: "modified",
      diff: null,
      isLoading: true,
      errorMessage: null,
    };
    const fileB: MultiDiffFileState = {
      fileName: "b.ts",
      filePath: "src/b.ts",
      status: "A",
      kind: "added",
      diff: null,
      isLoading: true,
      errorMessage: null,
    };

    const next = applyMultiDiffBatch(
      [fileA, fileB],
      [
        {
          filePath: "src/b.ts",
          patch: { isLoading: false, errorMessage: "e" },
        },
      ],
    );

    expect(next[0]).toBe(fileA);
    expect(next[1]).toEqual({
      ...fileB,
      isLoading: false,
      errorMessage: "e",
    });
  });
});
