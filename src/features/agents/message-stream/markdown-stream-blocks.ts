// 流式 Markdown 顶层块切分器。
//
// 用于在流式增量输出时将已闭合的前缀顶层块与末尾活跃块分离，使前置块可以
// 稳定命中 React.memo 缓存；非围栏区一旦出现链接引用定义或脚注定义则安全
// 回退单块解析，保证跨块引用语义完整。

const TOP_LEVEL_FENCE_OPEN_PATTERN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const LIST_FENCE_OPEN_PATTERN = /^ *(`{3,}|~{3,})(.*)$/;
const REFERENCE_DEF_PATTERN = /^\s{0,3}\[[^\]]+\]:\s*\S/;
const FOOTNOTE_DEF_PATTERN = /^\s{0,3}\[\^[^\]]+\]:/;
const ATX_HEADING_PATTERN = /^ {0,3}#{1,6}(?:[ \t]|$)/;
const THEMATIC_BREAK_PATTERN =
  /^ {0,3}(?:(\*[ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})$/;
const SETEXT_UNDERLINE_PATTERN = /^ {0,3}(?:=+|-+)[ \t]*$/;
const BLOCKQUOTE_PATTERN = /^ {0,3}>/;
const TABLE_DELIMITER_PATTERN =
  /^ {0,3}(?:\|(?:[ \t]*:?-{1,}:?[ \t]*\|)+[ \t]*(?::?-{1,}:?[ \t]*\|?)?|[ \t]*:?-{1,}:?[ \t]*\|[ \t]*(?::?-{1,}:?[ \t]*\|?)+)$/;
const UNORDERED_LIST_PATTERN = /^ {0,3}[-+*](?:[ \t]+|$)/;
const ORDERED_LIST_PATTERN = /^ {0,3}\d{1,9}[.)](?:[ \t]+|$)/;
const PARAGRAPH_INTERRUPT_LIST_PATTERN = /^ {0,3}(?:[-+*]|1[.)])[ \t]+\S/;
const LIST_INDENTED_CONTINUATION_PATTERN = /^(?: {2,}|\t)/;

interface FenceState {
  char: "`" | "~";
  length: number;
}

type BlockState =
  | { mode: "none" | "paragraph" | "table" | "blockquote" }
  | { mode: "fence"; fence: FenceState }
  | { mode: "list"; fence: FenceState | null };

function countLeadingSpaces(line: string): number {
  let count = 0;
  while (count < line.length && line[count] === " ") {
    count += 1;
  }
  return count;
}

function matchFenceOpen(
  line: string,
  allowDeepIndent: boolean,
): FenceState | null {
  const pattern = allowDeepIndent
    ? LIST_FENCE_OPEN_PATTERN
    : TOP_LEVEL_FENCE_OPEN_PATTERN;
  const match = pattern.exec(line);
  if (match === null) {
    return null;
  }
  const marker = match[1];
  const info = match[2];
  const char = marker[0] as "`" | "~";
  if (char === "`" && info.includes("`")) {
    return null;
  }
  return { char, length: marker.length };
}

function isFenceClose(
  line: string,
  fence: FenceState,
  allowDeepIndent: boolean,
): boolean {
  const leadingSpaces = countLeadingSpaces(line);
  if (!allowDeepIndent && leadingSpaces > 3) {
    return false;
  }
  const rest = line.slice(leadingSpaces).trimEnd();
  if (rest.length < fence.length) {
    return false;
  }
  for (let index = 0; index < rest.length; index += 1) {
    if (rest[index] !== fence.char) {
      return false;
    }
  }
  return true;
}

function hasReferenceOrFootnoteDefinition(lines: readonly string[]): boolean {
  let fence: FenceState | null = null;
  for (const line of lines) {
    if (fence !== null) {
      if (isFenceClose(line, fence, false)) {
        fence = null;
      }
      continue;
    }
    const openedFence = matchFenceOpen(line, false);
    if (openedFence !== null) {
      fence = openedFence;
      continue;
    }
    if (REFERENCE_DEF_PATTERN.test(line) || FOOTNOTE_DEF_PATTERN.test(line)) {
      return true;
    }
  }
  return false;
}

function isListStart(line: string): boolean {
  if (THEMATIC_BREAK_PATTERN.test(line)) {
    return false;
  }
  return UNORDERED_LIST_PATTERN.test(line) || ORDERED_LIST_PATTERN.test(line);
}

function isBlockStartInterruptingParagraph(line: string): boolean {
  return (
    matchFenceOpen(line, false) !== null ||
    ATX_HEADING_PATTERN.test(line) ||
    BLOCKQUOTE_PATTERN.test(line) ||
    THEMATIC_BREAK_PATTERN.test(line) ||
    PARAGRAPH_INTERRUPT_LIST_PATTERN.test(line)
  );
}

function isBlockStartInterruptingTable(line: string): boolean {
  return (
    !line.includes("|") ||
    matchFenceOpen(line, false) !== null ||
    ATX_HEADING_PATTERN.test(line) ||
    BLOCKQUOTE_PATTERN.test(line)
  );
}

