import {
  useCallback,
  useLayoutEffect,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";

import type { SessionAttentionInteractionSource } from "../../features/agents/session-pane/session-attention-interaction";
import type { ChangedSourceFileOpenRequest } from "../../features/changes/changes-activity";
import type { SourceFileOpenRequest } from "../../features/code/use-consume-source-file-open-request";
import { readIssueMirrorView } from "../../features/issues/issue-board-list-model";
import { listIssues } from "../../features/issues/issue-commands";
import type { CreateProjectDialogDraft } from "../../features/project/create-project-dialog";
import type { UnifiedSettingsSection } from "../../features/settings/unified-settings-types";
import type { StudioSection } from "../../features/studio/studio-types";
import type {
  SingleWindowPrimaryView,
  SingleWindowQuickJumpTarget,
} from "./single-window-types";

/** 比较两个数字集合内容是否完全一致。 */
export function areIdSetsEqual(
  a: ReadonlySet<number>,
  b: ReadonlySet<number>,
): boolean {
  return a.size === b.size && [...a].every((id) => b.has(id));
}

export interface WorkflowBridgeIdSetsSnapshot {
  externalWaitingIds: ReadonlySet<number>;
  externalSoftTriggerIds: ReadonlySet<number>;
  hiddenWorkflowSessionIds: ReadonlySet<number>;
}

const EMPTY_ID_SET: ReadonlySet<number> = new Set<number>();
const EMPTY_WORKFLOW_BRIDGE_ID_SETS: WorkflowBridgeIdSetsSnapshot = {
  externalWaitingIds: EMPTY_ID_SET,
  externalSoftTriggerIds: EMPTY_ID_SET,
  hiddenWorkflowSessionIds: EMPTY_ID_SET,
};

/** 创建工作流桥接集合同步 store，通过 `useSyncExternalStore` 避免 render 期或 effect 内直接 `setState`。 */
export function createWorkflowBridgeIdSetsStore() {
  let snapshot: WorkflowBridgeIdSetsSnapshot = EMPTY_WORKFLOW_BRIDGE_ID_SETS;
  const listeners = new Set<() => void>();

  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot(): WorkflowBridgeIdSetsSnapshot {
      return snapshot;
    },
    getServerSnapshot(): WorkflowBridgeIdSetsSnapshot {
      return EMPTY_WORKFLOW_BRIDGE_ID_SETS;
    },
    update(
      externalWaitingIds: ReadonlySet<number>,
      externalSoftTriggerIds: ReadonlySet<number>,
      hiddenWorkflowSessionIds: ReadonlySet<number>,
    ): void {
      const nextWaiting = areIdSetsEqual(
        snapshot.externalWaitingIds,
        externalWaitingIds,
      )
        ? snapshot.externalWaitingIds
        : externalWaitingIds;
      const nextSoft = areIdSetsEqual(
        snapshot.externalSoftTriggerIds,
        externalSoftTriggerIds,
      )
        ? snapshot.externalSoftTriggerIds
        : externalSoftTriggerIds;
      const nextHidden = areIdSetsEqual(
        snapshot.hiddenWorkflowSessionIds,
        hiddenWorkflowSessionIds,
      )
        ? snapshot.hiddenWorkflowSessionIds
        : hiddenWorkflowSessionIds;
      if (
        nextWaiting === snapshot.externalWaitingIds &&
        nextSoft === snapshot.externalSoftTriggerIds &&
        nextHidden === snapshot.hiddenWorkflowSessionIds
      ) {
        return;
      }
      snapshot = {
        externalWaitingIds: nextWaiting,
        externalSoftTriggerIds: nextSoft,
        hiddenWorkflowSessionIds: nextHidden,
      };
      for (const listener of Array.from(listeners)) {
        listener();
      }
    },
  };
}

/** 加载指定项目的本地 Issue 概要列表，供工作流提升选择使用。 */
export async function loadLocalIssuesForPromote(projectId: number) {
  const response = await listIssues({ projectId });
  return response.issues.map((issue) => ({
    id: issue.id,
    number: issue.number,
    title: issue.title,
    status: issue.status,
    source: readIssueMirrorView(issue).source,
  }));
}

