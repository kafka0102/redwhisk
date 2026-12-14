import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import {
  readProjectWorktreeDiff,
  readProjectWorktreeFile,
  type WorkspaceDiffContent,
  type WorkspaceFileContent,
} from "./session-workspace-commands";
import {
  clearSessionWorkspaceCacheForTest,
  useSessionWorkspaceCache,
} from "./use-session-workspace-cache";

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: vi.fn().mockResolvedValue(true),
    onFocusChanged: () => Promise.resolve(() => undefined),
  }),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => undefined)),
}));

vi.mock("./session-workspace-commands", () => ({
  CODE_WORKSPACE_ROOTS_UPDATED_EVENT: "code-workspace-roots-updated",
  COMMIT_HISTORY_PAGE_SIZE: 50,
  getProjectWorktreeChanges: vi.fn(),
  getProjectWorktreeCommitHistory: vi.fn(),
  getProjectWorktreeFileTree: vi.fn(),
  listCodeWorkspaceRoots: vi.fn().mockResolvedValue({ roots: [] }),
  readProjectWorktreeDiff: vi.fn(),
  readProjectWorktreeFile: vi.fn(),
}));

const readFileMock = vi.mocked(readProjectWorktreeFile);
const readDiffMock = vi.mocked(readProjectWorktreeDiff);

const wrapper = ({ children }: { children: ReactNode }) => (
  <I18nProvider fixedLocale="zh">{children}</I18nProvider>
);

describe("useSessionWorkspaceCache openFilePathForSession & openChangePathForSession", () => {
  beforeEach(() => {
    clearSessionWorkspaceCacheForTest();
    readFileMock.mockReset();
    readDiffMock.mockReset();
  });

  it("按 readSessionId 读盘并解析跨项目 projectId，写入宿主 targetSessionId 缓存桶", async () => {
    const fileRes: WorkspaceFileContent = {
      filePath: "src/m.ts",
      language: "typescript",
      content: "export const m = 1;",
      modifiedAt: 100,
      sizeBytes: 19,
      isBinary: false,
      isTooLarge: false,
      previewKind: null,
      previewBytesBase64: "",
    };
    const diffRes: WorkspaceDiffContent = {
      filePath: "src/d.ts",
      oldPath: null,
      kind: "added",
      language: "typescript",
      originalContent: "",
      modifiedContent: "export const d = 2;",
      isBinary: false,
      isTooLarge: false,
      previewKind: null,
      originalPreviewBytesBase64: "",
      modifiedPreviewBytesBase64: "",
    };
    readFileMock.mockResolvedValueOnce(fileRes);
    readDiffMock.mockResolvedValueOnce(diffRes);

    const { result } = renderHook(
      () =>
        useSessionWorkspaceCache({
          projectId: 1,
          sessionId: -30,
          isSidePanelOpen: false,
          resolveProjectIdForSession: (sid) => (sid === 501 ? 77 : undefined),
        }),
      { wrapper },
    );

    await act(async () => {
      result.current.openFilePathForSession(-30, "src/m.ts", 501);
      result.current.openChangePathForSession(-30, "src/d.ts", 501);
    });

    expect(readFileMock).toHaveBeenCalledWith({
      projectId: 77,
      sessionId: 501,
      filePath: "src/m.ts",
    });
    expect(readDiffMock).toHaveBeenCalledWith({
      projectId: 77,
      sessionId: 501,
      filePath: "src/d.ts",
    });
    expect(result.current.fileTab).toMatchObject({
      filePath: "src/m.ts",
      content: fileRes,
      isLoading: false,
    });
    expect(result.current.changeTab).toMatchObject({
      mode: "file",
      filePath: "src/d.ts",
      diff: diffRes,
      isLoading: false,
    });
    expect(result.current.activeWorkspaceTab).toBe("changes");
  });
});
