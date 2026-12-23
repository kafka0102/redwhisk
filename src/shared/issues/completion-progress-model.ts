import type { TFunction } from "i18next";

import type { StepProgressItem } from "../../components/ui/step-progress-dialog";
import type {
  CompletionNoMergeReason,
  CompletionProgressEvent,
  CompletionProgressPhase,
  CompletionProgressRoute,
} from "./completion-progress-types";

export interface CompletionProgressLabels {
  titles: Record<CompletionProgressRoute, string>;
  steps: Record<CompletionProgressPhase, string>;
  noMergeReasons: Record<CompletionNoMergeReason, string>;
}

export interface AccumulatedCompletionProgress {
  route: CompletionProgressRoute | null;
  steps: CompletionProgressPhase[];
  activePhase: CompletionProgressPhase | null;
  detailsByPhase: Partial<Record<CompletionProgressPhase, string>>;
  noMergeReason: CompletionNoMergeReason | undefined;
}

export interface CompletionProgressView {
  title: string;
  steps: StepProgressItem[];
  activeStepIndex: number;
}

export const EMPTY_COMPLETION_PROGRESS: AccumulatedCompletionProgress = {
  route: null,
  steps: [],
  activePhase: null,
  detailsByPhase: {},
  noMergeReason: undefined,
};

function areStepsEqual(
  left: readonly CompletionProgressPhase[],
  right: readonly CompletionProgressPhase[],
): boolean {
  return (
    left.length === right.length &&
    left.every((phase, index) => phase === right[index])
  );
}

export function reduceCompletionProgress(
  prev: AccumulatedCompletionProgress,
  event: CompletionProgressEvent,
): AccumulatedCompletionProgress {
  const eventIndex = event.steps.indexOf(event.phase);
  if (eventIndex === -1) {
    return prev;
  }

  if (prev.activePhase === null || !areStepsEqual(prev.steps, event.steps)) {
    return {
      route: event.route,
      steps: [...event.steps],
      activePhase: event.phase,
      detailsByPhase:
        event.detail !== undefined ? { [event.phase]: event.detail } : {},
      noMergeReason: event.noMergeReason,
    };
  }

  const prevIndex = prev.steps.indexOf(prev.activePhase);
  if (eventIndex < prevIndex) {
    return prev;
  }

  const prevDetail = prev.detailsByPhase[event.phase];
  const hasDetailUpdate =
    event.detail !== undefined && event.detail !== prevDetail;
  const nextNoMergeReason = event.noMergeReason ?? prev.noMergeReason;
  const reasonChanged = nextNoMergeReason !== prev.noMergeReason;
  const activeChanged = prev.activePhase !== event.phase;
  const routeChanged = prev.route !== event.route;

  if (!activeChanged && !hasDetailUpdate && !reasonChanged && !routeChanged) {
    return prev;
  }

  return {
    route: event.route,
    steps: prev.steps,
    activePhase: event.phase,
    detailsByPhase: hasDetailUpdate
      ? { ...prev.detailsByPhase, [event.phase]: event.detail }
      : prev.detailsByPhase,
    noMergeReason: nextNoMergeReason,
  };
}

export function createCompletionProgressLabels(
  t: TFunction,
): CompletionProgressLabels {
  return {
    titles: {
      merge_to_base: t("completionProgress.titles.mergeToBase"),
      no_merge: t("completionProgress.titles.noMerge"),
      open_pull_request: t("completionProgress.titles.openPullRequest"),
      remote_close_only: t("completionProgress.titles.remoteCloseOnly"),
      standalone_worktree: t("completionProgress.titles.standaloneWorktree"),
    },
    steps: {
      detecting_workspace: t("completionProgress.steps.detectingWorkspace"),
      discarding_changes: t("completionProgress.steps.discardingChanges"),
      merging_worktree: t("completionProgress.steps.mergingWorktree"),
      cleaning_worktree: t("completionProgress.steps.cleaningWorktree"),
      pushing_branch: t("completionProgress.steps.pushingBranch"),
      publishing_change_request: t(
        "completionProgress.steps.publishingChangeRequest",
      ),
      closing_remote_issue: t("completionProgress.steps.closingRemoteIssue"),
      archiving_and_completing: t(
        "completionProgress.steps.archivingAndCompleting",
      ),
      committing_completion: t("completionProgress.steps.committingCompletion"),
    },
    noMergeReasons: {
      current_branch: t("completionProgress.noMergeReasons.currentBranch"),
      no_new_commits: t("completionProgress.noMergeReasons.noNewCommits"),
      keep_external_worktree: t(
        "completionProgress.noMergeReasons.keepExternalWorktree",
      ),
      already_merged: t("completionProgress.noMergeReasons.alreadyMerged"),
    },
  };
}

function resolvePhaseDetail(
  phase: CompletionProgressPhase,
  progress: AccumulatedCompletionProgress,
  labels: CompletionProgressLabels,
): string | undefined {
  const rawDetail = progress.detailsByPhase[phase];
  if (phase === "detecting_workspace" && progress.noMergeReason) {
    const reasonText = labels.noMergeReasons[progress.noMergeReason];
    return rawDetail ? `${reasonText} (${rawDetail})` : reasonText;
  }
  return rawDetail;
}

export function buildCompletionProgressView(
  progress: AccumulatedCompletionProgress,
  labels: CompletionProgressLabels,
): CompletionProgressView | null {
  if (
    progress.route === null ||
    progress.steps.length === 0 ||
    progress.activePhase === null
  ) {
    return null;
  }
  const activeStepIndex = progress.steps.indexOf(progress.activePhase);
  return {
    title: labels.titles[progress.route],
    activeStepIndex,
    steps: progress.steps.map((phase, index) => ({
      key: phase,
      label: labels.steps[phase],
      detail: resolvePhaseDetail(phase, progress, labels),
      status:
        index < activeStepIndex
          ? "done"
          : index === activeStepIndex
            ? "active"
            : "pending",
    })),
  };
}

export function buildWaitingAutoCommitView(
  t: TFunction,
): CompletionProgressView {
  return {
    title: t("completionProgress.titles.waitingAutoCommit"),
    activeStepIndex: 0,
    steps: [
      {
        key: "waiting_auto_commit",
        label: t("completionProgress.steps.waitingAutoCommit"),
        detail: t("completionProgress.details.waitingAutoCommit"),
        status: "active",
      },
    ],
  };
}

export function buildReviewTransitionView(
  t: TFunction,
): CompletionProgressView {
  return {
    title: t("completionProgress.titles.noMerge"),
    activeStepIndex: 0,
    steps: [
      {
        key: "detecting_workspace",
        label: t("completionProgress.steps.detectingWorkspace"),
        detail: t("completionProgress.details.preparingReview"),
        status: "active",
      },
    ],
  };
}
