import {
  useCallback,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";

import type { useAlertDialog } from "../../components/ui/use-alert-dialog";
import type { useConfirmDialog } from "../../components/ui/use-confirm-dialog";
import { getCommandErrorMessage } from "../../shared/commands/command-error";
import { useI18n } from "../../shared/i18n/i18n";
import type { FileTreeEntryDeleteInput } from "../../shared/workspace/file-tree-panel";
import {
  createProjectWorktreeDirectory,
  createProjectWorktreeFile,
  deleteProjectWorktreePath,
  copyProjectWorktreePath,
  moveProjectWorktreePath,
  readProjectWorktreeFile,
  type CodeWorkspaceRoot,
  type WorkspaceFileTreeNode,
} from "../../shared/workspace/workspace-commands";
import {
  buildFileTreeEntryPath,
  type FileTreeEntryCreateInput,
} from "../../shared/workspace/file-tree-create-draft";
import {
  parentFileTreeDirectory,
  visitFileTreeAncestorDirectories,
} from "../../shared/workspace/file-tree-listings";
import { rebaseRelativePath } from "../../shared/workspace/file-tree-path-rebase";
import type { FileTreePathTransferInput } from "../../shared/workspace/use-file-tree-path-edit";
import { rebaseCodeFileTabs, rebasePathSet } from "./code-file-tab-rebase";
import type { CodeRevealRequest } from "./code-content";
import type { CodeFileTab } from "./code-workspace-cache";
import {
  canEditCodeFileTab,
  pickLruVictimPath,
} from "./code-workspace-helpers";
import type { BulkUnsavedChoice } from "./use-code-unsaved-confirm";

const MAX_FILE_TABS = 10;

type Confirm = ReturnType<typeof useConfirmDialog>["confirm"];
type ShowAlert = ReturnType<typeof useAlertDialog>["showAlert"];

export interface UseCodeFileTreePathActionsOptions {
  projectId: number;
  selectedRoot: CodeWorkspaceRoot | null;
  /** 展开目录时按层拉取子节点（已加载的目录由 hook 去重）。 */
  loadDirectory: (directoryPath: string) => void;
  /** 强刷单个目录的 listing 与变更徽标。 */
  refreshDirectory: (directoryPath: string) => void;
  setRevealRequest: Dispatch<SetStateAction<CodeRevealRequest | null>>;
  activateFilePath: (
    filePath: string | null,
    forceSourceMode?: boolean,
  ) => void;
  activePathRef: MutableRefObject<string | null>;
  setTabs: Dispatch<SetStateAction<CodeFileTab[]>>;
  tabsRef: MutableRefObject<CodeFileTab[]>;
  openFilePathsRef: MutableRefObject<Set<string>>;
  confirmBulkUnsaved: () => Promise<BulkUnsavedChoice>;
  /** 删除路径前的确认弹窗（破坏性样式由本 hook 指定）。 */
  confirm: Confirm;
  /** 删除失败等执行类错误的统一提示入口（AlertDialog）。 */
  showAlert: ShowAlert;
  saveAllDirtyTabs: () => Promise<boolean>;
  resolveErrorMessage: (error: unknown) => string;
}

export interface CodeFileTreePathActions {
  /** 打开文件 tab；沿用既有 tab 上限 LRU 淘汰、未保存确认与读文件错误归属。 */
  openFile: (
    file: WorkspaceFileTreeNode,
    options?: { startEditing?: boolean; preferSource?: boolean },
  ) => Promise<void>;
  /** 从内容搜索命中打开文件并定位到行。 */
  openMatchFromSearch: (match: {
    fileName: string;
    filePath: string;
    lineNumber: number;
  }) => void;
  /** 行内新建：创建条目、强刷目标目录 listing，文件打开为可编辑 tab。 */
  createEntry: (input: FileTreeEntryCreateInput) => Promise<void>;
  /** 删除条目：确认后删除该路径，关闭其自身与子孙路径的 tab 并强刷父目录。 */
  deleteEntry: (input: FileTreeEntryDeleteInput) => Promise<void>;
  /** 复制或移动路径。移动成功后改挂打开的标签，不弹未保存确认。 */
  transferEntry: (input: FileTreePathTransferInput) => Promise<void>;
  /**
   * 静默关闭给定路径的 tab（不追未保存确认）：未保存改动由调用方先行处理。
   * 删除路径与容器关 tab 共用本实现，避免出现两份关闭状态机。
   */
  closeTabs: (filePaths: readonly string[]) => void;
}

/**
 * 文件树路径动作：树 → tab / 后端命令的编排。
 *
 * 从代码页 Activity 容器里抽出，容器只保留页面编排与状态协调；失败仍由调用方
 * 决定展示方式（新建失败抛回面板由草稿行就地提示，删除失败走 showAlert）。
 */
export function useCodeFileTreePathActions({
  projectId,
  selectedRoot,
  loadDirectory,
  refreshDirectory,
  setRevealRequest,
  activateFilePath,
  activePathRef,
  setTabs,
  tabsRef,
  openFilePathsRef,
  confirmBulkUnsaved,
  confirm,
  saveAllDirtyTabs,
  resolveErrorMessage,
  showAlert,
}: UseCodeFileTreePathActionsOptions): CodeFileTreePathActions {
  const { t } = useI18n();
  // 同一路径的删除进行中标记：确认框未落定或命令未返回时再次点击不再重复发命令。
  const pendingDeletePathsRef = useRef(new Set<string>());

  const openFile = useCallback(
    async (
      file: WorkspaceFileTreeNode,
      options?: { startEditing?: boolean; preferSource?: boolean },
    ) => {
      if (!selectedRoot || file.kind !== "file") return;
      visitFileTreeAncestorDirectories(file.path, loadDirectory);
      const startEditing = Boolean(options?.startEditing);
      const forceSourceMode = startEditing || Boolean(options?.preferSource);
      const now = Date.now();
      const previousActivePath = activePathRef.current;
      const isAlreadyOpen = openFilePathsRef.current.has(file.path);
      if (isAlreadyOpen) {
        activateFilePath(file.path, forceSourceMode);
        setTabs((currentTabs) =>
          currentTabs.map((tab) =>
            tab.filePath === file.path ? { ...tab, lastActiveAt: now } : tab,
          ),
        );
        return;
      }

      const currentTabs = tabsRef.current;
      const victimPath = pickLruVictimPath(
        currentTabs,
        previousActivePath,
        MAX_FILE_TABS,
      );
      if (victimPath !== null && currentTabs.some((tab) => tab.isDirty)) {
        const choice = await confirmBulkUnsaved();
        if (choice === "cancel") {
          return;
        }
        if (choice === "saveAll") {
          const saved = await saveAllDirtyTabs();
          if (!saved) {
            return;
          }
        }
      }

      openFilePathsRef.current.add(file.path);
      activateFilePath(file.path, forceSourceMode);
      setTabs((latestTabs) => {
        const existing = latestTabs.find((tab) => tab.filePath === file.path);
        if (existing) {
          return latestTabs.map((tab) =>
            tab.filePath === file.path ? { ...tab, lastActiveAt: now } : tab,
          );
        }
        const nextTab: CodeFileTab = {
          content: null,
          errorMessage: null,
          fileName: file.name,
          filePath: file.path,
          isDirty: false,
          isEditable: false,
          isLoading: true,
          lastActiveAt: now,
          savedContent: null,
        };
        const nextVictimPath = pickLruVictimPath(
          latestTabs,
          previousActivePath,
          MAX_FILE_TABS,
        );
        const retained =
          nextVictimPath === null
            ? latestTabs
            : latestTabs.filter((tab) => tab.filePath !== nextVictimPath);
        if (nextVictimPath !== null) {
          openFilePathsRef.current.delete(nextVictimPath);
        }
        return [...retained, nextTab];
      });
      void readProjectWorktreeFile({
        projectId,
        workspacePath: selectedRoot.path,
        filePath: file.path,
      })
        .then((content) => {
          setTabs((currentTabs) =>
            currentTabs.map((tab) => {
              if (tab.filePath !== file.path) return tab;
              const loadedTab = {
                ...tab,
                content,
                errorMessage: null,
                isDirty: false,
                isLoading: false,
                savedContent: content.content,
              };
              return startEditing && canEditCodeFileTab(loadedTab)
                ? { ...loadedTab, isEditable: true }
                : loadedTab;
            }),
          );
        })
        .catch((error: unknown) => {
          setTabs((currentTabs) =>
            currentTabs.map((tab) =>
              tab.filePath === file.path
                ? {
                    ...tab,
                    errorMessage: resolveErrorMessage(error),
                    isLoading: false,
                  }
                : tab,
            ),
          );
        });
    },
    [
      activateFilePath,
      activePathRef,
      confirmBulkUnsaved,
      loadDirectory,
      openFilePathsRef,
      projectId,
      resolveErrorMessage,
      saveAllDirtyTabs,
      selectedRoot,
      setTabs,
      tabsRef,
    ],
  );

  const openMatchFromSearch = useCallback(
    (match: { fileName: string; filePath: string; lineNumber: number }) => {
      void openFile(
        {
          id: match.filePath,
          kind: "file",
          name: match.fileName,
          path: match.filePath,
          isIgnored: false,
          children: [],
        },
        { preferSource: true },
      );
      setRevealRequest({
        filePath: match.filePath,
        lineNumber: match.lineNumber,
        token: Date.now(),
      });
    },
    [openFile, setRevealRequest],
  );

  const closeTabs = useCallback(
    (filePaths: readonly string[]) => {
      const shouldClose = (filePath: string) =>
        filePaths.some((targetPath) =>
          isFileTreePathOrDescendant(filePath, targetPath),
        );
      for (const filePath of openFilePathsRef.current) {
        if (shouldClose(filePath)) {
          openFilePathsRef.current.delete(filePath);
        }
      }
      setTabs((currentTabs) => {
        const remaining = currentTabs.filter(
          (tab) => !shouldClose(tab.filePath),
        );
        const activeFilePath = activePathRef.current;
        if (activeFilePath !== null && shouldClose(activeFilePath)) {
          activateFilePath(remaining[remaining.length - 1]?.filePath ?? null);
        }
        return remaining;
      });
    },
    [activateFilePath, activePathRef, openFilePathsRef, setTabs],
  );

  const createEntry = useCallback(
    async (input: FileTreeEntryCreateInput) => {
      const rootPath = selectedRoot?.path;
      if (!rootPath) return;
      const filePath = buildFileTreeEntryPath(input.directoryPath, input.name);
      const request = { filePath, projectId, workspacePath: rootPath };
      const create =
        input.kind === "directory"
          ? createProjectWorktreeDirectory
          : createProjectWorktreeFile;
      await create(request);
      refreshDirectory(input.directoryPath);
      if (input.kind === "directory") {
        return;
      }
      await openFile(
        {
          id: filePath,
          isIgnored: false,
          kind: "file",
          name: input.name,
          path: filePath,
        },
        { startEditing: true },
      );
    },
    [openFile, projectId, refreshDirectory, selectedRoot?.path],
  );

  const deleteEntry = useCallback(
    async (input: FileTreeEntryDeleteInput) => {
      const rootPath = selectedRoot?.path;
      if (!rootPath) return;
      const targetPath = input.relativePath;
      if (pendingDeletePathsRef.current.has(targetPath)) return;
      pendingDeletePathsRef.current.add(targetPath);
      try {
        const confirmed = await confirm({
          confirmVariant: "destructive",
          message:
            input.kind === "directory"
              ? t("agentsFeature.deleteFolderConfirm", {
                  fileName: input.displayName,
                })
              : t("agentsFeature.deleteFileConfirm", {
                  fileName: input.displayName,
                }),
        });
        if (!confirmed) return;
        await deleteProjectWorktreePath({
          filePath: targetPath,
          projectId,
          workspacePath: rootPath,
        });
        // 用户已显式确认删除该路径：其自身与子孙路径的 tab 直接关闭，不再追未保存确认。
        closeTabs([targetPath]);
        refreshDirectory(parentFileTreeDirectory(targetPath));
      } catch (error) {
        showAlert({ message: getCommandErrorMessage(error, t), type: "error" });
      } finally {
        pendingDeletePathsRef.current.delete(targetPath);
      }
    },
    [
      closeTabs,
      confirm,
      projectId,
      refreshDirectory,
      selectedRoot?.path,
      showAlert,
      t,
    ],
  );

  const transferEntry = useCallback(
    async (input: FileTreePathTransferInput) => {
      const rootPath = selectedRoot?.path;
      if (!rootPath) {
        return;
      }
      const request = {
        destinationPath: input.destinationPath,
        projectId,
        sourcePath: input.sourcePath,
        workspacePath: rootPath,
      };
      if (input.operation === "copy") {
        await copyProjectWorktreePath(request);
        refreshDirectory(input.destinationDirectory);
        return;
      }
      await moveProjectWorktreePath(request);
      setTabs((currentTabs) => {
        const nextTabs = rebaseCodeFileTabs(
          currentTabs,
          input.sourcePath,
          input.destinationPath,
        );
        tabsRef.current = nextTabs;
        return nextTabs;
      });
      openFilePathsRef.current = rebasePathSet(
        openFilePathsRef.current,
        input.sourcePath,
        input.destinationPath,
      );
      const activePath = activePathRef.current;
      if (activePath !== null) {
        const nextActive = rebaseRelativePath(
          activePath,
          input.sourcePath,
          input.destinationPath,
        );
        if (nextActive !== activePath) {
          activePathRef.current = nextActive;
          activateFilePath(nextActive);
        }
      }
      refreshDirectory(input.sourceDirectory);
      if (input.destinationDirectory !== input.sourceDirectory) {
        refreshDirectory(input.destinationDirectory);
      }
    },
    [
      activateFilePath,
      activePathRef,
      openFilePathsRef,
      projectId,
      refreshDirectory,
      selectedRoot?.path,
      setTabs,
      tabsRef,
    ],
  );

  return {
    closeTabs,
    createEntry,
    deleteEntry,
    openFile,
    openMatchFromSearch,
    transferEntry,
  };
}

/** 目标路径自身或其子孙路径（删除目录时要一并关闭子孙路径的 tab）。 */
function isFileTreePathOrDescendant(
  filePath: string,
  targetPath: string,
): boolean {
  return filePath === targetPath || filePath.startsWith(`${targetPath}/`);
}