export interface UseSingleWindowWorkbenchCallbacksOptions {
  isAppWindowFocusedRef: Readonly<{ current: boolean }>;
  emitConfirmScrollById: (sessionId: number) => Set<number>;
  markSessionAttentionRead: (sessionId: number) => void;
  acknowledgeCompleted: (sessionId: number) => void;
  handleOpenSessionById: (sessionId: number) => Promise<void>;
  openStudioSection: (section: StudioSection) => void;
  openSettingsSection: (section: UnifiedSettingsSection) => void;
  setCreateProjectDraft: Dispatch<
    SetStateAction<CreateProjectDialogDraft | null>
  >;
  dismissNoticeError: () => void;
  jumpToProjectView: (
    projectId: number,
    target: SingleWindowQuickJumpTarget,
  ) => void;
  setQuickJumpOpen: Dispatch<SetStateAction<boolean>>;
  handleSelectPrimaryView: (view: SingleWindowPrimaryView) => void;
  sourceFileRequestIdRef: MutableRefObject<number>;
  setSourceFileOpenRequest: Dispatch<
    SetStateAction<SourceFileOpenRequest | null>
  >;
}

/** 集中维护单窗口工作台壳层的稳定事件回调与非渲染焦点交互读取。 */
export function useSingleWindowWorkbenchCallbacks({
  isAppWindowFocusedRef,
  emitConfirmScrollById,
  markSessionAttentionRead,
  acknowledgeCompleted,
  handleOpenSessionById,
  openStudioSection,
  openSettingsSection,
  setCreateProjectDraft,
  dismissNoticeError,
  jumpToProjectView,
  setQuickJumpOpen,
  handleSelectPrimaryView,
  sourceFileRequestIdRef,
  setSourceFileOpenRequest,
}: UseSingleWindowWorkbenchCallbacksOptions) {
  const paneInteractionRef = useRef({
    emitConfirmScrollById,
    markSessionAttentionRead,
    acknowledgeCompleted,
  });
  const handleOpenSessionByIdRef = useRef(handleOpenSessionById);

  useLayoutEffect(() => {
    paneInteractionRef.current = {
      emitConfirmScrollById,
      markSessionAttentionRead,
      acknowledgeCompleted,
    };
    handleOpenSessionByIdRef.current = handleOpenSessionById;
  }, [
    acknowledgeCompleted,
    emitConfirmScrollById,
    handleOpenSessionById,
    markSessionAttentionRead,
  ]);

  const handleSessionPaneInteraction = useCallback(
    (sessionId: number, source: SessionAttentionInteractionSource) => {
      const current = paneInteractionRef.current;
      if (source === "pointer" && !isAppWindowFocusedRef.current) {
        current.emitConfirmScrollById(sessionId);
      }
      current.markSessionAttentionRead(sessionId);
      current.acknowledgeCompleted(sessionId);
    },
    [isAppWindowFocusedRef],
  );

  const handleToggleQuickJump = useCallback(() => {
    setQuickJumpOpen((current) => !current);
  }, [setQuickJumpOpen]);

  const handleQuickJumpSelect = useCallback(
    (projectId: number, target: SingleWindowQuickJumpTarget) => {
      jumpToProjectView(projectId, target);
      setQuickJumpOpen(false);
    },
    [jumpToProjectView, setQuickJumpOpen],
  );

  const handleOpenChangedSourceFile = useCallback(
    (request: ChangedSourceFileOpenRequest) => {
      sourceFileRequestIdRef.current += 1;
      setSourceFileOpenRequest({
        filePath: request.filePath,
        requestId: sourceFileRequestIdRef.current,
        workspacePath: request.workspacePath,
      });
      handleSelectPrimaryView("code");
    },
    [handleSelectPrimaryView, setSourceFileOpenRequest, sourceFileRequestIdRef],
  );

  const handleOpenDraftSettings = useCallback(() => {
    openStudioSection("agents");
  }, [openStudioSection]);

  const handleOpenAgentSession = useCallback((sessionId: number) => {
    void handleOpenSessionByIdRef.current(sessionId);
  }, []);

  const handleOpenProjectSettingsLabels = useCallback(() => {
    openStudioSection("labels");
  }, [openStudioSection]);

  const handleOpenProjectSettings = useCallback(() => {
    openSettingsSection("project-issues");
  }, [openSettingsSection]);

  const handleCloseCreateProjectDraft = useCallback(() => {
    setCreateProjectDraft(null);
  }, [setCreateProjectDraft]);

  const handleDismissNoticeError = useCallback(() => {
    dismissNoticeError();
  }, [dismissNoticeError]);

  return {
    handleSessionPaneInteraction,
    handleToggleQuickJump,
    handleQuickJumpSelect,
    handleOpenChangedSourceFile,
    handleOpenDraftSettings,
    handleOpenAgentSession,
    handleOpenProjectSettingsLabels,
    handleOpenProjectSettings,
    handleCloseCreateProjectDraft,
    handleDismissNoticeError,
  };
}
