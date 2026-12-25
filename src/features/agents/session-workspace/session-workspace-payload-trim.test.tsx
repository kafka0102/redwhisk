import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import {
  bumpMultiDiffGeneration,
  clearSessionWorkspaceCacheForTest,
  defaultWorkspaceCache,
  getSessionWorkspaceCache,
  isCurrentMultiDiffGeneration,
  syncProtectedSessionWorkspaceIds,
  trimInactiveSessionWorkspacePayloads,
  writeSessionWorkspaceCache,
} from "./session-workspace-cache-store";
import type {
  WorkspaceChangedFile,
  WorkspaceCommitChangedFile,
  WorkspaceDiffContent,
  WorkspaceFileContent,
} from "./session-workspace-commands";
import { trimHeavySessionWorkspacePayloads } from "./session-workspace-payload-trim";
import type { SessionWorkspaceMultiDiffChangeTab } from "./session-workspace-types";
import { useSessionWorkspaceCache } from "./use-session-workspace-cache";

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: vi.fn().mockResolvedValue(true),
    onFocusChanged: () => Promise.resolve(() => undefined),
  }),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => undefined)),
}));

const readFileMock = vi.fn();
const readDiffMock = vi.fn();
const statFileMock = vi.fn().mockResolvedValue({
  filePath: "src/rehydrate.ts",
  sizeBytes: 31,
  modifiedAt: 100,
});

vi.mock("../../../shared/workspace/workspace-commands", () => ({
  statProjectWorktreeFile: (...args: unknown[]) => statFileMock(...args),
}));

vi.mock("./session-workspace-commands", () => ({
  CODE_WORKSPACE_ROOTS_UPDATED_EVENT: "code-workspace-roots-updated",
  COMMIT_HISTORY_PAGE_SIZE: 50,
  getProjectWorktreeChanges: vi
    .fn()
    .mockResolvedValue({ files: [], signature: "empty" }),
  getProjectWorktreeCommitHistory: vi.fn().mockResolvedValue({
    commits: [],
    isWorktree: false,
    baseBranch: null,
    hasMore: false,
    signature: "empty",
  }),
  getProjectWorktreeFileTree: vi
    .fn()
    .mockResolvedValue({ nodes: [], signature: "empty" }),
  listCodeWorkspaceRoots: vi.fn().mockResolvedValue({ roots: [] }),
  readProjectWorktreeDiff: (...args: unknown[]) => readDiffMock(...args),
  readProjectWorktreeFile: (...args: unknown[]) => readFileMock(...args),
}));

const wrapper = ({ children }: { children: ReactNode }) => (
  <I18nProvider fixedLocale="zh">{children}</I18nProvider>
);

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const makeFileContent = (filePath: string): WorkspaceFileContent => ({
  filePath,
  language: "typescript",
  content: "export const heavy = 'payload';",
  modifiedAt: 100,
  sizeBytes: 31,
  isBinary: false,
  isTooLarge: false,
  previewKind: null,
  previewBytesBase64: "YWJj",
});

const makeDiffContent = (filePath: string): WorkspaceDiffContent => ({
  filePath,
  oldPath: null,
  kind: "modified",
  language: "typescript",
  originalContent: "const a = 1;",
  modifiedContent: "const a = 2;",
  isBinary: false,
  isTooLarge: false,
  previewKind: null,
  originalPreviewBytesBase64: "",
  modifiedPreviewBytesBase64: "",
});

const makeChangedFile = (filePath: string): WorkspaceChangedFile => ({
  fileName: filePath.split("/").pop() ?? filePath,
  filePath,
  oldPath: null,
  status: "M",
  kind: "modified",
  additions: 1,
  deletions: 0,
  isBinary: false,
  contentHash: "h1",
  metadataSignature: "s1",
});

const makeCommitFile = (filePath: string): WorkspaceCommitChangedFile => ({
  fileName: filePath.split("/").pop() ?? filePath,
  filePath,
  oldPath: null,
  status: "M",
  kind: "modified",
});

