import { useState } from "react";

import { useI18n } from "../../shared/i18n/i18n";
import { useTauriEvent } from "../../shared/tauri-event/use-tauri-event";
import {
  buildWorkspaceRemoteProgressView,
  EMPTY_WORKSPACE_REMOTE_PROGRESS,
  reduceWorkspaceRemoteProgress,
  type AccumulatedWorkspaceRemoteProgress,
  type WorkspaceRemoteProgressMode,
  type WorkspaceRemoteProgressView,
} from "../../shared/workspace/workspace-remote-progress-model";
import {
  WORKSPACE_REMOTE_PROGRESS_EVENT,
  isWorkspaceRemoteProgressEvent,
} from "../../shared/workspace/workspace-remote-progress-types";

export interface UseWorkspaceRemoteProgressOptions {
  projectId: number;
  workspacePath: string | null;
  mode: WorkspaceRemoteProgressMode | null;
}

interface ScopedProgressState {
  contextKey: string | null;
  progress: AccumulatedWorkspaceRemoteProgress;
}

const EMPTY_SCOPED_STATE: ScopedProgressState = {
  contextKey: null,
  progress: EMPTY_WORKSPACE_REMOTE_PROGRESS,
};

/**
 * 订阅变更页主 checkout 的 `workspace-remote-progress` 事件，
 * 按 `(projectId, workspacePath, mode)` 严格过滤并在启停或切换时自动复位。
 */
export function useWorkspaceRemoteProgress({
  projectId,
  workspacePath,
  mode,
}: UseWorkspaceRemoteProgressOptions): WorkspaceRemoteProgressView | null {
  const { t } = useI18n();
  const [state, setState] = useState<ScopedProgressState>(EMPTY_SCOPED_STATE);
  const contextKey =
    mode === null ? null : JSON.stringify([projectId, workspacePath, mode]);

  useTauriEvent(WORKSPACE_REMOTE_PROGRESS_EVENT, (payload) => {
    if (mode === null) {
      return;
    }
    if (
      !isWorkspaceRemoteProgressEvent(payload) ||
      payload.projectId !== projectId ||
      payload.workspacePath !== workspacePath
    ) {
      return;
    }
    if (mode !== "sync" && payload.operation !== mode) {
      return;
    }
    setState((prev) => {
      const base =
        prev.contextKey === contextKey
          ? prev.progress
          : EMPTY_WORKSPACE_REMOTE_PROGRESS;
      const next = reduceWorkspaceRemoteProgress(base, payload, mode);
      if (next === base) {
        return prev;
      }
      return { contextKey, progress: next };
    });
  });

  if (state.contextKey !== null && state.contextKey !== contextKey) {
    setState(EMPTY_SCOPED_STATE);
  }

  if (mode === null) {
    return null;
  }

  return buildWorkspaceRemoteProgressView({
    mode,
    progress:
      state.contextKey === contextKey
        ? state.progress
        : EMPTY_WORKSPACE_REMOTE_PROGRESS,
    labels: {
      titlePull: t("changesRemoteProgress.titlePull"),
      titlePush: t("changesRemoteProgress.titlePush"),
      titleSync: t("changesRemoteProgress.titleSync"),
      fetchingRemote: t("changesRemoteProgress.steps.fetchingRemote"),
      fetchingRemoteStatus: t(
        "changesRemoteProgress.steps.fetchingRemoteStatus",
      ),
      fastForwarding: t("changesRemoteProgress.steps.fastForwarding"),
      integratingRemote: t("changesRemoteProgress.steps.integratingRemote"),
      pushingRemote: t("changesRemoteProgress.steps.pushingRemote"),
    },
  });
}
