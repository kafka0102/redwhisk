import { useEffect, useRef } from "react";

import type {
  CodeWorkspaceRoot,
  WorkspaceFileTreeNode,
} from "../../shared/workspace/workspace-commands";

/** 应用壳交给代码 Activity 的一次性打开请求。requestId 变化才会再次生效。 */
export interface SourceFileOpenRequest {
  filePath: string;
  requestId: number;
  workspacePath: string;
}

interface ConsumeSourceFileOpenRequestOptions {
  activeRootPath: string | null;
  openFile: (file: WorkspaceFileTreeNode) => Promise<void> | void;
  request: SourceFileOpenRequest | null;
  roots: CodeWorkspaceRoot[];
  selectRootWithConfirm: (root: CodeWorkspaceRoot) => Promise<boolean>;
}

interface PendingSourceFileOpen {
  filePath: string;
  workspacePath: string;
}

/**
 * 已消费的 requestId。代码 Activity 离开后组件会卸载，不能只记在 ref 里，
 * 否则应用壳仍保留的同一次请求会在再次进入时重放。
 */
let consumedSourceFileOpenRequestId: number | null = null;

export function resetConsumedSourceFileOpenRequestForTests(): void {
  consumedSourceFileOpenRequestId = null;
}

export function useConsumeSourceFileOpenRequest({
  activeRootPath,
  openFile,
  request,
  roots,
  selectRootWithConfirm,
}: ConsumeSourceFileOpenRequestOptions): void {
  const openFileRef = useRef(openFile);
  const pendingRef = useRef<PendingSourceFileOpen | null>(null);
  const selectRootWithConfirmRef = useRef(selectRootWithConfirm);

  useEffect(() => {
    openFileRef.current = openFile;
    selectRootWithConfirmRef.current = selectRootWithConfirm;
  });

  useEffect(() => {
    if (
      request == null ||
      consumedSourceFileOpenRequestId === request.requestId
    ) {
      return;
    }
    const root = roots.find((item) => item.path === request.workspacePath);
    if (root == null) {
      consumedSourceFileOpenRequestId = request.requestId;
      return;
    }
    consumedSourceFileOpenRequestId = request.requestId;
    const filePath = request.filePath;
    if (root.path !== activeRootPath) {
      pendingRef.current = { filePath, workspacePath: root.path };
      void selectRootWithConfirmRef.current(root).then((switched) => {
        if (
          !switched &&
          pendingRef.current?.workspacePath === root.path &&
          pendingRef.current.filePath === filePath
        ) {
          pendingRef.current = null;
        }
      });
      return;
    }
    void Promise.resolve().then(() => {
      void openFileRef.current(sourceFileTreeNode(filePath));
    });
  }, [activeRootPath, request, roots]);

  useEffect(() => {
    const pending = pendingRef.current;
    if (pending == null || pending.workspacePath !== activeRootPath) {
      return;
    }
    pendingRef.current = null;
    const filePath = pending.filePath;
    void Promise.resolve().then(() => {
      void openFileRef.current(sourceFileTreeNode(filePath));
    });
  }, [activeRootPath]);
}

function sourceFileTreeNode(filePath: string): WorkspaceFileTreeNode {
  const name = filePath.slice(filePath.lastIndexOf("/") + 1);
  return {
    id: filePath,
    isIgnored: false,
    kind: "file",
    name,
    path: filePath,
  };
}