const makeMultiTab = (
  commitHash: string,
  filePath: string | null,
  opts: {
    diff?: WorkspaceDiffContent | null;
    isLoading?: boolean;
    errorMessage?: string | null;
    needsRehydrate?: boolean;
    mode?: "details" | "summary";
    label?: string;
  } = {},
): SessionWorkspaceMultiDiffChangeTab => ({
  mode: "multi",
  label: opts.label ?? `${commitHash} feat`,
  commitHash,
  ...(opts.needsRehydrate ? { needsRehydrate: true } : {}),
  multiDiff: {
    commitHash,
    mode: opts.mode ?? "details",
    files: filePath
      ? [
          {
            fileName: filePath.split("/").pop() ?? filePath,
            filePath,
            status: "M",
            kind: "modified",
            diff: opts.diff ?? null,
            isLoading: opts.isLoading ?? false,
            errorMessage: opts.errorMessage ?? null,
          },
        ]
      : [],
  },
});

const mountCache = (sessionId: number | null, isWorkspaceVisible = true) =>
  renderHook(
    ({ sid, visible }: { sid: number | null; visible: boolean }) =>
      useSessionWorkspaceCache({
        projectId: 1,
        sessionId: sid,
        isSidePanelOpen: false,
        isWorkspaceVisible: visible,
      }),
    { wrapper, initialProps: { sid: sessionId, visible: isWorkspaceVisible } },
  );

describe("trimHeavySessionWorkspacePayloads", () => {
  it("释放 fileTab.content 或进行中加载态并标记 needsRehydrate 且保留元信息", () => {
    const withContent = {
      ...defaultWorkspaceCache(1),
      activeWorkspaceTab: "file" as const,
      fileTreeOpenFolders: { src: true },
      fileTab: {
        fileName: "a.ts",
        filePath: "src/a.ts",
        content: makeFileContent("src/a.ts"),
        isLoading: false,
        errorMessage: null,
      },
    };
    const res1 = trimHeavySessionWorkspacePayloads(withContent);
    expect(res1.trimmedMultiDiff).toBe(false);
    expect(res1.cache).not.toBe(withContent);
    expect(res1.cache.fileTab).toEqual({
      fileName: "a.ts",
      filePath: "src/a.ts",
      content: null,
      isLoading: false,
      errorMessage: null,
      needsRehydrate: true,
    });
    expect(res1.cache.fileTreeOpenFolders).toEqual({ src: true });

    const loadingOnly = {
      ...defaultWorkspaceCache(1),
      fileTab: {
        fileName: "b.ts",
        filePath: "src/b.ts",
        content: null,
        isLoading: true,
        errorMessage: null,
      },
    };
    expect(
      trimHeavySessionWorkspacePayloads(loadingOnly).cache.fileTab,
    ).toEqual({
      fileName: "b.ts",
      filePath: "src/b.ts",
      content: null,
      isLoading: false,
      errorMessage: null,
      needsRehydrate: true,
    });
  });

  it("释放单文件 changeTab.diff 或加载态并标记 needsRehydrate 且保留 commitHash", () => {
    const change = makeCommitFile("src/b.ts");
    const res1 = trimHeavySessionWorkspacePayloads({
      ...defaultWorkspaceCache(1),
      changeTab: {
        mode: "file",
        fileName: "b.ts",
        filePath: "src/b.ts",
        change,
        commitHash: "abc1234",
        diff: makeDiffContent("src/b.ts"),
        isLoading: false,
        errorMessage: null,
      },
    });
    expect(res1.trimmedMultiDiff).toBe(false);
    expect(res1.cache.changeTab).toEqual({
      mode: "file",
      fileName: "b.ts",
      filePath: "src/b.ts",
      change,
      commitHash: "abc1234",
      diff: null,
      isLoading: false,
      errorMessage: null,
      needsRehydrate: true,
    });

    const res2 = trimHeavySessionWorkspacePayloads({
      ...defaultWorkspaceCache(1),
      changeTab: {
        mode: "file",
        fileName: "u.ts",
        filePath: "src/u.ts",
        change: makeChangedFile("src/u.ts"),
        commitHash: null,
        diff: null,
        isLoading: true,
        errorMessage: null,
      },
    });
    expect(res2.cache.changeTab).toMatchObject({
      diff: null,
      isLoading: false,
      needsRehydrate: true,
    });
  });

  it("释放多文件 diff 或加载态并返回 trimmedMultiDiff=true，无载荷返回原引用", () => {
    const withDiff = {
      ...defaultWorkspaceCache(1),
      changeTab: makeMultiTab("abc1234", "src/one.ts", {
        diff: makeDiffContent("src/one.ts"),
        errorMessage: "old error",
      }),
    };
    const res1 = trimHeavySessionWorkspacePayloads(withDiff);
    expect(res1.trimmedMultiDiff).toBe(true);
    expect(res1.cache.changeTab).toEqual(
      makeMultiTab("abc1234", "src/one.ts", { needsRehydrate: true }),
    );

    const loadingOnly = {
      ...defaultWorkspaceCache(1),
      changeTab: makeMultiTab("def5678", "src/two.ts", { isLoading: true }),
    };
    const res2 = trimHeavySessionWorkspacePayloads(loadingOnly);
    expect(res2.trimmedMultiDiff).toBe(true);
    expect(res2.cache.changeTab).toMatchObject({ needsRehydrate: true });

    const empty = defaultWorkspaceCache(1);
    expect(trimHeavySessionWorkspacePayloads(empty)).toEqual({
      cache: empty,
      trimmedMultiDiff: false,
    });
    expect(trimHeavySessionWorkspacePayloads(empty).cache).toBe(empty);

    const idle = {
      ...defaultWorkspaceCache(1),
      fileTab: {
        fileName: "a.ts",
        filePath: "src/a.ts",
        content: null,
        isLoading: false,
        errorMessage: "err",
        needsRehydrate: true,
      },
      changeTab: makeMultiTab("abc1234", "src/one.ts", {
        needsRehydrate: true,
      }),
    };
    expect(trimHeavySessionWorkspacePayloads(idle).cache).toBe(idle);

    const idleSingle = {
      ...defaultWorkspaceCache(1),
      changeTab: {
        mode: "file" as const,
        fileName: "s.ts",
        filePath: "src/s.ts",
        change: makeChangedFile("src/s.ts"),
        diff: null,
        isLoading: false,
        errorMessage: null,
      },
    };
    expect(trimHeavySessionWorkspacePayloads(idleSingle).cache).toBe(
      idleSingle,
    );
  });
});

