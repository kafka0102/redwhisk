import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import {
  type WorkspaceChangedFile,
  type WorkspaceCommitChangedFile,
  type WorkspaceCommitRecord,
  type WorkspaceDiffContent,
  readProjectWorktreeDiff,
} from "../../shared/workspace/workspace-commands";
import { resetChangesWorkspaceCacheForTests } from "./changes-workspace-cache";
import { useCodeWorkspaceDiff } from "./use-code-workspace-diff";

vi.mock("../../shared/workspace/workspace-commands", () => ({
  readProjectWorktreeDiff: vi.fn(),
}));

const readDiffMock = vi.mocked(readProjectWorktreeDiff);

const changedFile: WorkspaceChangedFile = {
  filePath: "src/a.ts",
  oldPath: null,
  fileName: "a.ts",
  kind: "modified",
  status: "M",
  additions: 1,
  deletions: 1,
  isBinary: false,
  contentHash: "hash",
  metadataSignature: "sig",
};

const committedFile: WorkspaceCommitChangedFile = {
  filePath: "src/a.ts",
  oldPath: null,
  fileName: "a.ts",
  kind: "modified",
  status: "M",
};

const diffContent: WorkspaceDiffContent = {
  filePath: "src/a.ts",
  oldPath: null,
  kind: "modified",
  language: "typescript",
  originalContent: "old",
  modifiedContent: "new",
  isBinary: false,
  isTooLarge: false,
  previewKind: null,
  originalPreviewBytesBase64: "",
  modifiedPreviewBytesBase64: "",
};

function renderDiffHook(
  workspacePath: string | null = "/tmp/repo",
  projectId = 1,
) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <I18nProvider initialLocale="en">{children}</I18nProvider>
  );
  return renderHook(
    ({ path, pid }: { path: string | null; pid: number }) =>
      useCodeWorkspaceDiff(pid, path),
    {
      initialProps: { path: workspacePath, pid: projectId },
      wrapper,
    },
  );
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

