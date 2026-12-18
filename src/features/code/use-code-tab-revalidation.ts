import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";

import type { useI18n } from "../../shared/i18n/i18n";
import {
  readProjectWorktreeFile,
  type WorkspaceFileContent,
} from "../../shared/workspace/workspace-commands";
import type { CodeFileTab } from "./code-workspace-cache";
import { resolveFileLoadErrorMessage } from "./code-workspace-helpers";

export interface UseCodeTabRevalidationOptions {
  projectId: number;
  workspacePath: string | null;
  fileNotFoundMessage: string;
  activePathRef: MutableRefObject<string | null>;
  tabs: CodeFileTab[];
  tabsRef: MutableRefObject<CodeFileTab[]>;
  setTabs: Dispatch<SetStateAction<CodeFileTab[]>>;
  t: ReturnType<typeof useI18n>["t"];
}

export interface CodeTabRevalidation {
  revalidateOnActivate: (filePath: string) => void;
}

interface PendingRevalidationScope {
  projectId: number;
  workspacePath: string;
  epoch: number;
  paths: Set<string>;
}

interface TabRevalidationResult {
  content: WorkspaceFileContent | null;
  errorMessage: string | null;
}

function applyRevalidatedTab(
  tab: CodeFileTab,
  result: TabRevalidationResult,
): CodeFileTab {
  if (tab.isDirty) {
    return { ...tab, isLoading: false };
  }
  return {
    ...tab,
    content: result.content,
    errorMessage: result.errorMessage,
    isDirty: false,
    isLoading: false,
    savedContent: result.content?.content ?? null,
  };
}

/**
 * 代码区 Tab 复检：重挂载或切换工作区根时仅立即复检当前 `activePath`，其余打开的后台
 * Tab 路径暂存于 `pendingRevalidatePathsRef`，等到用户真正切到该 Tab 时再按需单次复检；
 * `isDirty` Tab 跳过 `readProjectWorktreeFile` 盲读，仅确保 `isLoading: false`。
 */
export function useCodeTabRevalidation({
  projectId,
  workspacePath,
  fileNotFoundMessage,
  activePathRef,
  tabs,
  tabsRef,
  setTabs,
  t,
}: UseCodeTabRevalidationOptions): CodeTabRevalidation {
  const pendingRevalidatePathsRef = useRef<PendingRevalidationScope | null>(
    null,
  );
  const revalidationEpochRef = useRef(0);
  const errorContextRef = useRef({ fileNotFoundMessage, t });

  useEffect(() => {
    errorContextRef.current = { fileNotFoundMessage, t };
  }, [fileNotFoundMessage, t]);

  const revalidateTab = useCallback(
    (
      filePath: string,
      targetProjectId: number,
      targetWorkspacePath: string,
      epoch: number,
    ) => {
      const targetTab = tabsRef.current.find(
        (tab) => tab.filePath === filePath,
      );
      if (!targetTab) {
        return;
      }
      if (targetTab.isDirty) {
        setTabs((currentTabs) =>
          currentTabs.map((item) =>
            item.filePath === filePath ? { ...item, isLoading: false } : item,
          ),
        );
        return;
      }

      void (async (): Promise<TabRevalidationResult> => {
        try {
          const content = await readProjectWorktreeFile({
            projectId: targetProjectId,
            workspacePath: targetWorkspacePath,
            filePath,
          });
          return { content, errorMessage: null };
        } catch (error) {
          const { fileNotFoundMessage: notFoundMsg, t: translate } =
            errorContextRef.current;
          return {
            content: null,
            errorMessage: resolveFileLoadErrorMessage(
              error,
              notFoundMsg,
              translate,
            ),
          };
        }
      })().then((result) => {
        if (revalidationEpochRef.current !== epoch) {
          return;
        }
        setTabs((currentTabs) =>
          currentTabs.map((item) =>
            item.filePath === filePath
              ? applyRevalidatedTab(item, result)
              : item,
          ),
        );
      });
    },
    [setTabs, tabsRef],
  );

  useEffect(() => {
    const epoch = revalidationEpochRef.current;
    const currentTabs = tabsRef.current;
    if (!workspacePath) {
      pendingRevalidatePathsRef.current = null;
      return () => {
        revalidationEpochRef.current += 1;
        pendingRevalidatePathsRef.current = null;
      };
    }

    const currentActivePath = activePathRef.current;
    const pendingPaths = new Set<string>();
    for (const tab of currentTabs) {
      if (tab.filePath === currentActivePath) {
        revalidateTab(tab.filePath, projectId, workspacePath, epoch);
      } else {
        pendingPaths.add(tab.filePath);
      }
    }
    pendingRevalidatePathsRef.current = {
      projectId,
      workspacePath,
      epoch,
      paths: pendingPaths,
    };

    return () => {
      revalidationEpochRef.current += 1;
      pendingRevalidatePathsRef.current = null;
    };
  }, [activePathRef, projectId, revalidateTab, tabsRef, workspacePath]);

  useEffect(() => {
    const scope = pendingRevalidatePathsRef.current;
    if (!scope) {
      return;
    }
    for (const path of scope.paths) {
      if (!tabs.some((tab) => tab.filePath === path)) {
        scope.paths.delete(path);
      }
    }
  }, [tabs]);

  const revalidateOnActivate = useCallback(
    (filePath: string) => {
      const scope = pendingRevalidatePathsRef.current;
      if (!scope || !scope.paths.delete(filePath)) {
        return;
      }
      revalidateTab(
        filePath,
        scope.projectId,
        scope.workspacePath,
        scope.epoch,
      );
    },
    [revalidateTab],
  );

  return { revalidateOnActivate };
}