function isBlockStartInterruptingBlockquote(line: string): boolean {
  return (
    matchFenceOpen(line, false) !== null ||
    ATX_HEADING_PATTERN.test(line) ||
    THEMATIC_BREAK_PATTERN.test(line) ||
    PARAGRAPH_INTERRUPT_LIST_PATTERN.test(line)
  );
}

function findNextNonEmptyLineIndex(
  lines: readonly string[],
  startIndex: number,
): number {
  for (let index = startIndex; index < lines.length; index += 1) {
    if (lines[index].trim().length > 0) {
      return index;
    }
  }
  return -1;
}

/**
 * 将流式 Markdown 文本按已闭合的顶层块拆分为稳定前缀块数组与末尾活跃块。
 * 非围栏区域检测到链接引用定义或脚注定义时安全回退单块 `[markdown]`。
 */
export function splitStreamingMarkdownBlocks(
  markdown: string,
): readonly string[] {
  if (markdown.length === 0) {
    return [];
  }

  const lines = markdown.split(/\r?\n/);
  if (hasReferenceOrFootnoteDefinition(lines)) {
    return [markdown];
  }

  const blocks: string[] = [];
  let currentLines: string[] = [];
  let state: BlockState = { mode: "none" };

  const flushCurrent = () => {
    if (currentLines.length > 0) {
      blocks.push(currentLines.join("\n"));
      currentLines = [];
    }
    state = { mode: "none" };
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];

    if (state.mode === "fence") {
      currentLines.push(line);
      if (isFenceClose(line, state.fence, false)) {
        flushCurrent();
      }
      continue;
    }

    if (state.mode === "list") {
      if (state.fence !== null) {
        currentLines.push(line);
        if (isFenceClose(line, state.fence, true)) {
          state.fence = null;
        }
        continue;
      }

      if (line.trim().length === 0) {
        const nextIndex = findNextNonEmptyLineIndex(lines, index + 1);
        if (nextIndex === -1) {
          flushCurrent();
          break;
        }
        const nextLine = lines[nextIndex];
        if (
          isListStart(nextLine) ||
          LIST_INDENTED_CONTINUATION_PATTERN.test(nextLine)
        ) {
          for (let blank = index; blank < nextIndex; blank += 1) {
            currentLines.push(lines[blank]);
          }
          index = nextIndex - 1;
          continue;
        }
        flushCurrent();
        index = nextIndex - 1;
        continue;
      }

      const leadingSpaces = countLeadingSpaces(line);
      const listNestedFence =
        leadingSpaces >= 1 ? matchFenceOpen(line, true) : null;
      if (listNestedFence !== null) {
        state.fence = listNestedFence;
        currentLines.push(line);
        continue;
      }

      const breaksList =
        matchFenceOpen(line, false) !== null ||
        ATX_HEADING_PATTERN.test(line) ||
        BLOCKQUOTE_PATTERN.test(line) ||
        (leadingSpaces === 0 && THEMATIC_BREAK_PATTERN.test(line));
      if (!breaksList) {
        currentLines.push(line);
        continue;
      }
      flushCurrent();
    }

    if (line.trim().length === 0) {
      flushCurrent();
      continue;
    }

    if (state.mode === "table") {
      if (!isBlockStartInterruptingTable(line)) {
        currentLines.push(line);
        continue;
      }
      flushCurrent();
    }

    if (state.mode === "blockquote") {
      if (!isBlockStartInterruptingBlockquote(line)) {
        currentLines.push(line);
        continue;
      }
      flushCurrent();
    }

    if (state.mode === "paragraph") {
      if (
        currentLines.length === 1 &&
        currentLines[0].includes("|") &&
        TABLE_DELIMITER_PATTERN.test(line)
      ) {
        state = { mode: "table" };
        currentLines.push(line);
        continue;
      }
      if (SETEXT_UNDERLINE_PATTERN.test(line)) {
        currentLines.push(line);
        flushCurrent();
        continue;
      }
      if (!isBlockStartInterruptingParagraph(line)) {
        currentLines.push(line);
        continue;
      }
      flushCurrent();
    }

    const openedFence = matchFenceOpen(line, false);
    if (openedFence !== null) {
      state = { mode: "fence", fence: openedFence };
      currentLines.push(line);
      continue;
    }

    if (ATX_HEADING_PATTERN.test(line) || THEMATIC_BREAK_PATTERN.test(line)) {
      blocks.push(line);
      continue;
    }

    if (BLOCKQUOTE_PATTERN.test(line)) {
      state = { mode: "blockquote" };
      currentLines.push(line);
      continue;
    }

    if (isListStart(line)) {
      state = { mode: "list", fence: null };
      currentLines.push(line);
      continue;
    }

    state = { mode: "paragraph" };
    currentLines.push(line);
  }

  flushCurrent();
  return blocks;
}
