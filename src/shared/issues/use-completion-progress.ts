import { useCallback, useMemo, useState } from "react";

import type { StepProgressItem } from "../../components/ui/step-progress-dialog";
import { useI18n } from "../i18n/i18n";
import { useTauriEvent } from "../tauri-event/use-tauri-event";
import {
  buildCompletionProgressView,
  createCompletionProgressLabels,
  EMPTY_COMPLETION_PROGRESS,
  reduceCompletionProgress,
  type AccumulatedCompletionProgress,
} from "./completion-progress-model";
import {
  COMPLETION_PROGRESS_EVENT,
  isCompletionProgressEvent,
  type CompletionProgressScope,
} from "./completion-progress-types";

export interface UseCompletionProgressOptions {
  scope: CompletionProgressScope;
  projectId: number | null;
  issueId?: number | null;
  sessionId?: number | null;
  active: boolean;
  isWaitingAutoCommit?: boolean;
}

export interface UseCompletionProgressResult {
  title: string | null;
  steps: StepProgressItem[];
  activeStepIndex: number;
  isWaitingAutoCommit: boolean;
  dismissed: boolean;
  dismiss: () => void;
  reset: () => void;
}

interface ScopedCompletionProgressState {
  contextKey: string | null;
  progress: AccumulatedCompletionProgress;
}

const EMPTY_SCOPED_STATE: ScopedCompletionProgressState = {
  contextKey: null,
  progress: EMPTY_COMPLETION_PROGRESS,
};

/**
 * 订阅 `completion-progress` 事件，按 `(scope, projectId, issueId?, sessionId?)`
 * 严格过滤；支持 `A -> B -> A` 自动复位、`reset()` 及仅在 `waiting_auto_commit`
 * 生效的受控 `dismiss`。
 */
export function useCompletionProgress({
  scope,
  projectId,
  issueId,
  sessionId,
  active,
  isWaitingAutoCommit,
}: UseCompletionProgressOptions): UseCompletionProgressResult {
  const { t } = useI18n();
  const [state, setState] =
    useState<ScopedCompletionProgressState>(EMPTY_SCOPED_STATE);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const resolvedIssueId = issueId ?? null;
  const resolvedSessionId = sessionId ?? null;
  const waiting = Boolean(isWaitingAutoCommit);

  const contextKey =
    active && projectId != null
      ? JSON.stringify([scope, projectId, resolvedIssueId, resolvedSessionId])
      : null;

  const labels = useMemo(() => createCompletionProgressLabels(t), [t]);

  useTauriEvent(COMPLETION_PROGRESS_EVENT, (payload) => {
    if (
      contextKey === null ||
      !isCompletionProgressEvent(payload) ||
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
        prev.contextKey === contextKey
          ? prev.progress
          : EMPTY_COMPLETION_PROGRESS;
      const next = reduceCompletionProgress(base, payload);
      if (next === base) {
        return prev;
      }
      return { contextKey, progress: next };
    });
  });

  if (state.contextKey !== null && state.contextKey !== contextKey) {
    setState(EMPTY_SCOPED_STATE);
  }
  const activeDismissedKey =
    waiting && dismissedKey === contextKey ? dismissedKey : null;
  if (dismissedKey !== null && activeDismissedKey === null) {
    setDismissedKey(null);
  }

  const dismiss = useCallback(() => {
    if (!waiting) {
      return;
    }
    setDismissedKey(contextKey);
  }, [contextKey, waiting]);

  const reset = useCallback(() => {
    setState(EMPTY_SCOPED_STATE);
    setDismissedKey(null);
  }, []);

  const view = buildCompletionProgressView(
    state.contextKey === contextKey
      ? state.progress
      : EMPTY_COMPLETION_PROGRESS,
    labels,
  );
  const dismissed = activeDismissedKey !== null;

  return {
    title: view?.title ?? null,
    steps: view?.steps ?? [],
    activeStepIndex: view?.activeStepIndex ?? 0,
    isWaitingAutoCommit: waiting,
    dismissed,
    dismiss,
    reset,
  };
}
