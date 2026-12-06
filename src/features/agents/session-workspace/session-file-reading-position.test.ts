import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import {
  readEditorReadingPosition,
  resetEditorReadingPositionsForTests,
  writeEditorReadingPosition,
  type EditorReadingPosition,
} from "../../../shared/workspace/editor-reading-position";
import {
  readMarkdownPreviewMode,
  readMarkdownPreviewScrollOffset,
  resetMarkdownPreviewStateForTests,
  writeMarkdownPreviewMode,
  writeMarkdownPreviewScrollOffset,
} from "../../../shared/workspace/markdown-preview-state";
import {
  clearSessionChangeDiffMarkdownPreviewState,
  clearSessionFileReadingPosition,
  clearSessionFileReadingPositions,
  sessionChangeDiffReadingPositionKey,
  sessionFileReadingPositionKey,
} from "./session-file-reading-position";
import {
  useSessionChangeDiffMarkdownPreviewCleanup,
  useSessionFileReadingPositionCleanup,
} from "./use-session-file-reading-position-cleanup";

function buildPosition(scrollTop: number): EditorReadingPosition {
  return { scrollTop } as unknown as EditorReadingPosition;
}

function seed(
  projectId: number,
  sessionId: number,
  filePath: string,
  scrollTop: number,
): string {
  const key = sessionFileReadingPositionKey(projectId, sessionId, filePath);
  writeEditorReadingPosition(key, buildPosition(scrollTop));
  return key;
}

function seedMarkdownPreview(
  projectId: number,
  sessionId: number,
  filePath: string,
  scrollTop: number,
): string {
  const key = sessionFileReadingPositionKey(projectId, sessionId, filePath);
  writeMarkdownPreviewMode(key, "preview");
  writeMarkdownPreviewScrollOffset(key, scrollTop);
  return key;
}

describe("session-file-reading-position", () => {
  beforeEach(() => {
    resetEditorReadingPositionsForTests();
    resetMarkdownPreviewStateForTests();
  });

  it("keeps the same file isolated per session and per project", () => {
    const sessionA = sessionFileReadingPositionKey(1, 7, "src/a.ts");
    const sessionB = sessionFileReadingPositionKey(1, 8, "src/a.ts");
    const otherProject = sessionFileReadingPositionKey(2, 7, "src/a.ts");
    const otherFile = sessionFileReadingPositionKey(1, 7, "src/b.ts");

    expect(new Set([sessionA, sessionB, otherProject, otherFile]).size).toBe(4);
  });

  it("clears a single file without touching the session's other files", () => {
    const fileA = seed(1, 7, "src/a.ts", 100);
    const fileB = seed(1, 7, "src/b.ts", 200);
    seedMarkdownPreview(1, 7, "src/a.ts", 300);
    seedMarkdownPreview(1, 7, "src/b.ts", 400);

    clearSessionFileReadingPosition(1, 7, "src/a.ts");

    expect(readEditorReadingPosition(fileA)).toBeNull();
    expect(readEditorReadingPosition(fileB)).toEqual(buildPosition(200));
    expect(readMarkdownPreviewMode(fileA)).toBe("source");
    expect(readMarkdownPreviewScrollOffset(fileA)).toBeNull();
    expect(readMarkdownPreviewMode(fileB)).toBe("preview");
    expect(readMarkdownPreviewScrollOffset(fileB)).toBe(400);
  });

  it("clears every file of one session without touching other sessions", () => {
    const sessionA = seed(1, 7, "src/a.ts", 100);
    const sessionAOtherFile = seed(1, 7, "src/b.ts", 200);
    const sessionB = seed(1, 8, "src/a.ts", 300);
    seedMarkdownPreview(1, 7, "src/a.ts", 400);
    seedMarkdownPreview(1, 7, "src/b.ts", 500);
    seedMarkdownPreview(1, 8, "src/a.ts", 600);

    clearSessionFileReadingPositions(7);

    expect(readEditorReadingPosition(sessionA)).toBeNull();
    expect(readEditorReadingPosition(sessionAOtherFile)).toBeNull();
    expect(readEditorReadingPosition(sessionB)).toEqual(buildPosition(300));
    expect(readMarkdownPreviewMode(sessionA)).toBe("source");
    expect(readMarkdownPreviewScrollOffset(sessionA)).toBeNull();
    expect(readMarkdownPreviewMode(sessionAOtherFile)).toBe("source");
    expect(readMarkdownPreviewScrollOffset(sessionAOtherFile)).toBeNull();
    expect(readMarkdownPreviewMode(sessionB)).toBe("preview");
    expect(readMarkdownPreviewScrollOffset(sessionB)).toBe(600);
  });
});

