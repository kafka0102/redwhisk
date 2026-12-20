import { beforeEach, describe, expect, it } from "vitest";

import {
  clearTerminalViewState,
  clearTerminalViewStatesForTests,
  createTerminalViewStateWriter,
  MAX_TERMINAL_VIEW_STATES,
  peekTerminalViewState,
  saveTerminalViewState,
  writeTerminalViewState,
} from "./terminal/terminal-view-state";
import {
  MAX_EDITOR_READING_POSITIONS,
  readEditorReadingPosition,
  resetEditorReadingPositionsForTests,
  writeEditorReadingPosition,
} from "./workspace/editor-reading-position";
import {
  MAX_MARKDOWN_PREVIEW_STATES,
  readMarkdownPreviewMode,
  readMarkdownPreviewScrollOffset,
  resetMarkdownPreviewStateForTests,
  writeMarkdownPreviewMode,
  writeMarkdownPreviewScrollOffset,
} from "./workspace/markdown-preview-state";

describe("辅助内存缓存 LRU 上限与代际回收（H5）", () => {
  beforeEach(() => {
    clearTerminalViewStatesForTests();
    resetEditorReadingPositionsForTests();
    resetMarkdownPreviewStateForTests();
  });

  it("terminal-view-state 淘汰最久未访问项、保留刷新项并清理超限 generations", () => {
    for (let i = 1; i <= MAX_TERMINAL_VIEW_STATES; i += 1) {
      saveTerminalViewState(`k:${i}`, { sequence: i, viewportY: i });
    }
    // 刷新 k:1 使其免于本次淘汰
    expect(peekTerminalViewState("k:1")).toEqual({ sequence: 1, viewportY: 1 });
    saveTerminalViewState("k:next", { sequence: 999, viewportY: 999 });

    expect(peekTerminalViewState("k:1")).not.toBeNull();
    expect(peekTerminalViewState("k:2")).toBeNull();
    expect(peekTerminalViewState("k:next")).toEqual({
      sequence: 999,
      viewportY: 999,
    });

    // 通过 writer 写入也遵守代际拦截与 LRU
    const writer = createTerminalViewStateWriter("k:gen");
    clearTerminalViewState("k:gen");
    writeTerminalViewState(writer, { sequence: 1, viewportY: 1 });
    expect(peekTerminalViewState("k:gen")).toBeNull();

    // 触发 generations > 400 的清理分支
    for (let i = 1; i <= 420; i += 1) {
      clearTerminalViewState(`stale:${i}`);
    }
    // 仍在 states 中的键受保护不被误删
    expect(peekTerminalViewState("k:1")).not.toBeNull();
  });

  it("editor-reading-position 淘汰最久未访问项并刷新命中项顺序", () => {
    const pos = (line: number) =>
      ({
        cursorState: [],
        viewState: {
          scrollLeft: 0,
          firstPosition: { lineNumber: line, column: 1 },
          firstPositionDeltaTop: 0,
        },
        contributionsState: {},
      }) as never;

    for (let i = 1; i <= MAX_EDITOR_READING_POSITIONS; i += 1) {
      writeEditorReadingPosition(`f:${i}`, pos(i));
    }
    expect(readEditorReadingPosition("f:1")).not.toBeNull();
    writeEditorReadingPosition("f:new", pos(999));

    expect(readEditorReadingPosition("f:1")).not.toBeNull();
    expect(readEditorReadingPosition("f:2")).toBeNull();
    expect(readEditorReadingPosition("f:new")).not.toBeNull();
  });

  it("markdown-preview-state 对 mode 与 scrollOffset 均执行 LRU 淘汰并刷新顺序", () => {
    for (let i = 1; i <= MAX_MARKDOWN_PREVIEW_STATES; i += 1) {
      writeMarkdownPreviewMode(`m:${i}`, "preview");
      writeMarkdownPreviewScrollOffset(`m:${i}`, i * 10);
    }
    expect(readMarkdownPreviewMode("m:1", "source")).toBe("preview");
    expect(readMarkdownPreviewScrollOffset("m:1")).toBe(10);

    writeMarkdownPreviewMode("m:new", "preview");
    writeMarkdownPreviewScrollOffset("m:new", 55);

    expect(readMarkdownPreviewMode("m:1", "source")).toBe("preview");
    expect(readMarkdownPreviewMode("m:2", "source")).toBe("source");
    expect(readMarkdownPreviewScrollOffset("m:1")).toBe(10);
    expect(readMarkdownPreviewScrollOffset("m:2")).toBeNull();
    expect(readMarkdownPreviewMode("m:new", "source")).toBe("preview");
    expect(readMarkdownPreviewScrollOffset("m:new")).toBe(55);
  });
});