describe("trimInactiveSessionWorkspacePayloads & syncProtectedSessionWorkspaceIds", () => {
  beforeEach(() => clearSessionWorkspaceCacheForTest());

  it("跳过 activeSessionId，保留 20 条轻量元信息，仅 trimmedMultiDiff 递增代际", () => {
    for (let id = 1; id <= 20; id += 1) {
      writeSessionWorkspaceCache(
        id,
        {
          ...defaultWorkspaceCache(1),
          activeWorkspaceTab: "file",
          openSubagentIds: [`sub-${id}`],
          fileTreeOpenFolders: { [`dir-${id}`]: true },
          fileTab: {
            fileName: `f${id}.ts`,
            filePath: `src/f${id}.ts`,
            content: makeFileContent(`src/f${id}.ts`),
            isLoading: false,
            errorMessage: null,
          },
        },
        1,
      );
    }
    expect(trimInactiveSessionWorkspacePayloads(20)).toBe(19);
    expect(trimInactiveSessionWorkspacePayloads(20)).toBe(0);
    expect(getSessionWorkspaceCache(20).fileTab?.content).not.toBeNull();

    const inactive = getSessionWorkspaceCache(1);
    expect(inactive.fileTab?.content).toBeNull();
    expect(inactive.fileTab?.needsRehydrate).toBe(true);
    expect(inactive.openSubagentIds).toEqual(["sub-1"]);
    expect(inactive.fileTreeOpenFolders).toEqual({ "dir-1": true });

    clearSessionWorkspaceCacheForTest();
    writeSessionWorkspaceCache(
      1,
      {
        ...defaultWorkspaceCache(1),
        changeTab: makeMultiTab("deadbeef", "src/x.ts", {
          diff: makeDiffContent("src/x.ts"),
        }),
      },
      1,
    );
    writeSessionWorkspaceCache(
      3,
      {
        ...defaultWorkspaceCache(1),
        fileTab: {
          fileName: "s.ts",
          filePath: "src/s.ts",
          content: makeFileContent("src/s.ts"),
          isLoading: false,
          errorMessage: null,
        },
      },
      1,
    );
    const prevMultiGen = bumpMultiDiffGeneration(1);
    const prevFileGen = bumpMultiDiffGeneration(3);
    syncProtectedSessionWorkspaceIds(2, [1, 2, 3]);
    expect(isCurrentMultiDiffGeneration(1, prevMultiGen)).toBe(false);
    expect(isCurrentMultiDiffGeneration(3, prevFileGen)).toBe(true);

    const genAfterTrim = bumpMultiDiffGeneration(1);
    syncProtectedSessionWorkspaceIds(2, [1, 2, 3]);
    expect(isCurrentMultiDiffGeneration(1, genAfterTrim)).toBe(true);
  });
});