describe("useCodeWorkspaceDiff", () => {
  beforeEach(() => {
    resetChangesWorkspaceCacheForTests();
    readDiffMock.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("fetches an uncommitted diff without commitHash and loads the diff", async () => {
    readDiffMock.mockResolvedValue(diffContent);
    const { result } = renderDiffHook();

    expect(result.current.diffTab).toBeNull();

    await act(async () => {
      result.current.openChange(changedFile);
    });

    expect(readDiffMock).toHaveBeenCalledWith({
      projectId: 1,
      workspacePath: "/tmp/repo",
      filePath: "src/a.ts",
    });
    expect(result.current.diffTab).not.toBeNull();
    expect(result.current.diffTab?.isLoading).toBe(false);
    expect(result.current.diffTab?.errorMessage).toBeNull();
    expect(result.current.diffTab?.diff).toEqual(diffContent);
  });

  it("fetches a committed diff with commitHash", async () => {
    readDiffMock.mockResolvedValue(diffContent);
    const { result } = renderDiffHook();

    await act(async () => {
      result.current.openCommittedChange("abc123", committedFile);
    });

    expect(readDiffMock).toHaveBeenCalledWith({
      projectId: 1,
      workspacePath: "/tmp/repo",
      filePath: "src/a.ts",
      commitHash: "abc123",
    });
    expect(result.current.diffTab?.diff).toEqual(diffContent);
  });

  it("refetches when the same file is reopened", async () => {
    readDiffMock.mockResolvedValue(diffContent);
    const { result } = renderDiffHook();

    await act(async () => {
      result.current.openChange(changedFile);
    });
    await act(async () => {
      result.current.openChange(changedFile);
    });

    expect(readDiffMock).toHaveBeenCalledTimes(2);
  });

  it("surfaces an error message when the diff command rejects", async () => {
    readDiffMock.mockRejectedValue({
      code: "WORKSPACE_DIFF_FAILED",
      message: "boom",
    });
    const { result } = renderDiffHook();

    await act(async () => {
      result.current.openChange(changedFile);
    });

    await waitFor(() => expect(result.current.diffTab?.isLoading).toBe(false));
    expect(result.current.diffTab?.errorMessage).not.toBeNull();
    expect(result.current.diffTab?.diff).toBeNull();
  });

  it("does not fetch when workspacePath is null", () => {
    const { result } = renderDiffHook(null);

    act(() => {
      result.current.openChange(changedFile);
    });

    expect(readDiffMock).not.toHaveBeenCalled();
    expect(result.current.diffTab).toBeNull();
  });

  it("clears the diff tab", async () => {
    readDiffMock.mockResolvedValue(diffContent);
    const { result } = renderDiffHook();

    await act(async () => {
      result.current.openChange(changedFile);
    });
    expect(result.current.diffTab).not.toBeNull();

    act(() => {
      result.current.clear();
    });
    expect(result.current.diffTab).toBeNull();
  });

  it("openCommitChanges loads all files and clears single-file mode", async () => {
    const fileB: WorkspaceCommitChangedFile = {
      filePath: "src/b.ts",
      oldPath: null,
      fileName: "b.ts",
      kind: "added",
      status: "A",
    };
    const commit: WorkspaceCommitRecord = {
      hash: "fullhash123",
      shortHash: "fullhash",
      message: "feat: multi",
      authorName: "dev",
      committedAt: 1,
      files: [committedFile, fileB],
      isPushed: false,
      isCreatedInWorktree: false,
    };
    readDiffMock.mockImplementation(async ({ filePath }) => ({
      ...diffContent,
      filePath,
    }));
    const { result } = renderDiffHook();

    await act(async () => {
      result.current.openChange(changedFile);
    });
    expect(result.current.diffTab).not.toBeNull();

    await act(async () => {
      result.current.openCommitChanges(commit, "details");
    });

    expect(result.current.diffTab).toBeNull();
    expect(result.current.multiDiff?.commitHash).toBe("fullhash123");
    expect(result.current.multiDiff?.mode).toBe("details");
    expect(result.current.multiDiff?.files).toHaveLength(2);

    await waitFor(() =>
      expect(result.current.multiDiff?.files.every((f) => !f.isLoading)).toBe(
        true,
      ),
    );
    expect(readDiffMock).toHaveBeenCalledWith(
      expect.objectContaining({
        commitHash: "fullhash123",
        filePath: "src/a.ts",
      }),
    );
    expect(readDiffMock).toHaveBeenCalledWith(
      expect.objectContaining({
        commitHash: "fullhash123",
        filePath: "src/b.ts",
      }),
    );
    expect(result.current.multiDiff?.files[0].diff).not.toBeNull();
    expect(result.current.multiDiff?.files[1].diff).not.toBeNull();
  });

  it("openCommitChanges with zero files shows empty multiDiff without IPC", async () => {
    const commit: WorkspaceCommitRecord = {
      hash: "emptyhash",
      shortHash: "empty",
      message: "empty",
      authorName: "dev",
      committedAt: 1,
      files: [],
      isPushed: false,
      isCreatedInWorktree: false,
    };
    const { result } = renderDiffHook();

    await act(async () => {
      result.current.openCommitChanges(commit, "details");
    });

    expect(result.current.multiDiff).toEqual({
      commitHash: "emptyhash",
      mode: "details",
      files: [],
    });
    expect(readDiffMock).not.toHaveBeenCalled();
  });

  it("opening a single file clears multi-diff mode", async () => {
    const commit: WorkspaceCommitRecord = {
      hash: "h1",
      shortHash: "h1",
      message: "m",
      authorName: "dev",
      committedAt: 1,
      files: [committedFile],
      isPushed: false,
      isCreatedInWorktree: false,
    };
    readDiffMock.mockResolvedValue(diffContent);
    const { result } = renderDiffHook();

    await act(async () => {
      result.current.openCommitChanges(commit, "details");
    });
    await waitFor(() =>
      expect(result.current.multiDiff?.files[0].isLoading).toBe(false),
    );

    await act(async () => {
      result.current.openCommittedChange("h1", committedFile);
    });

    expect(result.current.multiDiff).toBeNull();
    expect(result.current.diffTab?.filePath).toBe("src/a.ts");
  });

  it("surfaces per-file error in multi-diff without failing siblings", async () => {
    const fileB: WorkspaceCommitChangedFile = {
      filePath: "src/b.ts",
      oldPath: null,
      fileName: "b.ts",
      kind: "modified",
      status: "M",
    };
    const commit: WorkspaceCommitRecord = {
      hash: "h2",
      shortHash: "h2",
      message: "m",
      authorName: "dev",
      committedAt: 1,
      files: [committedFile, fileB],
      isPushed: false,
      isCreatedInWorktree: false,
    };
    readDiffMock.mockImplementation(async ({ filePath }) => {
      if (filePath === "src/a.ts") {
        throw { code: "WORKSPACE_DIFF_FAILED", message: "boom-a" };
      }
      return { ...diffContent, filePath: "src/b.ts" };
    });
    const { result } = renderDiffHook();

    await act(async () => {
      result.current.openCommitChanges(commit, "details");
    });

    await waitFor(() =>
      expect(result.current.multiDiff?.files.every((f) => !f.isLoading)).toBe(
        true,
      ),
    );
    expect(result.current.multiDiff?.files[0].errorMessage).not.toBeNull();
    expect(result.current.multiDiff?.files[0].diff).toBeNull();
    expect(result.current.multiDiff?.files[1].diff).not.toBeNull();
    expect(result.current.multiDiff?.files[1].errorMessage).toBeNull();
  });

  it("clear wipes both single and multi diff", async () => {
    const commit: WorkspaceCommitRecord = {
      hash: "h3",
      shortHash: "h3",
      message: "m",
      authorName: "dev",
      committedAt: 1,
      files: [committedFile],
      isPushed: false,
      isCreatedInWorktree: false,
    };
    readDiffMock.mockResolvedValue(diffContent);
    const { result } = renderDiffHook();

    await act(async () => {
      result.current.openCommitChanges(commit, "details");
    });
    expect(result.current.multiDiff).not.toBeNull();

    act(() => {
      result.current.clear();
    });
    expect(result.current.multiDiff).toBeNull();
    expect(result.current.diffTab).toBeNull();
  });

  it("loads the summary mode over the same file list, concurrency and error states", async () => {
    const fileB: WorkspaceCommitChangedFile = {
      filePath: "src/b.ts",
      oldPath: null,
      fileName: "b.ts",
      kind: "modified",
      status: "M",
    };
    const commit: WorkspaceCommitRecord = {
      hash: "fullhash123",
      shortHash: "fullhash",
      message: "feat: summary",
      authorName: "dev",
      committedAt: 1,
      files: [committedFile, fileB],
      isPushed: false,
      isCreatedInWorktree: false,
    };
    readDiffMock.mockImplementation(async ({ filePath }) => {
      if (filePath === "src/a.ts") {
        throw { code: "WORKSPACE_DIFF_FAILED", message: "boom-a" };
      }
      return { ...diffContent, filePath: "src/b.ts" };
    });
    const { result } = renderDiffHook();

    await act(async () => {
      result.current.openCommitChanges(commit, "summary");
    });

    expect(result.current.multiDiff?.mode).toBe("summary");
    expect(result.current.multiDiff?.files).toHaveLength(2);

    await waitFor(() =>
      expect(result.current.multiDiff?.files.every((f) => !f.isLoading)).toBe(
        true,
      ),
    );
    expect(readDiffMock).toHaveBeenCalledWith(
      expect.objectContaining({
        commitHash: "fullhash123",
        filePath: "src/a.ts",
      }),
    );
    expect(readDiffMock).toHaveBeenCalledWith(
      expect.objectContaining({
        commitHash: "fullhash123",
        filePath: "src/b.ts",
      }),
    );
    expect(result.current.multiDiff?.files[0].errorMessage).not.toBeNull();
    expect(result.current.multiDiff?.files[1].diff?.filePath).toBe("src/b.ts");
  });

  it("replaces the multi-diff state when the other mode is opened for the same commit", async () => {
    const commit: WorkspaceCommitRecord = {
      hash: "h4",
      shortHash: "h4",
      message: "m",
      authorName: "dev",
      committedAt: 1,
      files: [committedFile],
      isPushed: false,
      isCreatedInWorktree: false,
    };
    readDiffMock.mockResolvedValue(diffContent);
    const { result } = renderDiffHook();

    await act(async () => {
      result.current.openCommitChanges(commit, "details");
    });
    await waitFor(() =>
      expect(result.current.multiDiff?.files[0].isLoading).toBe(false),
    );

    await act(async () => {
      result.current.openCommitChanges(commit, "summary");
    });

    expect(result.current.diffTab).toBeNull();
    expect(result.current.multiDiff?.mode).toBe("summary");
    expect(result.current.multiDiff?.files).toHaveLength(1);
    await waitFor(() =>
      expect(result.current.multiDiff?.files[0].isLoading).toBe(false),
    );
    expect(result.current.multiDiff?.files[0].diff).toEqual(diffContent);
  });

  it("restores committed diff after remount without refetching IPC", async () => {
    readDiffMock.mockResolvedValue(diffContent);
    const first = renderDiffHook("/tmp/repo-persist-committed");

    await act(async () => {
      first.result.current.openCommittedChange("abc123", committedFile);
    });
    expect(first.result.current.diffTab?.diff).toEqual(diffContent);
    expect(readDiffMock).toHaveBeenCalledTimes(1);

    first.unmount();
    readDiffMock.mockClear();

    const second = renderDiffHook("/tmp/repo-persist-committed");

    expect(second.result.current.diffTab).toEqual({
      fileName: "a.ts",
      filePath: "src/a.ts",
      commitHash: "abc123",
      diff: diffContent,
      isLoading: false,
      errorMessage: null,
    });
    expect(readDiffMock).not.toHaveBeenCalled();
  });

  it("restores uncommitted diff immediately on remount and silently preserves reference when unchanged", async () => {
    readDiffMock.mockResolvedValue(diffContent);
    const first = renderDiffHook("/tmp/repo-persist-uncommitted");

    await act(async () => {
      first.result.current.openChange(changedFile);
    });
    const firstDiffRef = first.result.current.diffTab?.diff;
    expect(firstDiffRef).toEqual(diffContent);

    first.unmount();
    readDiffMock.mockReset();
    readDiffMock.mockResolvedValue({ ...diffContent });

    const second = renderDiffHook("/tmp/repo-persist-uncommitted");

    expect(second.result.current.diffTab).not.toBeNull();
    expect(second.result.current.diffTab?.isLoading).toBe(false);
    expect(second.result.current.diffTab?.diff).toEqual(diffContent);

    await waitFor(() => expect(readDiffMock).toHaveBeenCalledTimes(1));
    expect(second.result.current.diffTab?.diff).toBe(firstDiffRef);
  });

  it("silently replaces uncommitted diff on remount when content changed without flashing loading", async () => {
    readDiffMock.mockResolvedValue(diffContent);
    const first = renderDiffHook();

    await act(async () => {
      first.result.current.openChange(changedFile);
    });
    first.unmount();

    const updatedDiff: WorkspaceDiffContent = {
      ...diffContent,
      modifiedContent: "updated content",
    };
    const deferred = createDeferred<WorkspaceDiffContent>();
    readDiffMock.mockReset();
    readDiffMock.mockReturnValueOnce(deferred.promise);

    const second = renderDiffHook();
    expect(second.result.current.diffTab?.isLoading).toBe(false);
    expect(second.result.current.diffTab?.diff).toEqual(diffContent);

    await act(async () => {
      deferred.resolve(updatedDiff);
    });

    expect(second.result.current.diffTab?.isLoading).toBe(false);
    expect(second.result.current.diffTab?.errorMessage).toBeNull();
    expect(second.result.current.diffTab?.diff).toEqual(updatedDiff);
  });

  it("clears cached uncommitted diff back to empty state on fileNoUncommittedChanges", async () => {
    readDiffMock.mockResolvedValue(diffContent);
    const first = renderDiffHook();

    await act(async () => {
      first.result.current.openChange(changedFile);
    });
    first.unmount();

    readDiffMock.mockReset();
    readDiffMock.mockRejectedValueOnce({
      code: "WORKSPACE_DIFF_FAILED",
      message: "File has no uncommitted changes.",
      reason: "fileNoUncommittedChanges",
    });

    const second = renderDiffHook();
    expect(second.result.current.diffTab).not.toBeNull();

    await waitFor(() => expect(second.result.current.diffTab).toBeNull());
    second.unmount();

    readDiffMock.mockClear();
    const third = renderDiffHook();
    expect(third.result.current.diffTab).toBeNull();
    expect(readDiffMock).not.toHaveBeenCalled();
  });

  it("keeps cached uncommitted diff when silent revalidation hits a transient capacity error", async () => {
    readDiffMock.mockResolvedValue(diffContent);
    const first = renderDiffHook();

    await act(async () => {
      first.result.current.openChange(changedFile);
    });
    const cachedDiffRef = first.result.current.diffTab?.diff;
    first.unmount();

    readDiffMock.mockReset();
    readDiffMock.mockRejectedValueOnce({
      code: "WORKSPACE_DIFF_FAILED",
      message: "too many open files",
      reason: "codeWorkspaceReadFailed",
    });

    const second = renderDiffHook();
    await waitFor(() => expect(readDiffMock).toHaveBeenCalledTimes(1));

    expect(second.result.current.diffTab?.isLoading).toBe(false);
    expect(second.result.current.diffTab?.errorMessage).toBeNull();
    expect(second.result.current.diffTab?.diff).toBe(cachedDiffRef);
  });

  it("clears diff and sets errorMessage when silent revalidation hits a non-transient error", async () => {
    readDiffMock.mockResolvedValue(diffContent);
    const first = renderDiffHook();

    await act(async () => {
      first.result.current.openChange(changedFile);
    });
    first.unmount();

    readDiffMock.mockReset();
    readDiffMock.mockRejectedValueOnce({
      code: "WORKSPACE_DIFF_FAILED",
      message: "fatal git error",
    });

    const second = renderDiffHook();
    await waitFor(() =>
      expect(second.result.current.diffTab?.errorMessage).not.toBeNull(),
    );

    expect(second.result.current.diffTab?.isLoading).toBe(false);
    expect(second.result.current.diffTab?.diff).toBeNull();
  });

  it("resumes an in-flight committed diff after remount", async () => {
    const firstRequest = createDeferred<WorkspaceDiffContent>();
    readDiffMock.mockReturnValueOnce(firstRequest.promise);
    const first = renderDiffHook();

    act(() => {
      first.result.current.openCommittedChange("abc123", committedFile);
    });
    expect(first.result.current.diffTab?.isLoading).toBe(true);
    first.unmount();

    const resumedRequest = createDeferred<WorkspaceDiffContent>();
    readDiffMock.mockReturnValueOnce(resumedRequest.promise);

    const second = renderDiffHook();
    expect(second.result.current.diffTab?.isLoading).toBe(true);
    expect(readDiffMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      resumedRequest.resolve(diffContent);
    });
    expect(second.result.current.diffTab?.isLoading).toBe(false);
    expect(second.result.current.diffTab?.diff).toEqual(diffContent);

    // 已被重挂载补拉覆盖的旧请求结算后不得覆盖结果。
    await act(async () => {
      firstRequest.resolve({ ...diffContent, modifiedContent: "stale" });
    });
    expect(second.result.current.diffTab?.diff).toEqual(diffContent);
  });

  it("retries a failed committed diff on remount when no cached diff is available", async () => {
    readDiffMock.mockRejectedValueOnce({
      code: "WORKSPACE_DIFF_FAILED",
      message: "temporary failure",
    });
    const first = renderDiffHook();

    await act(async () => {
      first.result.current.openCommittedChange("abc123", committedFile);
    });
    await waitFor(() =>
      expect(first.result.current.diffTab?.errorMessage).not.toBeNull(),
    );
    expect(first.result.current.diffTab?.diff).toBeNull();
    first.unmount();

    readDiffMock.mockReset();
    readDiffMock.mockResolvedValueOnce(diffContent);

    const second = renderDiffHook();
    await waitFor(() =>
      expect(second.result.current.diffTab?.diff).toEqual(diffContent),
    );
    expect(second.result.current.diffTab?.errorMessage).toBeNull();
    expect(second.result.current.diffTab?.isLoading).toBe(false);
    expect(readDiffMock).toHaveBeenCalledTimes(1);
  });

  it("restores completed multiDiff in both details and summary modes without IPC", async () => {
    const commit: WorkspaceCommitRecord = {
      hash: "h-multi-done",
      shortHash: "hmulti",
      message: "done",
      authorName: "dev",
      committedAt: 1,
      files: [committedFile],
      isPushed: false,
      isCreatedInWorktree: false,
    };

    for (const mode of ["details", "summary"] as const) {
      resetChangesWorkspaceCacheForTests();
      readDiffMock.mockReset();
      readDiffMock.mockResolvedValue(diffContent);

      const first = renderDiffHook();
      await act(async () => {
        first.result.current.openCommitChanges(commit, mode);
      });
      await waitFor(() =>
        expect(first.result.current.multiDiff?.files[0].isLoading).toBe(false),
      );
      first.unmount();
      readDiffMock.mockClear();

      const second = renderDiffHook();
      expect(second.result.current.multiDiff?.commitHash).toBe("h-multi-done");
      expect(second.result.current.multiDiff?.mode).toBe(mode);
      expect(second.result.current.multiDiff?.files[0].diff).toEqual(
        diffContent,
      );
      expect(readDiffMock).not.toHaveBeenCalled();
      second.unmount();
    }
  });

  it("only resumes pending files in multiDiff after remount while keeping finished files", async () => {
    const fileB: WorkspaceCommitChangedFile = {
      filePath: "src/b.ts",
      oldPath: null,
      fileName: "b.ts",
      kind: "modified",
      status: "M",
    };
    const commit: WorkspaceCommitRecord = {
      hash: "h-partial",
      shortHash: "hpart",
      message: "partial",
      authorName: "dev",
      committedAt: 1,
      files: [committedFile, fileB],
      isPushed: false,
      isCreatedInWorktree: false,
    };
    const fileBDeferred = createDeferred<WorkspaceDiffContent>();
    readDiffMock.mockImplementation(({ filePath }) => {
      if (filePath === "src/a.ts") {
        return Promise.resolve(diffContent);
      }
      return fileBDeferred.promise;
    });

    const first = renderDiffHook();
    await act(async () => {
      first.result.current.openCommitChanges(commit, "details");
    });
    await waitFor(() =>
      expect(first.result.current.multiDiff?.files[0].isLoading).toBe(false),
    );
    expect(first.result.current.multiDiff?.files[1].isLoading).toBe(true);
    const finishedEntryRef = first.result.current.multiDiff?.files[0];
    first.unmount();

    readDiffMock.mockReset();
    const fileBResumed: WorkspaceDiffContent = {
      ...diffContent,
      filePath: "src/b.ts",
    };
    readDiffMock.mockResolvedValueOnce(fileBResumed);

    const second = renderDiffHook();
    expect(second.result.current.multiDiff?.files[0]).toBe(finishedEntryRef);

    await waitFor(() =>
      expect(second.result.current.multiDiff?.files[1].isLoading).toBe(false),
    );
    expect(readDiffMock).toHaveBeenCalledTimes(1);
    expect(readDiffMock).toHaveBeenCalledWith(
      expect.objectContaining({
        commitHash: "h-partial",
        filePath: "src/b.ts",
      }),
    );
    expect(second.result.current.multiDiff?.files[0]).toBe(finishedEntryRef);
    expect(second.result.current.multiDiff?.files[1].diff).toEqual(
      fileBResumed,
    );
  });

  it("writes in-flight responses into cache even after unmount so remount sees them immediately", async () => {
    const deferred = createDeferred<WorkspaceDiffContent>();
    readDiffMock.mockReturnValueOnce(deferred.promise);

    const first = renderDiffHook();
    act(() => {
      first.result.current.openCommittedChange("abc123", committedFile);
    });
    first.unmount();

    await act(async () => {
      deferred.resolve(diffContent);
    });

    readDiffMock.mockClear();
    const second = renderDiffHook();
    expect(second.result.current.diffTab?.isLoading).toBe(false);
    expect(second.result.current.diffTab?.diff).toEqual(diffContent);
    expect(readDiffMock).not.toHaveBeenCalled();
  });

  it("clear wipes cache and rejects stale in-flight responses", async () => {
    const deferred = createDeferred<WorkspaceDiffContent>();
    readDiffMock.mockReturnValueOnce(deferred.promise);

    const first = renderDiffHook();
    act(() => {
      first.result.current.openChange(changedFile);
    });
    expect(first.result.current.diffTab?.isLoading).toBe(true);

    act(() => {
      first.result.current.clear();
    });
    expect(first.result.current.diffTab).toBeNull();

    await act(async () => {
      deferred.resolve(diffContent);
    });

    expect(first.result.current.diffTab).toBeNull();
    first.unmount();

    const second = renderDiffHook();
    expect(second.result.current.diffTab).toBeNull();
  });

  it("isolates persisted diff snapshots by projectId and workspacePath", async () => {
    const diffB: WorkspaceDiffContent = {
      ...diffContent,
      filePath: "src/b.ts",
      modifiedContent: "branch-b",
    };
    const fileB: WorkspaceChangedFile = {
      ...changedFile,
      fileName: "b.ts",
      filePath: "src/b.ts",
    };

    readDiffMock.mockImplementation(async ({ filePath }) =>
      filePath === "src/a.ts" ? diffContent : diffB,
    );

    const hook = renderDiffHook("/tmp/repo-a", 1);
    await act(async () => {
      hook.result.current.openChange(changedFile);
    });
    expect(hook.result.current.diffTab?.filePath).toBe("src/a.ts");

    hook.rerender({ path: "/tmp/repo-b", pid: 1 });
    expect(hook.result.current.diffTab).toBeNull();

    await act(async () => {
      hook.result.current.openChange(fileB);
    });
    expect(hook.result.current.diffTab?.filePath).toBe("src/b.ts");

    hook.rerender({ path: "/tmp/repo-a", pid: 2 });
    expect(hook.result.current.diffTab).toBeNull();

    hook.rerender({ path: "/tmp/repo-a", pid: 1 });
    expect(hook.result.current.diffTab?.filePath).toBe("src/a.ts");
    expect(hook.result.current.diffTab?.diff).toEqual(diffContent);
  });

  it("batches multi-diff responses in 50ms windows and flushes the trailing batch immediately on completion", async () => {
    vi.useFakeTimers();
    const d1 = createDeferred<WorkspaceDiffContent>();
    const d2 = createDeferred<WorkspaceDiffContent>();
    const d3 = createDeferred<WorkspaceDiffContent>();
    const deferredByPath = new Map([
      ["src/f1.ts", d1],
      ["src/f2.ts", d2],
      ["src/f3.ts", d3],
    ]);
    readDiffMock.mockImplementation(
      ({ filePath }) => deferredByPath.get(filePath)!.promise,
    );

    const files: WorkspaceCommitChangedFile[] = ["f1.ts", "f2.ts", "f3.ts"].map(
      (name) => ({
        filePath: `src/${name}`,
        oldPath: null,
        fileName: name,
        kind: "modified",
        status: "M",
      }),
    );
    const commit: WorkspaceCommitRecord = {
      hash: "batch-commit",
      shortHash: "batchc",
      message: "batch",
      authorName: "dev",
      committedAt: 1,
      files,
      isPushed: false,
      isCreatedInWorktree: false,
    };

    const { result } = renderDiffHook();
    act(() => {
      result.current.openCommitChanges(commit, "details");
    });

    await act(async () => {
      d1.resolve({ ...diffContent, filePath: "src/f1.ts" });
      d2.resolve({ ...diffContent, filePath: "src/f2.ts" });
      await Promise.resolve();
    });

    // 未满 50ms 窗口前不刷新 state
    await act(async () => {
      await vi.advanceTimersByTimeAsync(49);
    });
    expect(result.current.multiDiff?.files.every((f) => f.isLoading)).toBe(
      true,
    );

    // 到达 50ms 窗口后，前两个文件合批写入
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(result.current.multiDiff?.files[0].isLoading).toBe(false);
    expect(result.current.multiDiff?.files[1].isLoading).toBe(false);
    expect(result.current.multiDiff?.files[2].isLoading).toBe(true);

    // 第 3 个文件完成时立即同步 flush 尾批，无需再等 50ms
    await act(async () => {
      d3.resolve({ ...diffContent, filePath: "src/f3.ts" });
      await Promise.resolve();
    });
    expect(result.current.multiDiff?.files[2].isLoading).toBe(false);
    expect(result.current.multiDiff?.files[2].diff?.filePath).toBe("src/f3.ts");
  });

  it("cancels queued multi-diff workers and drops pending buffer when generation changes or cache resets", async () => {
    vi.useFakeTimers();
    const deferreds = Array.from({ length: 6 }, () =>
      createDeferred<WorkspaceDiffContent>(),
    );
    const files: WorkspaceCommitChangedFile[] = deferreds.map((_, index) => ({
      filePath: `src/f${index}.ts`,
      oldPath: null,
      fileName: `f${index}.ts`,
      kind: "modified",
      status: "M",
    }));
    const indexByPath = new Map(files.map((f, i) => [f.filePath, i]));
    readDiffMock.mockImplementation(
      ({ filePath }) => deferreds[indexByPath.get(filePath)!].promise,
    );

    const commitA: WorkspaceCommitRecord = {
      hash: "commit-a",
      shortHash: "ca",
      message: "a",
      authorName: "dev",
      committedAt: 1,
      files,
      isPushed: false,
      isCreatedInWorktree: false,
    };
    const commitB: WorkspaceCommitRecord = {
      ...commitA,
      hash: "commit-b",
      shortHash: "cb",
      files: [committedFile],
    };

    const { result } = renderDiffHook();
    act(() => {
      result.current.openCommitChanges(commitA, "details");
    });

    // 并发上限 5：第 6 个文件尚未发出 IPC
    expect(readDiffMock).toHaveBeenCalledTimes(5);

    // 在第 6 个文件仍在排队时切换到 commitB（递增 generation），再结算旧请求
    const commitBDeferred = createDeferred<WorkspaceDiffContent>();
    readDiffMock.mockImplementation(({ commitHash }) =>
      commitHash === "commit-b"
        ? commitBDeferred.promise
        : createDeferred<WorkspaceDiffContent>().promise,
    );
    act(() => {
      result.current.openCommitChanges(commitB, "details");
    });
    expect(readDiffMock).toHaveBeenCalledTimes(6);

    await act(async () => {
      deferreds
        .slice(0, 5)
        .forEach((d, idx) =>
          d.resolve({ ...diffContent, filePath: `src/f${idx}.ts` }),
        );
      await vi.advanceTimersByTimeAsync(100);
    });

    // commitA 的第 6 个文件（src/f5.ts）未发 IPC，且当前仍为 commitB
    expect(readDiffMock).toHaveBeenCalledTimes(6);
    expect(readDiffMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        commitHash: "commit-a",
        filePath: "src/f5.ts",
      }),
    );
    expect(result.current.multiDiff?.commitHash).toBe("commit-b");

    // 即使缓存被重置（!snapshot）也停止在途写入且不崩溃
    act(() => {
      resetChangesWorkspaceCacheForTests();
    });
    await act(async () => {
      commitBDeferred.resolve(diffContent);
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(result.current.multiDiff?.files[0].isLoading).toBe(true);
  });

  it("writes multi-diff batch responses to cache after unmount while skipping setState", async () => {
    vi.useFakeTimers();
    const d1 = createDeferred<WorkspaceDiffContent>();
    readDiffMock.mockReturnValueOnce(d1.promise);

    const commit: WorkspaceCommitRecord = {
      hash: "unmount-multi",
      shortHash: "um",
      message: "unmount",
      authorName: "dev",
      committedAt: 1,
      files: [committedFile],
      isPushed: false,
      isCreatedInWorktree: false,
    };

    const first = renderDiffHook("/tmp/repo-unmount-multi");
    act(() => {
      first.result.current.openCommitChanges(commit, "details");
    });
    const snapshotWhileMounted = first.result.current.multiDiff;
    first.unmount();

    await act(async () => {
      d1.resolve(diffContent);
      await Promise.resolve();
    });

    // 卸载前挂载实例看到的引用不变（未在卸载后调 setState），但重挂载可从缓存直接读取已完成结果
    expect(first.result.current.multiDiff).toBe(snapshotWhileMounted);
    readDiffMock.mockClear();
    const second = renderDiffHook("/tmp/repo-unmount-multi");
    expect(second.result.current.multiDiff?.files[0].isLoading).toBe(false);
    expect(second.result.current.multiDiff?.files[0].diff).toEqual(diffContent);
    expect(readDiffMock).not.toHaveBeenCalled();
  });
});