describe("useSessionFileReadingPositionCleanup", () => {
  beforeEach(() => {
    resetEditorReadingPositionsForTests();
    resetMarkdownPreviewStateForTests();
  });

  it("clears the previous file when its tab is closed or replaced", () => {
    const fileA = seed(1, 7, "src/a.ts", 100);
    const fileB = seed(1, 7, "src/b.ts", 200);

    const { rerender } = renderHook(
      ({ filePath }: { filePath: string | null }) =>
        useSessionFileReadingPositionCleanup(1, 7, filePath),
      { initialProps: { filePath: "src/a.ts" as string | null } },
    );
    expect(readEditorReadingPosition(fileA)).toEqual(buildPosition(100));

    rerender({ filePath: null });
    expect(readEditorReadingPosition(fileA)).toBeNull();
    expect(readEditorReadingPosition(fileB)).toEqual(buildPosition(200));

    // 再次渲染同一路径不得清理新文件的位置。
    rerender({ filePath: "src/b.ts" });
    expect(readEditorReadingPosition(fileB)).toEqual(buildPosition(200));
  });

  it("does not clear anything when the same file stays open", () => {
    const fileA = seed(1, 7, "src/a.ts", 100);

    const { rerender } = renderHook(
      ({ filePath }: { filePath: string | null }) =>
        useSessionFileReadingPositionCleanup(1, 7, filePath),
      { initialProps: { filePath: "src/a.ts" as string | null } },
    );
    rerender({ filePath: "src/a.ts" });

    expect(readEditorReadingPosition(fileA)).toEqual(buildPosition(100));
  });
});

function seedChangeDiffMarkdownPreview(
  projectId: number,
  sessionId: number,
  filePath: string,
  commitHash: string | null | undefined,
  scrollTop: number,
): string {
  const key = sessionChangeDiffReadingPositionKey(
    projectId,
    sessionId,
    filePath,
    commitHash,
  );
  writeMarkdownPreviewMode(key, "preview");
  writeMarkdownPreviewScrollOffset(key, scrollTop);
  return key;
}

describe("session-change-diff-reading-position", () => {
  beforeEach(() => {
    resetEditorReadingPositionsForTests();
    resetMarkdownPreviewStateForTests();
  });

  it("keeps change-diff keys isolated between worktree, commitHash, and file viewer", () => {
    const worktreeUndefined = sessionChangeDiffReadingPositionKey(
      1,
      7,
      "docs/readme.md",
    );
    const worktreeNull = sessionChangeDiffReadingPositionKey(
      1,
      7,
      "docs/readme.md",
      null,
    );
    const commitA = sessionChangeDiffReadingPositionKey(
      1,
      7,
      "docs/readme.md",
      "abc123",
    );
    const commitB = sessionChangeDiffReadingPositionKey(
      1,
      7,
      "docs/readme.md",
      "def456",
    );
    const fileViewer = sessionFileReadingPositionKey(1, 7, "docs/readme.md");
    const otherSession = sessionChangeDiffReadingPositionKey(
      1,
      8,
      "docs/readme.md",
      null,
    );
    const otherProject = sessionChangeDiffReadingPositionKey(
      2,
      7,
      "docs/readme.md",
      null,
    );

    expect(worktreeUndefined).toBe(worktreeNull);
    expect(
      new Set([
        worktreeNull,
        commitA,
        commitB,
        fileViewer,
        otherSession,
        otherProject,
      ]).size,
    ).toBe(6);
  });

  it("clears a single change-diff preview state without touching file viewer or other commits", () => {
    const worktreeKey = seedChangeDiffMarkdownPreview(
      1,
      7,
      "docs/readme.md",
      null,
      120,
    );
    const commitKey = seedChangeDiffMarkdownPreview(
      1,
      7,
      "docs/readme.md",
      "abc123",
      240,
    );
    const fileViewerKey = seedMarkdownPreview(1, 7, "docs/readme.md", 360);

    clearSessionChangeDiffMarkdownPreviewState(
      1,
      7,
      "docs/readme.md",
      "abc123",
    );

    expect(readMarkdownPreviewMode(commitKey)).toBe("source");
    expect(readMarkdownPreviewScrollOffset(commitKey)).toBeNull();
    expect(readMarkdownPreviewMode(worktreeKey)).toBe("preview");
    expect(readMarkdownPreviewScrollOffset(worktreeKey)).toBe(120);
    expect(readMarkdownPreviewMode(fileViewerKey)).toBe("preview");
    expect(readMarkdownPreviewScrollOffset(fileViewerKey)).toBe(360);
  });

  it("clears change-diff markdown preview states for the session via clearSessionFileReadingPositions", () => {
    const sessionAWorktree = seedChangeDiffMarkdownPreview(
      1,
      7,
      "docs/readme.md",
      null,
      100,
    );
    const sessionACommit = seedChangeDiffMarkdownPreview(
      1,
      7,
      "docs/readme.md",
      "abc123",
      200,
    );
    const sessionBWorktree = seedChangeDiffMarkdownPreview(
      1,
      8,
      "docs/readme.md",
      null,
      300,
    );

    clearSessionFileReadingPositions(7);

    expect(readMarkdownPreviewMode(sessionAWorktree)).toBe("source");
    expect(readMarkdownPreviewScrollOffset(sessionAWorktree)).toBeNull();
    expect(readMarkdownPreviewMode(sessionACommit)).toBe("source");
    expect(readMarkdownPreviewScrollOffset(sessionACommit)).toBeNull();
    expect(readMarkdownPreviewMode(sessionBWorktree)).toBe("preview");
    expect(readMarkdownPreviewScrollOffset(sessionBWorktree)).toBe(300);
  });
});

