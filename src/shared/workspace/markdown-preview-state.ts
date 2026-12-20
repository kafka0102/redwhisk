import { evictLruEntries, touchLruEntry } from "./lru-map";

export const MAX_MARKDOWN_PREVIEW_STATES = 200;

/**
 * Markdown 阅读模式与预览滚动位置。
 *
 * 身份沿用 Monaco 阅读位置的 key（代码页 = 项目 + 文件；会话查看器 = 项目 +
 * session + 文件）。状态只存在应用运行期内存中：组件因切 Activity / 窗口切走
 * 再回来而卸载重挂载后仍能恢复，但关闭文件 Tab 或应用重启后从头开始。
 */
export type MarkdownPreviewMode = "source" | "preview";

const previewModes = new Map<string, MarkdownPreviewMode>();
const previewScrollOffsets = new Map<string, number>();

export function readMarkdownPreviewMode(
  readingKey: string | null,
  defaultMode: MarkdownPreviewMode = "source",
): MarkdownPreviewMode {
  if (readingKey == null) {
    return defaultMode;
  }
  const existing = previewModes.get(readingKey);
  if (existing === undefined) {
    return defaultMode;
  }
  touchLruEntry(previewModes, readingKey, existing);
  return existing;
}

export function writeMarkdownPreviewMode(
  readingKey: string | null,
  mode: MarkdownPreviewMode,
): void {
  if (readingKey == null) {
    return;
  }
  touchLruEntry(previewModes, readingKey, mode);
  evictLruEntries(previewModes, MAX_MARKDOWN_PREVIEW_STATES, () => false);
}

export function readMarkdownPreviewScrollOffset(
  readingKey: string,
): number | null {
  const existing = previewScrollOffsets.get(readingKey);
  if (existing === undefined) {
    return null;
  }
  touchLruEntry(previewScrollOffsets, readingKey, existing);
  return existing;
}

export function writeMarkdownPreviewScrollOffset(
  readingKey: string,
  offset: number,
): void {
  touchLruEntry(previewScrollOffsets, readingKey, Math.max(0, offset));
  evictLruEntries(
    previewScrollOffsets,
    MAX_MARKDOWN_PREVIEW_STATES,
    () => false,
  );
}

export function clearMarkdownPreviewState(readingKey: string): void {
  previewModes.delete(readingKey);
  previewScrollOffsets.delete(readingKey);
}

export function clearMarkdownPreviewStatesByProject(projectId: number): void {
  const prefix = `project:${projectId}\u0000`;
  for (const readingKey of [...previewModes.keys()]) {
    if (readingKey.startsWith(prefix)) {
      previewModes.delete(readingKey);
      previewScrollOffsets.delete(readingKey);
    }
  }
  for (const readingKey of [...previewScrollOffsets.keys()]) {
    if (readingKey.startsWith(prefix)) {
      previewScrollOffsets.delete(readingKey);
    }
  }
}

export function clearMarkdownPreviewStatesBySession(sessionId: string): void {
  const scope = `session:${sessionId}`;
  for (const readingKey of [...previewModes.keys()]) {
    if (readingKey.split("\u0000")[1] === scope) {
      previewModes.delete(readingKey);
      previewScrollOffsets.delete(readingKey);
    }
  }
  for (const readingKey of [...previewScrollOffsets.keys()]) {
    if (readingKey.split("\u0000")[1] === scope) {
      previewScrollOffsets.delete(readingKey);
    }
  }
}

export function resetMarkdownPreviewStateForTests(): void {
  previewModes.clear();
  previewScrollOffsets.clear();
}