describe("useSessionWorkspaceCache rehydrate on return", () => {
  beforeEach(() => {
    clearSessionWorkspaceCacheForTest();
    readFileMock.mockReset();
    readDiffMock.mockReset();
    statFileMock.mockReset();
    statFileMock.mockResolvedValue({
      filePath: "src/rehydrate.ts",
      sizeBytes: 31,
      modifiedAt: 100,
    });
  });

  it("file Tab 门控、成功重读、失败写 errorMessage、在途再裁剪丢弃旧响应", async () => {
    const fileRes = makeFileContent("src/rehydrate.ts");
    const failDefer = createDeferred<WorkspaceFileContent>();
    const staleResolve = createDeferred<WorkspaceFileContent>();
    const staleReject = createDeferred<WorkspaceFileContent>();
    readFileMock
      .mockResolvedValueOnce(fileRes)
      .mockReturnValueOnce(failDefer.promise)
      .mockReturnValueOnce(staleResolve.promise)
      .mockReturnValueOnce(staleReject.promise);

    const seedFile = (
      id: number,
      path: string,
      opts: { tab?: "file" | "changes"; isLoading?: boolean } = {},
    ) =>
      writeSessionWorkspaceCache(
        id,
        {
          ...defaultWorkspaceCache(1),
          activeWorkspaceTab: opts.tab ?? "file",
          fileTab: {
            fileName: path,
            filePath: path,
            content: null,
            isLoading: opts.isLoading ?? false,
            errorMessage: null,
            needsRehydrate: true,
          },
        },
        1,
      );

    seedFile(10, "src/rehydrate.ts");
    const h10 = mountCache(10, false);
    expect(readFileMock).not.toHaveBeenCalled();
    h10.rerender({ sid: null, visible: true });
    expect(readFileMock).not.toHaveBeenCalled();
    h10.rerender({ sid: 10, visible: true });
    await flush();
    expect(h10.result.current.fileTab?.content).toEqual(fileRes);
    expect(h10.result.current.fileTab?.needsRehydrate).toBeUndefined();
    h10.unmount();

    seedFile(11, "src/a.ts", { tab: "changes" });
    seedFile(12, "src/b.ts", { isLoading: true });
    statFileMock.mockClear();
    const h11 = mountCache(11);
    const h12 = mountCache(12);
    await flush();
    expect(readFileMock).toHaveBeenCalledTimes(1);
    // needsRehydrate=true 时禁止触发 active file 轮询 stat
    expect(statFileMock).not.toHaveBeenCalled();
    h11.unmount();
    h12.unmount();

    seedFile(13, "src/fail.ts");
    const h13 = mountCache(13);
    failDefer.reject({ code: "WORKSPACE_FILE_FAILED", message: "read err" });
    await flush();
    expect(getSessionWorkspaceCache(13).fileTab?.errorMessage).not.toBeNull();
    h13.unmount();

    seedFile(14, "src/race.ts");
    const h14 = mountCache(14);
    h14.unmount();
    syncProtectedSessionWorkspaceIds(999, []);
    staleResolve.resolve(makeFileContent("src/race.ts"));
    await flush();
    expect(getSessionWorkspaceCache(14).fileTab?.content).toBeNull();
    expect(getSessionWorkspaceCache(14).fileTab?.needsRehydrate).toBe(true);

    seedFile(15, "src/race2.ts");
    const h15 = mountCache(15);
    h15.unmount();
    syncProtectedSessionWorkspaceIds(999, []);
    staleReject.reject(new Error("late boom"));
    await flush();
    expect(getSessionWorkspaceCache(15).fileTab?.errorMessage).toBeNull();
    expect(getSessionWorkspaceCache(15).fileTab?.needsRehydrate).toBe(true);

    // 独立隔离 isFileTargetActive 三个子条件：换路径 / isLoading=false / needsRehydrate=true
    const raceCases: Array<{
      id: number;
      mutate: () => void;
    }> = [
      {
        id: 16,
        mutate: () => {
          const prev = getSessionWorkspaceCache(16).fileTab;
          if (!prev) return;
          writeSessionWorkspaceCache(
            16,
            {
              ...getSessionWorkspaceCache(16),
              fileTab: { ...prev, filePath: "src/other.ts", isLoading: true },
            },
            1,
          );
        },
      },
      {
        id: 17,
        mutate: () => {
          const prev = getSessionWorkspaceCache(17).fileTab;
          if (!prev) return;
          writeSessionWorkspaceCache(
            17,
            {
              ...getSessionWorkspaceCache(17),
              fileTab: { ...prev, isLoading: false, needsRehydrate: undefined },
            },
            1,
          );
        },
      },
      {
        id: 18,
        mutate: () => {
          const prev = getSessionWorkspaceCache(18).fileTab;
          if (!prev) return;
          writeSessionWorkspaceCache(
            18,
            {
              ...getSessionWorkspaceCache(18),
              fileTab: { ...prev, isLoading: true, needsRehydrate: true },
            },
            1,
          );
        },
      },
    ];
    for (const item of raceCases) {
      const deferred = createDeferred<WorkspaceFileContent>();
      readFileMock.mockReturnValueOnce(deferred.promise);
      seedFile(item.id, "src/target.ts");
      const h = mountCache(item.id);
      h.unmount();
      item.mutate();
      deferred.resolve(makeFileContent("src/target.ts"));
      await flush();
      expect(getSessionWorkspaceCache(item.id).fileTab?.content).toBeNull();
    }
  });

  it("changes Tab 单文件未提交/提交与多文件重读、失败、空文件及竞态保护", async () => {
    const diffRes = makeDiffContent("src/u.ts");
    const commitDiffRes = makeDiffContent("src/c.ts");
    const failDiff = createDeferred<WorkspaceDiffContent>();
    const staleDiff = createDeferred<WorkspaceDiffContent>();
    const staleFail = createDeferred<WorkspaceDiffContent>();
    const multiRes = makeDiffContent("src/m.ts");
    const staleBatch = createDeferred<WorkspaceDiffContent>();
    readDiffMock
      .mockResolvedValueOnce(diffRes)
      .mockResolvedValueOnce(commitDiffRes)
      .mockReturnValueOnce(failDiff.promise)
      .mockReturnValueOnce(staleDiff.promise)
      .mockReturnValueOnce(staleFail.promise);

    const seedSingle = (
      id: number,
      path: string,
      opts: {
        commitHash?: string;
        tab?: "changes" | "session";
        isLoading?: boolean;
      } = {},
    ) =>
      writeSessionWorkspaceCache(
        id,
        {
          ...defaultWorkspaceCache(1),
          activeWorkspaceTab: opts.tab ?? "changes",
          changeTab: {
            mode: "file",
            fileName: path,
            filePath: path,
            change: opts.commitHash
              ? makeCommitFile(path)
              : makeChangedFile(path),
            ...(opts.commitHash ? { commitHash: opts.commitHash } : {}),
            diff: null,
            isLoading: opts.isLoading ?? false,
            errorMessage: null,
            needsRehydrate: true,
          },
        },
        1,
      );

    seedSingle(21, "src/u.ts");
    seedSingle(22, "src/c.ts", { commitHash: "abc1234" });
    const h21 = mountCache(21);
    const h22 = mountCache(22);
    await flush();
    expect(readDiffMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 21,
      filePath: "src/u.ts",
    });
    expect(readDiffMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 22,
      filePath: "src/c.ts",
      commitHash: "abc1234",
    });
    expect(
      getSessionWorkspaceCache(21).changeTab?.needsRehydrate,
    ).toBeUndefined();
    expect(
      getSessionWorkspaceCache(22).changeTab?.needsRehydrate,
    ).toBeUndefined();
    h21.unmount();
    h22.unmount();

    seedSingle(24, "src/f.ts");
    const h24 = mountCache(24);
    failDiff.reject({ code: "WORKSPACE_DIFF_FAILED", message: "diff err" });
    await flush();
    const failedTab = getSessionWorkspaceCache(24).changeTab;
    expect(failedTab?.mode).toBe("file");
    if (failedTab?.mode === "file") {
      expect(failedTab.errorMessage).not.toBeNull();
    }
    h24.unmount();

    seedSingle(25, "src/r1.ts");
    const h25 = mountCache(25);
    h25.unmount();
    syncProtectedSessionWorkspaceIds(999, []);
    staleDiff.resolve(makeDiffContent("src/r1.ts"));
    await flush();
    expect(getSessionWorkspaceCache(25).changeTab?.needsRehydrate).toBe(true);

    seedSingle(26, "src/r2.ts");
    const h26 = mountCache(26);
    h26.unmount();
    syncProtectedSessionWorkspaceIds(999, []);
    staleFail.reject(new Error("late diff fail"));
    await flush();
    expect(getSessionWorkspaceCache(26).changeTab?.needsRehydrate).toBe(true);

    seedSingle(27, "src/l.ts", { isLoading: true });
    seedSingle(28, "src/bg.ts", { tab: "session" });
    statFileMock.mockClear();
    const h27 = mountCache(27);
    const h28 = mountCache(28);
    await flush();
    expect(readDiffMock).toHaveBeenCalledTimes(5);
    // needsRehydrate=true 时禁止触发未提交单文件变更轮询 stat
    expect(statFileMock).not.toHaveBeenCalled();
    h27.unmount();
    h28.unmount();

    // 独立隔离 isSingleChangeTargetActive 五个子条件
    const singleRaceCases: Array<{
      id: number;
      mutate: () => void;
      assert: () => void;
    }> = [
      {
        id: 41,
        mutate: () =>
          writeSessionWorkspaceCache(
            41,
            {
              ...getSessionWorkspaceCache(41),
              changeTab: makeMultiTab("abc", "src/x.ts"),
            },
            1,
          ),
        assert: () =>
          expect(getSessionWorkspaceCache(41).changeTab?.mode).toBe("multi"),
      },
      {
        id: 42,
        mutate: () => {
          const prev = getSessionWorkspaceCache(42).changeTab;
          if (prev?.mode !== "file") return;
          writeSessionWorkspaceCache(
            42,
            {
              ...getSessionWorkspaceCache(42),
              changeTab: { ...prev, filePath: "src/other.ts", isLoading: true },
            },
            1,
          );
        },
        assert: () => {
          const tab = getSessionWorkspaceCache(42).changeTab;
          expect(tab?.mode === "file" ? tab.diff : undefined).toBeNull();
        },
      },
      {
        id: 43,
        mutate: () => {
          const prev = getSessionWorkspaceCache(43).changeTab;
          if (prev?.mode !== "file") return;
          writeSessionWorkspaceCache(
            43,
            {
              ...getSessionWorkspaceCache(43),
              changeTab: { ...prev, commitHash: "otherhash", isLoading: true },
            },
            1,
          );
        },
        assert: () => {
          const tab = getSessionWorkspaceCache(43).changeTab;
          expect(tab?.mode === "file" ? tab.diff : undefined).toBeNull();
        },
      },
      {
        id: 44,
        mutate: () => {
          const prev = getSessionWorkspaceCache(44).changeTab;
          if (prev?.mode !== "file") return;
          writeSessionWorkspaceCache(
            44,
            {
              ...getSessionWorkspaceCache(44),
              changeTab: {
                ...prev,
                isLoading: false,
                needsRehydrate: undefined,
              },
            },
            1,
          );
        },
        assert: () => {
          const tab = getSessionWorkspaceCache(44).changeTab;
          expect(tab?.mode === "file" ? tab.diff : undefined).toBeNull();
        },
      },
      {
        id: 45,
        mutate: () => {
          const prev = getSessionWorkspaceCache(45).changeTab;
          if (prev?.mode !== "file") return;
          writeSessionWorkspaceCache(
            45,
            {
              ...getSessionWorkspaceCache(45),
              changeTab: {
                ...prev,
                isLoading: true,
                needsRehydrate: true,
              },
            },
            1,
          );
        },
        assert: () => {
          const tab = getSessionWorkspaceCache(45).changeTab;
          expect(tab?.mode === "file" ? tab.diff : undefined).toBeNull();
        },
      },
      {
        id: 46,
        mutate: () =>
          writeSessionWorkspaceCache(
            46,
            {
              ...getSessionWorkspaceCache(46),
              changeTab: null,
            },
            1,
          ),
        assert: () => expect(getSessionWorkspaceCache(46).changeTab).toBeNull(),
      },
    ];
    for (const item of singleRaceCases) {
      const deferred = createDeferred<WorkspaceDiffContent>();
      readDiffMock.mockReturnValueOnce(deferred.promise);
      seedSingle(item.id, "src/target.ts");
      const h = mountCache(item.id);
      h.unmount();
      item.mutate();
      deferred.resolve(makeDiffContent("src/target.ts"));
      await flush();
      item.assert();
    }

    writeSessionWorkspaceCache(
      31,
      {
        ...defaultWorkspaceCache(1),
        activeWorkspaceTab: "changes",
        changeTab: makeMultiTab("def5678", "src/m.ts", {
          needsRehydrate: true,
          mode: "summary",
          label: "def5678 摘要 feat",
        }),
      },
      1,
    );
    readDiffMock.mockReset();
    readDiffMock
      .mockResolvedValueOnce(multiRes)
      .mockReturnValueOnce(staleBatch.promise);
    const h31 = mountCache(31);
    await flush();
    const multiCache = getSessionWorkspaceCache(31).changeTab;
    expect(multiCache?.needsRehydrate).toBeUndefined();
    if (multiCache?.mode === "multi") {
      expect(multiCache.label).toBe("def5678 摘要 feat");
      expect(multiCache.multiDiff.mode).toBe("summary");
      expect(multiCache.multiDiff.files[0].diff).toEqual(multiRes);
    }
    h31.unmount();

    writeSessionWorkspaceCache(
      32,
      {
        ...defaultWorkspaceCache(1),
        activeWorkspaceTab: "changes",
        changeTab: makeMultiTab("0000000", null, { needsRehydrate: true }),
      },
      1,
    );
    const h32 = mountCache(32);
    await flush();
    expect(readDiffMock).toHaveBeenCalledTimes(1);
    h32.unmount();

    writeSessionWorkspaceCache(
      33,
      {
        ...defaultWorkspaceCache(1),
        activeWorkspaceTab: "changes",
        changeTab: makeMultiTab("1111111", "src/late.ts", {
          needsRehydrate: true,
        }),
      },
      1,
    );
    const h33 = mountCache(33);
    h33.unmount();
    syncProtectedSessionWorkspaceIds(999, []);
    staleBatch.resolve(makeDiffContent("src/late.ts"));
    await flush();
    const staleMulti = getSessionWorkspaceCache(33).changeTab;
    expect(staleMulti?.needsRehydrate).toBe(true);
    if (staleMulti?.mode === "multi") {
      expect(staleMulti.multiDiff.files[0].diff).toBeNull();
    }
  });
});
