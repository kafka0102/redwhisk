import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { WorkspaceFileExistenceBatchResponse } from "../../../shared/workspace/workspace-commands";
import type { SessionFileLinks } from "./session-file-links";
import {
  clearWorkspaceFileExistenceCacheForProject,
  clearWorkspaceFileExistenceCacheForSession,
  clearWorkspaceFileExistenceCacheForTest,
  MAX_FILE_EXISTENCE_CACHE_ENTRIES,
  useWorkspaceFileExistence,
} from "./use-workspace-file-existence";

vi.mock("../../../shared/workspace/workspace-commands", () => ({
  statProjectWorktreeFiles: vi.fn(),
}));

const { statProjectWorktreeFiles } =
  await import("../../../shared/workspace/workspace-commands");
const statMock = vi.mocked(statProjectWorktreeFiles);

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

function batchResponse(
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
) {
  return renderHook(
    (props: {
      sessionFileLinks: SessionFileLinks | undefined;
      candidatePaths: string[];
    }) =>
      useWorkspaceFileExistence(props.sessionFileLinks, props.candidatePaths),
    { initialProps: { sessionFileLinks, candidatePaths } },
  );
}

beforeEach(() => {
  statMock.mockReset();
  statMock.mockImplementation(async ({ filePaths }) =>
    batchResponse(filePaths, false),
  );
  clearWorkspaceFileExistenceCacheForTest();
});

