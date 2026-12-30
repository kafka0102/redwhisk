import { useCallback, useMemo, useState } from "react";

import type { StepProgressItem } from "../../components/ui/step-progress-dialog";
import { useI18n } from "../i18n/i18n";
import { useTauriEvent } from "../tauri-event/use-tauri-event";
import {
  DELETE_PROGRESS_EVENT,
  isDeleteProgressEvent,
  type DeleteProgressScope,
} from "./delete-progress-events";
import {
  buildDeleteProgressView,
  createDeleteProgressLabels,
  EMPTY_DELETE_PROGRESS,
  reduceDeleteProgress,
  type AccumulatedDeleteProgress,
} from "./delete-progress-model";

export interface UseDeleteProgressOptions {
  scope: DeleteProgressScope;
  projectId: number | null;
  issueId?: number | null;
  sessionId?: number | null;
  active: boolean;
}

export interface UseDeleteProgressResult {
  title: string | null;
  steps: StepProgressItem[];
  activeStepIndex: number;
  reset: () => void;
}

interface ScopedDeleteProgressState {
  contextKey: string | null;
  progress: AccumulatedDeleteProgress;
}

const EMPTY_SCOPED_STATE: ScopedDeleteProgressState = {
  contextKey: null,
  progress: EMPTY_DELETE_PROGRESS,
};

/**
 * 订阅 `delete-progress` 事件，按 `(scope, projectId, issueId?, sessionId?)`
 * 严格过滤；支持 `A -> B -> A` 自动复位与 `reset()` 立即清空。
 */
export function useDeleteProgress({
  scope,
  projectId,
  issueId,
  sessionId,
  active,
}: UseDeleteProgressOptions): UseDeleteProgressResult {
  const { t } = useI18n();
  const [state, setState] =
    useState<ScopedDeleteProgressState>(EMPTY_SCOPED_STATE);
  const resolvedIssueId = issueId ?? null;
  const resolvedSessionId = sessionId ?? null;

  const contextKey =
    active && projectId != null
      ? JSON.stringify([scope, projectId, resolvedIssueId, resolvedSessionId])
      : null;

  const labels = useMemo(() => createDeleteProgressLabels(t), [t]);

  useTauriEvent(DELETE_PROGRESS_EVENT, (payload) => {
    if (
      contextKey === null ||
      !isDeleteProgressEvent(payload) ||
      payload.scope !== scope ||
      payload.projectId !== projectId
    ) {
      return;
    }
    if (scope === "standalone_session") {
      if (payload.sessionId !== resolvedSessionId) {
        return;
      }
    } else if (payload.issueId !== resolvedIssueId) {
      return;
    }
    setState((prev) => {
      const base =
        prev.contextKey === contextKey ? prev.progress : EMPTY_DELETE_PROGRESS;
      const next = reduceDeleteProgress(base, payload);
      if (next === base) {
        return prev;
      }
      return { contextKey, progress: next };
    });
  });

  if (state.contextKey !== null && state.contextKey !== contextKey) {
    setState(EMPTY_SCOPED_STATE);
  }

  const reset = useCallback(() => {
    setState(EMPTY_SCOPED_STATE);
  }, []);

  const view = buildDeleteProgressView(
    state.contextKey === contextKey ? state.progress : EMPTY_DELETE_PROGRESS,
    labels,
  );

  return {
    title: view?.title ?? null,
    steps: view?.steps ?? [],
    activeStepIndex: view?.activeStepIndex ?? 0,
    reset,
  };
}