describe("useSessionChangeDiffMarkdownPreviewCleanup", () => {
  beforeEach(() => {
    resetEditorReadingPositionsForTests();
    resetMarkdownPreviewStateForTests();
  });

  it("clears previous change-diff markdown preview state when commitHash or filePath changes or closes", () => {
    const worktreeA = seedChangeDiffMarkdownPreview(
      1,
      7,
      "docs/a.md",
      null,
      110,
    );
    const commitA = seedChangeDiffMarkdownPreview(
      1,
      7,
      "docs/a.md",
      "abc123",
      220,
    );
    const commitB = seedChangeDiffMarkdownPreview(
      1,
      7,
      "docs/b.md",
      "abc123",
      330,
    );

    const { rerender } = renderHook(
      ({
        filePath,
        commitHash,
      }: {
        filePath: string | null;
        commitHash: string | null;
      }) =>
        useSessionChangeDiffMarkdownPreviewCleanup(1, 7, filePath, commitHash),
      {
        initialProps: {
          filePath: "docs/a.md" as string | null,
          commitHash: null as string | null,
        },
      },
    );

    expect(readMarkdownPreviewMode(worktreeA)).toBe("preview");

    // 同文件从 worktree 切换到 commitHash
    rerender({ filePath: "docs/a.md", commitHash: "abc123" });
    expect(readMarkdownPreviewMode(worktreeA)).toBe("source");
    expect(readMarkdownPreviewScrollOffset(worktreeA)).toBeNull();
    expect(readMarkdownPreviewMode(commitA)).toBe("preview");

    // 切换到另一文件
    rerender({ filePath: "docs/b.md", commitHash: "abc123" });
    expect(readMarkdownPreviewMode(commitA)).toBe("source");
    expect(readMarkdownPreviewScrollOffset(commitA)).toBeNull();
    expect(readMarkdownPreviewMode(commitB)).toBe("preview");

    // 关闭或切到 multi-diff（filePath 为 null）
    rerender({ filePath: null, commitHash: null });
    expect(readMarkdownPreviewMode(commitB)).toBe("source");
    expect(readMarkdownPreviewScrollOffset(commitB)).toBeNull();
  });

  it("does not clear anything when the same change-diff stays open or when projectId/sessionId changes", () => {
    const commitA = seedChangeDiffMarkdownPreview(
      1,
      7,
      "docs/a.md",
      "abc123",
      220,
    );
    const otherProject = seedChangeDiffMarkdownPreview(
      2,
      7,
      "docs/a.md",
      "abc123",
      320,
    );

    const { rerender } = renderHook(
      ({
        projectId,
        sessionId,
        filePath,
        commitHash,
      }: {
        projectId: number;
        sessionId: number;
        filePath: string | null;
        commitHash: string | null;
      }) =>
        useSessionChangeDiffMarkdownPreviewCleanup(
          projectId,
          sessionId,
          filePath,
          commitHash,
        ),
      {
        initialProps: {
          projectId: 1,
          sessionId: 7,
          filePath: "docs/a.md" as string | null,
          commitHash: "abc123" as string | null,
        },
      },
    );

    rerender({
      projectId: 1,
      sessionId: 7,
      filePath: "docs/a.md",
      commitHash: "abc123",
    });
    expect(readMarkdownPreviewMode(commitA)).toBe("preview");
    expect(readMarkdownPreviewScrollOffset(commitA)).toBe(220);

    // 跨 sessionId 切换不误删上一个 session 的预览态
    rerender({
      projectId: 1,
      sessionId: 8,
      filePath: "docs/b.md",
      commitHash: null,
    });
    expect(readMarkdownPreviewMode(commitA)).toBe("preview");
    expect(readMarkdownPreviewScrollOffset(commitA)).toBe(220);

    // 跨 projectId 切换不误删上一个 project 的预览态
    rerender({
      projectId: 2,
      sessionId: 8,
      filePath: "docs/a.md",
      commitHash: "abc123",
    });
    rerender({
      projectId: 3,
      sessionId: 8,
      filePath: null,
      commitHash: null,
    });
    expect(readMarkdownPreviewMode(otherProject)).toBe("preview");
    expect(readMarkdownPreviewScrollOffset(otherProject)).toBe(320);
  });

  it("does not clear target session preview state when switching sessionId within the same projectId", () => {
    const previousSessionKey = seedChangeDiffMarkdownPreview(
      1,
      7,
      "docs/a.md",
      "abc123",
      220,
    );
    const targetSessionSameFileKey = seedChangeDiffMarkdownPreview(
      1,
      8,
      "docs/a.md",
      "abc123",
      320,
    );

    const { rerender } = renderHook(
      ({
        projectId,
        sessionId,
        filePath,
        commitHash,
      }: {
        projectId: number;
        sessionId: number;
        filePath: string | null;
        commitHash: string | null;
      }) =>
        useSessionChangeDiffMarkdownPreviewCleanup(
          projectId,
          sessionId,
          filePath,
          commitHash,
        ),
      {
        initialProps: {
          projectId: 1,
          sessionId: 7,
          filePath: "docs/a.md" as string | null,
          commitHash: "abc123" as string | null,
        },
      },
    );

    rerender({
      projectId: 1,
      sessionId: 8,
      filePath: "docs/b.md",
      commitHash: "def456",
    });

    expect(readMarkdownPreviewMode(previousSessionKey)).toBe("preview");
    expect(readMarkdownPreviewScrollOffset(previousSessionKey)).toBe(220);
    expect(readMarkdownPreviewMode(targetSessionSameFileKey)).toBe("preview");
    expect(readMarkdownPreviewScrollOffset(targetSessionSameFileKey)).toBe(320);
  });

  it("does not clear target project preview state when switching projectId within the same sessionId", () => {
    const previousProjectKey = seedChangeDiffMarkdownPreview(
      2,
      8,
      "docs/a.md",
      "abc123",
      240,
    );
    const targetProjectSameFileKey = seedChangeDiffMarkdownPreview(
      3,
      8,
      "docs/a.md",
      "abc123",
      340,
    );

    const { rerender } = renderHook(
      ({
        projectId,
        sessionId,
        filePath,
        commitHash,
      }: {
        projectId: number;
        sessionId: number;
        filePath: string | null;
        commitHash: string | null;
      }) =>
        useSessionChangeDiffMarkdownPreviewCleanup(
          projectId,
          sessionId,
          filePath,
          commitHash,
        ),
      {
        initialProps: {
          projectId: 2,
          sessionId: 8,
          filePath: "docs/a.md" as string | null,
          commitHash: "abc123" as string | null,
        },
      },
    );

    rerender({
      projectId: 3,
      sessionId: 8,
      filePath: "docs/b.md",
      commitHash: "def456",
    });

    expect(readMarkdownPreviewMode(previousProjectKey)).toBe("preview");
    expect(readMarkdownPreviewScrollOffset(previousProjectKey)).toBe(240);
    expect(readMarkdownPreviewMode(targetProjectSameFileKey)).toBe("preview");
    expect(readMarkdownPreviewScrollOffset(targetProjectSameFileKey)).toBe(340);
  });
});
