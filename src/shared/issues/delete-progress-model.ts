import type { TFunction } from "i18next";

import type { StepProgressItem } from "../../components/ui/step-progress-dialog";
import type {
  DeleteProgressEvent,
  DeleteProgressPhase,
  DeleteProgressScope,
} from "./delete-progress-events";

export interface DeleteProgressLabels {
  titles: Record<DeleteProgressScope, string>;
  steps: Record<DeleteProgressScope, Record<DeleteProgressPhase, string>>;
}

export interface AccumulatedDeleteProgress {
  scope: DeleteProgressScope | null;
  steps: DeleteProgressPhase[];
  activePhase: DeleteProgressPhase | null;
  detailsByPhase: Partial<Record<DeleteProgressPhase, string>>;
}

export interface DeleteProgressView {
  title: string;
  steps: StepProgressItem[];
  activeStepIndex: number;
}

export const EMPTY_DELETE_PROGRESS: AccumulatedDeleteProgress = {
  scope: null,
  steps: [],
  activePhase: null,
  detailsByPhase: {},
};

function areStepsEqual(
  left: readonly DeleteProgressPhase[],
  right: readonly DeleteProgressPhase[],
): boolean {
  return (
    left.length === right.length &&
    left.every((phase, index) => phase === right[index])
  );
}

/**
 * 纯函数归约 `delete-progress` 事件：忽略不在 `steps` 内的非法 phase、
 * `steps` 变更时重置累积态、同 `steps` 内单调前进并持久化累积 `detailsByPhase`，
 * 无变化时返回原引用。
 */
export function reduceDeleteProgress(
  prev: AccumulatedDeleteProgress,
  event: DeleteProgressEvent,
): AccumulatedDeleteProgress {
  const eventIndex = event.steps.indexOf(event.phase);
  if (eventIndex === -1) {
    return prev;
  }

  if (prev.activePhase === null || !areStepsEqual(prev.steps, event.steps)) {
    return {
      scope: event.scope,
      steps: [...event.steps],
      activePhase: event.phase,
      detailsByPhase:
        event.detail !== undefined ? { [event.phase]: event.detail } : {},
    };
  }

  const prevIndex = prev.steps.indexOf(prev.activePhase);
  if (eventIndex < prevIndex) {
    return prev;
  }

  const prevDetail = prev.detailsByPhase[event.phase];
  const hasDetailUpdate =
    event.detail !== undefined && event.detail !== prevDetail;
  const activeChanged = prev.activePhase !== event.phase;
  const scopeChanged = prev.scope !== event.scope;

  if (!activeChanged && !hasDetailUpdate && !scopeChanged) {
    return prev;
  }

  return {
    scope: event.scope,
    steps: prev.steps,
    activePhase: event.phase,
    detailsByPhase: hasDetailUpdate
      ? { ...prev.detailsByPhase, [event.phase]: event.detail }
      : prev.detailsByPhase,
  };
}

export function createDeleteProgressLabels(t: TFunction): DeleteProgressLabels {
  const deletingRemoteHost = t("deleteProgress.steps.deletingRemoteHost");
  const cleaningWorktree = t("deleteProgress.steps.cleaningWorktree");
  const cleaningStorage = t("deleteProgress.steps.cleaningStorage");

  return {
    titles: {
      standalone_session: t("deleteProgress.titles.standaloneSession"),
      issue: t("deleteProgress.titles.issue"),
    },
    steps: {
      standalone_session: {
        deleting_remote_host: deletingRemoteHost,
        stopping_runtime: t("deleteProgress.steps.stoppingSessionRuntime"),
        cleaning_worktree: cleaningWorktree,
        deleting_record: t("deleteProgress.steps.deletingSessionRecord"),
        cleaning_storage: cleaningStorage,
      },
      issue: {
        deleting_remote_host: deletingRemoteHost,
        stopping_runtime: t("deleteProgress.steps.stoppingIssueRuntime"),
        cleaning_worktree: cleaningWorktree,
        deleting_record: t("deleteProgress.steps.deletingIssueRecord"),
        cleaning_storage: cleaningStorage,
      },
    },
  };
}

export function buildDeleteProgressView(
  progress: AccumulatedDeleteProgress,
  labels: DeleteProgressLabels,
): DeleteProgressView | null {
  if (
    progress.scope === null ||
    progress.steps.length === 0 ||
    progress.activePhase === null
  ) {
    return null;
  }
  const activeStepIndex = progress.steps.indexOf(progress.activePhase);
  const scope = progress.scope;
  return {
    title: labels.titles[scope],
    activeStepIndex,
    steps: progress.steps.map((phase, index) => {
      const detail = progress.detailsByPhase[phase];
      return {
        key: phase,
        label: labels.steps[scope][phase],
        detail,
        fullDetail: detail,
        status:
          index < activeStepIndex
            ? "done"
            : index === activeStepIndex
              ? "active"
              : "pending",
      };
    }),
  };
}
