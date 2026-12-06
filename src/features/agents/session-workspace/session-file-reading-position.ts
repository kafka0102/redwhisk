import {
  clearEditorReadingPosition,
  clearEditorReadingPositionsBySession,
  createEditorReadingPositionKey,
} from "../../../shared/workspace/editor-reading-position";
import {
  clearMarkdownPreviewState,
  clearMarkdownPreviewStatesBySession,
} from "../../../shared/workspace/markdown-preview-state";

/**
 * 会话文件查看器的阅读位置身份：项目 + session + 文件路径。
 *
 * 同一文件在不同 session 各自记忆位置（存储与时机策略见共享 module）。
 */
export function sessionFileReadingPositionKey(
  projectId: number,
  sessionId: number,
  filePath: string,
): string {
  return createEditorReadingPositionKey({
    projectId,
    sessionId: String(sessionId),
    filePath,
  });
}

/**
 * 会话单文件变更 Diff 的阅读位置 / Markdown 预览身份：
 * 项目 + session + commitHash（或 worktree）+ 文件路径。
 */
export function sessionChangeDiffReadingPositionKey(
  projectId: number,
  sessionId: number,
  filePath: string,
  commitHash?: string | null,
): string {
  return createEditorReadingPositionKey({
    projectId,
    sessionId: String(sessionId),
    filePath: `change-diff:${commitHash ?? "worktree"}:${filePath}`,
  });
}

/** 切换或关闭会话单文件变更 Diff 时清理该文件对应的 Markdown 预览状态。 */
export function clearSessionChangeDiffMarkdownPreviewState(
  projectId: number,
  sessionId: number,
  filePath: string,
  commitHash?: string | null,
): void {
  clearMarkdownPreviewState(
    sessionChangeDiffReadingPositionKey(
      projectId,
      sessionId,
      filePath,
      commitHash,
    ),
  );
}

/** 关闭会话文件 Tab 时清理该文件的阅读位置。 */
export function clearSessionFileReadingPosition(
  projectId: number,
  sessionId: number,
  filePath: string,
): void {
  const readingKey = sessionFileReadingPositionKey(
    projectId,
    sessionId,
    filePath,
  );
  clearEditorReadingPosition(readingKey);
  clearMarkdownPreviewState(readingKey);
}

/** 删除 session / 清理其 workspace 缓存时清掉该 session 全部文件的阅读位置。 */
export function clearSessionFileReadingPositions(sessionId: number): void {
  const sessionScope = String(sessionId);
  clearEditorReadingPositionsBySession(sessionScope);
  clearMarkdownPreviewStatesBySession(sessionScope);
}
