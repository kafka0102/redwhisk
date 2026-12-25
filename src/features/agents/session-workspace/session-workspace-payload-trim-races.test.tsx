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
  useProtectedSessionWorkspaceIds,
  writeSessionWorkspaceCache,
} from "./session-workspace-cache-store";
import type { SessionWorkspaceCache } from "./session-workspace-cache-types";
import { openWorkspaceChangePathTab } from "./session-workspace-change-path-tab";
import type {
  WorkspaceChangedFile,
  WorkspaceCommitChangedFile,
  WorkspaceDiffContent,
  WorkspaceFileContent,
} from "./session-workspace-commands";
import { openWorkspaceFileTab } from "./session-workspace-file-tab";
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

vi.mock("../../../shared/workspace/workspace-commands", () => ({
  statProjectWorktreeFile: vi.fn().mockResolvedValue({
    filePath: "src/a.ts",
    sizeBytes: 31,
    modifiedAt: 100,
  }),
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
  filePath: string,
  diff: WorkspaceDiffContent | null = null,
): SessionWorkspaceMultiDiffChangeTab => ({
  mode: "multi",
  label: `${commitHash} feat`,
  commitHash,
  multiDiff: {
    commitHash,
    mode: "details",
    files: [
      {
        fileName: filePath.split("/").pop() ?? filePath,
        filePath,
        status: "M",
        kind: "modified",
        diff,
        isLoading: false,
        errorMessage: null,
      },
    ],
  },
});

const storeUpdater = (
  targetSessionId: number,
  updater: (cache: SessionWorkspaceCache) => SessionWorkspaceCache,
) => {
  const prev = getSessionWorkspaceCache(targetSessionId, 1);
  writeSessionWorkspaceCache(targetSessionId, updater(prev), 1);
};

const mountCache = (sessionId: number) =>
  renderHook(
    ({ sid }: { sid: number }) =>
      useSessionWorkspaceCache({
        projectId: 1,
        sessionId: sid,
        isSidePanelOpen: false,
        isWorkspaceVisible: true,
      }),
    { wrapper, initialProps: { sid: sessionId } },
  );

type StaleSlotState = {
  label: string;
  isLoading: boolean;
  needsRehydrate: true | undefined;
};

const STALE_SLOT_STATES: readonly StaleSlotState[] = [
  { label: "已裁剪态(false/true)", isLoading: false, needsRehydrate: true },
  {
    label: "仅 isLoading=false",
    isLoading: false,
    needsRehydrate: undefined,
  },
  { label: "仅 needsRehydrate=true", isLoading: true, needsRehydrate: true },
];

describe("useProtectedSessionWorkspaceIds cleanup 隔离", () => {
  beforeEach(() => {
    clearSessionWorkspaceCacheForTest();
  });

  it("activeSessionId 不变且 cachedSessionIds 引用变化时不裁剪活跃会话也不递增代际", () => {
    writeSessionWorkspaceCache(
      10,
      {
        ...defaultWorkspaceCache(1),
        fileTab: {
          fileName: "a.ts",
          filePath: "src/a.ts",
          content: makeFileContent("src/a.ts"),
          isLoading: false,
          errorMessage: null,
        },
        changeTab: {
          mode: "file",
          fileName: "a.ts",
          filePath: "src/a.ts",
          change: makeChangedFile("src/a.ts"),
          commitHash: null,
          diff: makeDiffContent("src/a.ts"),
          isLoading: false,
          errorMessage: null,
        },
      },
      1,
    );

    const singleHook = renderHook(
      ({ activeId, ids }: { activeId: number | null; ids: number[] }) =>
        useProtectedSessionWorkspaceIds(activeId, ids),
      { initialProps: { activeId: 10, ids: [10] } },
    );

    singleHook.rerender({ activeId: 10, ids: [10] });
    const singleAfter = getSessionWorkspaceCache(10);
    expect(singleAfter.fileTab?.content).not.toBeNull();
    expect(singleAfter.fileTab?.needsRehydrate).toBeUndefined();
    expect(
      singleAfter.changeTab?.mode === "file"
        ? singleAfter.changeTab.diff
        : null,
    ).not.toBeNull();
    expect(singleAfter.changeTab?.needsRehydrate).toBeUndefined();
    singleHook.unmount();

    writeSessionWorkspaceCache(
      11,
      {
        ...defaultWorkspaceCache(1),
        fileTab: {
          fileName: "m.ts",
          filePath: "src/m.ts",
          content: makeFileContent("src/m.ts"),
          isLoading: false,
          errorMessage: null,
        },
        changeTab: makeMultiTab(
          "abc1234",
          "src/m.ts",
          makeDiffContent("src/m.ts"),
        ),
      },
      1,
    );
    const prevMultiGen = bumpMultiDiffGeneration(11);

    const multiHook = renderHook(
      ({ activeId, ids }: { activeId: number | null; ids: number[] }) =>
        useProtectedSessionWorkspaceIds(activeId, ids),
      { initialProps: { activeId: 11, ids: [11] } },
    );
    multiHook.rerender({ activeId: 11, ids: [11] });

    const multiAfter = getSessionWorkspaceCache(11);
    expect(multiAfter.fileTab?.content).not.toBeNull();
    expect(
      multiAfter.changeTab?.mode === "multi"
        ? multiAfter.changeTab.multiDiff.files[0].diff
        : null,
    ).not.toBeNull();
    expect(multiAfter.changeTab?.needsRehydrate).toBeUndefined();
    expect(isCurrentMultiDiffGeneration(11, prevMultiGen)).toBe(true);
    multiHook.unmount();
  });

  it("从 A 切换至已预加载重正文/diff 的 B 时裁剪 A 但不裁剪 B", () => {
    writeSessionWorkspaceCache(
      20,
      {
        ...defaultWorkspaceCache(1),
        fileTab: {
          fileName: "a.ts",
          filePath: "src/a.ts",
          content: makeFileContent("src/a.ts"),
          isLoading: false,
          errorMessage: null,
        },
        changeTab: {
          mode: "file",
          fileName: "a.ts",
          filePath: "src/a.ts",
          change: makeChangedFile("src/a.ts"),
          commitHash: null,
          diff: makeDiffContent("src/a.ts"),
          isLoading: false,
          errorMessage: null,
        },
      },
      1,
    );
    writeSessionWorkspaceCache(
      21,
      {
        ...defaultWorkspaceCache(1),
        fileTab: {
          fileName: "b.ts",
          filePath: "src/b.ts",
          content: makeFileContent("src/b.ts"),
          isLoading: false,
          errorMessage: null,
        },
        changeTab: makeMultiTab(
          "def5678",
          "src/b.ts",
          makeDiffContent("src/b.ts"),
        ),
      },
      1,
    );
    const prevGenB = bumpMultiDiffGeneration(21);

    const hook = renderHook(
      ({ activeId, ids }: { activeId: number; ids: number[] }) =>
        useProtectedSessionWorkspaceIds(activeId, ids),
      { initialProps: { activeId: 20, ids: [20, 21] } },
    );

    // 切到已预加载的 B 前先将 B 的重正文回写，模拟保活切换目标刚预加载完成
    writeSessionWorkspaceCache(
      21,
      {
        ...getSessionWorkspaceCache(21),
        fileTab: {
          fileName: "b.ts",
          filePath: "src/b.ts",
          content: makeFileContent("src/b.ts"),
          isLoading: false,
          errorMessage: null,
        },
        changeTab: makeMultiTab(
          "def5678",
          "src/b.ts",
          makeDiffContent("src/b.ts"),
        ),
      },
      1,
    );
    const genBBeforeSwitch = bumpMultiDiffGeneration(21);
    expect(genBBeforeSwitch).toBeGreaterThan(prevGenB);

    hook.rerender({ activeId: 21, ids: [20, 21] });

    const cacheA = getSessionWorkspaceCache(20);
    expect(cacheA.fileTab?.content).toBeNull();
    expect(cacheA.fileTab?.needsRehydrate).toBe(true);
    expect(
      cacheA.changeTab?.mode === "file" ? cacheA.changeTab.diff : undefined,
    ).toBeNull();
    expect(cacheA.changeTab?.needsRehydrate).toBe(true);

    const cacheB = getSessionWorkspaceCache(21);
    expect(cacheB.fileTab?.content).not.toBeNull();
    expect(cacheB.fileTab?.needsRehydrate).toBeUndefined();
    expect(
      cacheB.changeTab?.mode === "multi"
        ? cacheB.changeTab.multiDiff.files[0].diff
        : null,
    ).not.toBeNull();
    expect(cacheB.changeTab?.needsRehydrate).toBeUndefined();
    expect(isCurrentMultiDiffGeneration(21, genBBeforeSwitch)).toBe(true);
    hook.unmount();
  });
});

describe("既有打开路径异步写回 isLoading && !needsRehydrate 守卫", () => {
  beforeEach(() => {
    clearSessionWorkspaceCacheForTest();
    readFileMock.mockReset();
    readDiffMock.mockReset();
  });

  describe("openChange", () => {
    it.each(STALE_SLOT_STATES)(
      "在途变更为 $label 后 resolve/reject 均丢弃",
      async ({ isLoading, needsRehydrate }) => {
        const resolveDeferred = createDeferred<WorkspaceDiffContent>();
        readDiffMock.mockReturnValueOnce(resolveDeferred.promise);
        const h1 = mountCache(101);
        act(() => {
          void h1.result.current.openChange(makeChangedFile("src/open.ts"));
        });
        h1.unmount();
        const prev1 = getSessionWorkspaceCache(101).changeTab;
        if (prev1?.mode !== "file") throw new Error("expected file changeTab");
        writeSessionWorkspaceCache(
          101,
          {
            ...getSessionWorkspaceCache(101),
            changeTab: { ...prev1, isLoading, needsRehydrate },
          },
          1,
        );
        resolveDeferred.resolve(makeDiffContent("src/open.ts"));
        await flush();
        const afterResolve = getSessionWorkspaceCache(101).changeTab;
        expect(
          afterResolve?.mode === "file" ? afterResolve.diff : undefined,
        ).toBeNull();
        expect(afterResolve?.needsRehydrate).toBe(needsRehydrate);

        const rejectDeferred = createDeferred<WorkspaceDiffContent>();
        readDiffMock.mockReturnValueOnce(rejectDeferred.promise);
        const h2 = mountCache(102);
        act(() => {
          void h2.result.current.openChange(makeChangedFile("src/open.ts"));
        });
        h2.unmount();
        const prev2 = getSessionWorkspaceCache(102).changeTab;
        if (prev2?.mode !== "file") throw new Error("expected file changeTab");
        writeSessionWorkspaceCache(
          102,
          {
            ...getSessionWorkspaceCache(102),
            changeTab: { ...prev2, isLoading, needsRehydrate },
          },
          1,
        );
        rejectDeferred.reject(new Error("late boom"));
        await flush();
        const afterReject = getSessionWorkspaceCache(102).changeTab;
        expect(
          afterReject?.mode === "file" ? afterReject.errorMessage : undefined,
        ).toBeNull();
        expect(afterReject?.needsRehydrate).toBe(needsRehydrate);
      },
    );
  });

  describe("openCommittedChange", () => {
    it.each(STALE_SLOT_STATES)(
      "在途变更为 $label 后 resolve/reject 均丢弃",
      async ({ isLoading, needsRehydrate }) => {
        const resolveDeferred = createDeferred<WorkspaceDiffContent>();
        readDiffMock.mockReturnValueOnce(resolveDeferred.promise);
        const h1 = mountCache(111);
        act(() => {
          void h1.result.current.openCommittedChange(
            "abc1234",
            makeCommitFile("src/committed.ts"),
          );
        });
        h1.unmount();
        const prev1 = getSessionWorkspaceCache(111).changeTab;
        if (prev1?.mode !== "file") throw new Error("expected file changeTab");
        writeSessionWorkspaceCache(
          111,
          {
            ...getSessionWorkspaceCache(111),
            changeTab: { ...prev1, isLoading, needsRehydrate },
          },
          1,
        );
        resolveDeferred.resolve(makeDiffContent("src/committed.ts"));
        await flush();
        const afterResolve = getSessionWorkspaceCache(111).changeTab;
        expect(
          afterResolve?.mode === "file" ? afterResolve.diff : undefined,
        ).toBeNull();
        expect(afterResolve?.needsRehydrate).toBe(needsRehydrate);

        const rejectDeferred = createDeferred<WorkspaceDiffContent>();
        readDiffMock.mockReturnValueOnce(rejectDeferred.promise);
        const h2 = mountCache(112);
        act(() => {
          void h2.result.current.openCommittedChange(
            "abc1234",
            makeCommitFile("src/committed.ts"),
          );
        });
        h2.unmount();
        const prev2 = getSessionWorkspaceCache(112).changeTab;
        if (prev2?.mode !== "file") throw new Error("expected file changeTab");
        writeSessionWorkspaceCache(
          112,
          {
            ...getSessionWorkspaceCache(112),
            changeTab: { ...prev2, isLoading, needsRehydrate },
          },
          1,
        );
        rejectDeferred.reject(new Error("late boom"));
        await flush();
        const afterReject = getSessionWorkspaceCache(112).changeTab;
        expect(
          afterReject?.mode === "file" ? afterReject.errorMessage : undefined,
        ).toBeNull();
        expect(afterReject?.needsRehydrate).toBe(needsRehydrate);
      },
    );
  });

  describe("openWorkspaceFileTab", () => {
    it.each(STALE_SLOT_STATES)(
      "在途变更为 $label 后 resolve/reject 均丢弃",
      async ({ isLoading, needsRehydrate }) => {
        const resolveDeferred = createDeferred<WorkspaceFileContent>();
        readFileMock.mockReturnValueOnce(resolveDeferred.promise);
        const p1 = openWorkspaceFileTab({
          projectId: 1,
          sessionId: 121,
          filePath: "src/file.ts",
          updateSessionCache: storeUpdater,
          translateError: () => "err",
        });
        const prev1 = getSessionWorkspaceCache(121).fileTab;
        if (!prev1) throw new Error("expected fileTab");
        writeSessionWorkspaceCache(
          121,
          {
            ...getSessionWorkspaceCache(121),
            fileTab: { ...prev1, isLoading, needsRehydrate },
          },
          1,
        );
        resolveDeferred.resolve(makeFileContent("src/file.ts"));
        await p1;
        expect(getSessionWorkspaceCache(121).fileTab?.content).toBeNull();
        expect(getSessionWorkspaceCache(121).fileTab?.needsRehydrate).toBe(
          needsRehydrate,
        );

        const rejectDeferred = createDeferred<WorkspaceFileContent>();
        readFileMock.mockReturnValueOnce(rejectDeferred.promise);
        const p2 = openWorkspaceFileTab({
          projectId: 1,
          sessionId: 122,
          filePath: "src/file.ts",
          updateSessionCache: storeUpdater,
          translateError: () => "err",
        });
        const prev2 = getSessionWorkspaceCache(122).fileTab;
        if (!prev2) throw new Error("expected fileTab");
        writeSessionWorkspaceCache(
          122,
          {
            ...getSessionWorkspaceCache(122),
            fileTab: { ...prev2, isLoading, needsRehydrate },
          },
          1,
        );
        rejectDeferred.reject(new Error("late boom"));
        await p2;
        expect(getSessionWorkspaceCache(122).fileTab?.errorMessage).toBeNull();
        expect(getSessionWorkspaceCache(122).fileTab?.needsRehydrate).toBe(
          needsRehydrate,
        );
      },
    );
  });

  describe("openWorkspaceChangePathTab", () => {
    it.each(STALE_SLOT_STATES)(
      "在途变更为 $label 后 resolve/reject 均丢弃",
      async ({ isLoading, needsRehydrate }) => {
        const resolveDeferred = createDeferred<WorkspaceDiffContent>();
        readDiffMock.mockReturnValueOnce(resolveDeferred.promise);
        const p1 = openWorkspaceChangePathTab({
          projectId: 1,
          sessionId: 131,
          filePath: "src/path.ts",
          updateSessionCache: storeUpdater,
          translateError: () => "err",
        });
        const prev1 = getSessionWorkspaceCache(131).changeTab;
        if (prev1?.mode !== "file") throw new Error("expected file changeTab");
        writeSessionWorkspaceCache(
          131,
          {
            ...getSessionWorkspaceCache(131),
            changeTab: { ...prev1, isLoading, needsRehydrate },
          },
          1,
        );
        resolveDeferred.resolve(makeDiffContent("src/path.ts"));
        await p1;
        const afterResolve = getSessionWorkspaceCache(131).changeTab;
        expect(
          afterResolve?.mode === "file" ? afterResolve.diff : undefined,
        ).toBeNull();
        expect(afterResolve?.needsRehydrate).toBe(needsRehydrate);

        const rejectDeferred = createDeferred<WorkspaceDiffContent>();
        readDiffMock.mockReturnValueOnce(rejectDeferred.promise);
        const p2 = openWorkspaceChangePathTab({
          projectId: 1,
          sessionId: 132,
          filePath: "src/path.ts",
          updateSessionCache: storeUpdater,
          translateError: () => "err",
        });
        const prev2 = getSessionWorkspaceCache(132).changeTab;
        if (prev2?.mode !== "file") throw new Error("expected file changeTab");
        writeSessionWorkspaceCache(
          132,
          {
            ...getSessionWorkspaceCache(132),
            changeTab: { ...prev2, isLoading, needsRehydrate },
          },
          1,
        );
        rejectDeferred.reject(new Error("late boom"));
        await p2;
        const afterReject = getSessionWorkspaceCache(132).changeTab;
        expect(
          afterReject?.mode === "file" ? afterReject.errorMessage : undefined,
        ).toBeNull();
        expect(afterReject?.needsRehydrate).toBe(needsRehydrate);
      },
    );
  });
});