describe("useWorkspaceFileExistence", () => {
  it("未注入文件链接能力时不发存在性检查请求", async () => {
    const { result } = renderExistence(undefined, ["src/app/a.ts"]);

    await waitFor(() => {
      expect(result.current("src/app/a.ts")).toBe(false);
    });
    expect(statMock).not.toHaveBeenCalled();
  });

  it("探测存在的候选路径，结果落地后判定为可点", async () => {
    statMock.mockImplementation(async ({ filePaths }) =>
      batchResponse(filePaths, true),
    );

    const { result } = renderExistence(fileLinks(1), ["src/app/a.ts"]);

    await waitFor(() => {
      expect(result.current("src/app/a.ts")).toBe(true);
    });
    expect(statMock).toHaveBeenCalledTimes(1);
    expect(statMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 1,
      filePaths: ["src/app/a.ts"],
    });
    expect(result.current("src/app/missing.ts")).toBe(false);
  });

  it("后端返回 exists: false 或工作区级拒绝的候选路径判定为不可点", async () => {
    const { result } = renderExistence(fileLinks(1), ["src/app/missing.ts"]);

    await waitFor(() => {
      expect(statMock).toHaveBeenCalledTimes(1);
    });
    expect(result.current("src/app/missing.ts")).toBe(false);

    statMock.mockRejectedValueOnce(new Error("workspace unavailable"));
    const rejected = renderExistence(fileLinks(2), ["src/app/unavailable.ts"]);
    await waitFor(() => {
      expect(statMock).toHaveBeenCalledTimes(2);
    });
    expect(rejected.result.current("src/app/unavailable.ts")).toBe(false);
  });

  it("同一路径只探测一次，流式重渲染不重复请求", async () => {
    statMock.mockImplementation(async ({ filePaths }) =>
      batchResponse(filePaths, true),
    );

    const { result, rerender } = renderExistence(fileLinks(1), [
      "src/app/a.ts",
    ]);
    await waitFor(() => {
      expect(result.current("src/app/a.ts")).toBe(true);
    });

    rerender({
      sessionFileLinks: fileLinks(1),
      candidatePaths: ["src/app/a.ts"],
    });
    rerender({
      sessionFileLinks: fileLinks(1),
      candidatePaths: ["src/app/a.ts", "src/app/b.ts"],
    });

    await waitFor(() => {
      expect(statMock).toHaveBeenCalledTimes(2);
    });
  });

  it("缓存 key 含 session，不同会话的同一路径各自探测", async () => {
    statMock.mockImplementation(async ({ filePaths }) =>
      batchResponse(filePaths, true),
    );

    const { result, rerender } = renderExistence(fileLinks(1), [
      "src/app/a.ts",
    ]);
    await waitFor(() => {
      expect(result.current("src/app/a.ts")).toBe(true);
    });

    rerender({
      sessionFileLinks: fileLinks(2),
      candidatePaths: ["src/app/a.ts"],
    });

    await waitFor(() => {
      expect(statMock).toHaveBeenCalledTimes(2);
    });
    expect(statMock).toHaveBeenLastCalledWith({
      projectId: 1,
      sessionId: 2,
      filePaths: ["src/app/a.ts"],
    });
  });

  it("超过 2000 条时按 LRU 淘汰最久未用条目，且命中读取提升优先级", async () => {
    expect(MAX_FILE_EXISTENCE_CACHE_ENTRIES).toBe(2000);
    statMock.mockImplementation(async ({ filePaths }) =>
      batchResponse(filePaths, true),
    );

    const paths = Array.from(
      { length: MAX_FILE_EXISTENCE_CACHE_ENTRIES },
      (_, index) => `src/file-${index}.ts`,
    );

    const { result, rerender, unmount } = renderExistence(fileLinks(1), paths);
    await waitFor(() => {
      expect(result.current("src/file-0.ts")).toBe(true);
      expect(result.current("src/file-1999.ts")).toBe(true);
    });
    expect(statMock).toHaveBeenCalledTimes(20);

    // 读取命中 file-0，提升为最新访问位，使 file-1 成为最久未用
    rerender({
      sessionFileLinks: fileLinks(1),
      candidatePaths: ["src/file-0.ts"],
    });
    expect(result.current("src/file-0.ts")).toBe(true);
    expect(statMock).toHaveBeenCalledTimes(20);

    // 插入第 2001 条，应淘汰 file-1 而保留 file-0
    rerender({
      sessionFileLinks: fileLinks(1),
      candidatePaths: ["src/file-2000.ts"],
    });
    await waitFor(() => {
      expect(result.current("src/file-2000.ts")).toBe(true);
    });
    expect(statMock).toHaveBeenCalledTimes(21);
    unmount();

    // 重新挂载检查 file-0 仍在缓存中（不触发新探测）
    statMock.mockClear();
    const hitCheck = renderExistence(fileLinks(1), ["src/file-0.ts"]);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(hitCheck.result.current("src/file-0.ts")).toBe(true);
    expect(statMock).not.toHaveBeenCalled();
    hitCheck.unmount();

    // 检查 file-1 已被淘汰（会触发新探测）
    const evictedCheck = renderExistence(fileLinks(1), ["src/file-1.ts"]);
    await waitFor(() => {
      expect(evictedCheck.result.current("src/file-1.ts")).toBe(true);
    });
    expect(statMock).toHaveBeenCalledTimes(1);
    expect(statMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 1,
      filePaths: ["src/file-1.ts"],
    });
  });

  it("clearWorkspaceFileExistenceCacheForProject 仅清理指定 projectId 前缀条目", async () => {
    statMock.mockImplementation(async ({ filePaths }) =>
      batchResponse(filePaths, true),
    );

    const p1 = renderExistence(fileLinks(1, 1), ["src/a.ts"]);
    await waitFor(() => {
      expect(p1.result.current("src/a.ts")).toBe(true);
    });
    p1.unmount();

    const p10 = renderExistence(fileLinks(2, 10), ["src/a.ts"]);
    await waitFor(() => {
      expect(p10.result.current("src/a.ts")).toBe(true);
    });
    p10.unmount();

    clearWorkspaceFileExistenceCacheForProject(1);
    statMock.mockClear();

    // projectId=10 应仍命中缓存
    const p10Check = renderExistence(fileLinks(2, 10), ["src/a.ts"]);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(p10Check.result.current("src/a.ts")).toBe(true);
    expect(statMock).not.toHaveBeenCalled();
    p10Check.unmount();

    // projectId=1 应重新探测
    const p1Check = renderExistence(fileLinks(1, 1), ["src/a.ts"]);
    await waitFor(() => {
      expect(p1Check.result.current("src/a.ts")).toBe(true);
    });
    expect(statMock).toHaveBeenCalledTimes(1);
  });

  it("clearWorkspaceFileExistenceCacheForSession 仅清理指定 sessionId 条目", async () => {
    statMock.mockImplementation(async ({ filePaths }) =>
      batchResponse(filePaths, true),
    );

    const s1 = renderExistence(fileLinks(1, 1), ["src/a.ts"]);
    await waitFor(() => {
      expect(s1.result.current("src/a.ts")).toBe(true);
    });
    s1.unmount();

    const s11 = renderExistence(fileLinks(11, 1), ["src/a.ts"]);
    await waitFor(() => {
      expect(s11.result.current("src/a.ts")).toBe(true);
    });
    s11.unmount();

    clearWorkspaceFileExistenceCacheForSession(1);
    statMock.mockClear();

    // sessionId=11 应仍命中缓存
    const s11Check = renderExistence(fileLinks(11, 1), ["src/a.ts"]);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(s11Check.result.current("src/a.ts")).toBe(true);
    expect(statMock).not.toHaveBeenCalled();
    s11Check.unmount();

    // sessionId=1 应重新探测
    const s1Check = renderExistence(fileLinks(1, 1), ["src/a.ts"]);
    await waitFor(() => {
      expect(s1Check.result.current("src/a.ts")).toBe(true);
    });
    expect(statMock).toHaveBeenCalledTimes(1);
  });

  it("清理后在途 statProjectWorktreeFiles 成功或失败均不回写旧值到缓存", async () => {
    const resolveDeferred =
      createDeferred<WorkspaceFileExistenceBatchResponse>();
    statMock.mockReturnValueOnce(resolveDeferred.promise);

    const first = renderExistence(fileLinks(1, 1), ["src/stale-true.ts"]);
    await act(async () => {
      await Promise.resolve();
    });
    expect(statMock).toHaveBeenCalledTimes(1);

    clearWorkspaceFileExistenceCacheForSession(1);
    await act(async () => {
      resolveDeferred.resolve(batchResponse(["src/stale-true.ts"], true));
      await Promise.resolve();
    });
    first.unmount();

    const secondDeferred =
      createDeferred<WorkspaceFileExistenceBatchResponse>();
    statMock.mockReturnValueOnce(secondDeferred.promise);
    const second = renderExistence(fileLinks(1, 1), ["src/stale-true.ts"]);
    await act(async () => {
      await Promise.resolve();
    });
    expect(statMock).toHaveBeenCalledTimes(2);
    expect(second.result.current("src/stale-true.ts")).toBe(false);
    await act(async () => {
      secondDeferred.reject(new Error("removed"));
      await Promise.resolve();
    });
    expect(second.result.current("src/stale-true.ts")).toBe(false);
    second.unmount();

    // 按 projectId 清理后，即使新探测已重启，旧在途失败也不写 false 且不误删新在途登记
    clearWorkspaceFileExistenceCacheForTest();
    statMock.mockReset();
    const rejectDeferred =
      createDeferred<WorkspaceFileExistenceBatchResponse>();
    const restartDeferred =
      createDeferred<WorkspaceFileExistenceBatchResponse>();
    statMock
      .mockReturnValueOnce(rejectDeferred.promise)
      .mockReturnValueOnce(restartDeferred.promise);

    const third = renderExistence(fileLinks(2, 5), ["src/stale-false.ts"]);
    await act(async () => {
      await Promise.resolve();
    });
    expect(statMock).toHaveBeenCalledTimes(1);

    clearWorkspaceFileExistenceCacheForProject(5);
    third.unmount();

    // 新探测先发起，随后旧探测才失败返回
    const fourth = renderExistence(fileLinks(2, 5), ["src/stale-false.ts"]);
    await act(async () => {
      await Promise.resolve();
    });
    expect(statMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      rejectDeferred.reject(new Error("transient failure"));
      await Promise.resolve();
    });
    expect(fourth.result.current("src/stale-false.ts")).toBe(false);

    // 同一时间再触发重复请求应命中新在途登记（不被旧 finally 误删），且新探测完成后返回 true
    const fifth = renderExistence(fileLinks(2, 5), ["src/stale-false.ts"]);
    await act(async () => {
      await Promise.resolve();
    });
    expect(statMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      restartDeferred.resolve(batchResponse(["src/stale-false.ts"], true));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(fourth.result.current("src/stale-false.ts")).toBe(true);
      expect(fifth.result.current("src/stale-false.ts")).toBe(true);
    });
  });
});
