import { mapPool } from "./map-pool";
import type { MultiDiffFileState } from "./multi-diff-types";
import type {
  WorkspaceCommitChangedFile,
  WorkspaceDiffContent,
} from "./workspace-commands";

/** 默认将多文件 diff 的高频 IPC 响应合批为 50ms 刷新窗口。 */
const DEFAULT_MULTI_DIFF_BATCH_WINDOW_MS = 50;

export interface RunBatchedMultiDiffLoadOptions<TItem, TPatch> {
  items: readonly TItem[];
  concurrency: number;
  batchWindowMs?: number;
  isCancelled: () => boolean;
  loadItem: (item: TItem) => Promise<TPatch>;
  onFlush: (batch: ReadonlyArray<TPatch>) => void;
}

export interface MultiDiffFilePatch {
  filePath: string;
  patch: Partial<MultiDiffFileState>;
}

/** 根据提交变更文件列表构造初始加载态条目。 */
export function createInitialMultiDiffFiles(
  files: ReadonlyArray<WorkspaceCommitChangedFile>,
): MultiDiffFileState[] {
  return files.map((file) => ({
    fileName: file.fileName,
    filePath: file.filePath,
    status: file.status,
    kind: file.kind,
    diff: null,
    isLoading: true,
    errorMessage: null,
  }));
}

/** 拉取单个文件 diff 并归约为统一的补丁结构，单个失败不阻塞同批兄弟文件。 */
export async function loadMultiDiffPatch(
  filePath: string,
  readDiff: () => Promise<WorkspaceDiffContent>,
  formatError: (error: unknown) => string,
): Promise<MultiDiffFilePatch> {
  try {
    const diff = await readDiff();
    return {
      filePath,
      patch: { diff, errorMessage: null, isLoading: false },
    };
  } catch (error: unknown) {
    return {
      filePath,
      patch: {
        errorMessage: formatError(error),
        isLoading: false,
      },
    };
  }
}

/** 将合批补丁写回文件数组，未命中补丁的文件保留原引用以避免 memo 面板重渲染。 */
export function applyMultiDiffBatch(
  files: ReadonlyArray<MultiDiffFileState>,
  batch: ReadonlyArray<MultiDiffFilePatch>,
): MultiDiffFileState[] {
  const patchesByPath = new Map(
    batch.map((item) => [item.filePath, item.patch]),
  );
  return files.map((entry) => {
    const patch = patchesByPath.get(entry.filePath);
    return patch ? { ...entry, ...patch } : entry;
  });
}

/**
 * 有界并发拉取多文件 diff，并在时间窗口内合并结果后批量回调 `onFlush`。
 * - worker 启动前与 `loadItem` 返回后均校验 `isCancelled()`，取消后停止发后续 IPC 并丢弃未提交缓冲；
 * - 完成项按 `batchWindowMs` 合批提交，全部完成时立即清理定时器并同步 flush 尾批。
 */
export async function runBatchedMultiDiffLoad<TItem, TPatch>({
  items,
  concurrency,
  batchWindowMs = DEFAULT_MULTI_DIFF_BATCH_WINDOW_MS,
  isCancelled,
  loadItem,
  onFlush,
}: RunBatchedMultiDiffLoadOptions<TItem, TPatch>): Promise<void> {
  let buffer: TPatch[] = [];
  let flushTimer: ReturnType<typeof setTimeout> | null = null;

  const clearFlushTimer = (): void => {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
  };

  const flush = (): void => {
    clearFlushTimer();
    if (buffer.length === 0 || isCancelled()) {
      buffer = [];
      return;
    }
    const batch = buffer;
    buffer = [];
    onFlush(batch);
  };

  const scheduleFlush = (): void => {
    if (flushTimer !== null) {
      return;
    }
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flush();
    }, batchWindowMs);
  };

  try {
    await mapPool(items, concurrency, async (item) => {
      if (isCancelled()) {
        return;
      }
      const patch = await loadItem(item);
      if (isCancelled()) {
        return;
      }
      buffer.push(patch);
      scheduleFlush();
    });
    flush();
  } finally {
    clearFlushTimer();
  }
}
