export type DiffLineKind = "ctx" | "anchor" | "add";

export interface UnifiedDiffLine {
  kind: DiffLineKind;
  lineNumber: number;
  marker: " " | "+";
  text: string;
}

export interface SplitDiffRow {
  leftLineNumber: number | null;
  leftKind: DiffLineKind | "empty";
  leftText: string;
  rightLineNumber: number | null;
  rightKind: DiffLineKind | "empty";
  rightText: string;
}

export interface ComputeInstructionDiffInput {
  baseText: string;
  snippet: string;
  insertLine: number | null;
  alreadySatisfied: boolean;
}

export interface InstructionDiffResult {
  unifiedLines: UnifiedDiffLine[];
  splitRows: SplitDiffRow[];
  addedLineCount: number;
}

/**
 * 纯函数：按锚点 1-indexed 行号计算指令文本的 Unified 与 Split 逐行插入 Diff。
 */
export function computeInstructionDiff({
  baseText,
  snippet,
  insertLine,
  alreadySatisfied,
}: ComputeInstructionDiffInput): InstructionDiffResult {
  const baseLines = baseText === "" ? [] : baseText.split("\n");
  const trimmedSnippet = snippet.trim();
  const addedLines =
    alreadySatisfied || trimmedSnippet === "" ? [] : trimmedSnippet.split("\n");
  const insertIdx =
    insertLine === null
      ? baseLines.length
      : Math.max(0, Math.min(baseLines.length, insertLine - 1));
  const anchorIdx = addedLines.length > 0 && insertIdx > 0 ? insertIdx - 1 : -1;

  const unifiedLines: UnifiedDiffLine[] = [];
  const splitRows: SplitDiffRow[] = [];

  for (let i = 0; i < insertIdx; i += 1) {
    const kind: DiffLineKind = i === anchorIdx ? "anchor" : "ctx";
    const lineNo = i + 1;
    unifiedLines.push({
      kind,
      lineNumber: lineNo,
      marker: " ",
      text: baseLines[i],
    });
    splitRows.push({
      leftLineNumber: lineNo,
      leftKind: kind,
      leftText: baseLines[i],
      rightLineNumber: lineNo,
      rightKind: kind,
      rightText: baseLines[i],
    });
  }

  for (let j = 0; j < addedLines.length; j += 1) {
    const rightLineNo = insertIdx + j + 1;
    unifiedLines.push({
      kind: "add",
      lineNumber: rightLineNo,
      marker: "+",
      text: addedLines[j],
    });
    splitRows.push({
      leftLineNumber: null,
      leftKind: "empty",
      leftText: "",
      rightLineNumber: rightLineNo,
      rightKind: "add",
      rightText: addedLines[j],
    });
  }

  for (let i = insertIdx; i < baseLines.length; i += 1) {
    const leftLineNo = i + 1;
    const rightLineNo = i + addedLines.length + 1;
    unifiedLines.push({
      kind: "ctx",
      lineNumber: rightLineNo,
      marker: " ",
      text: baseLines[i],
    });
    splitRows.push({
      leftLineNumber: leftLineNo,
      leftKind: "ctx",
      leftText: baseLines[i],
      rightLineNumber: rightLineNo,
      rightKind: "ctx",
      rightText: baseLines[i],
    });
  }

  return {
    unifiedLines,
    splitRows,
    addedLineCount: addedLines.length,
  };
}
