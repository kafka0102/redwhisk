import type { StepProgressItem } from "../../components/ui/step-progress-dialog";
import type {
  WorkspaceRemoteProgressEvent,
  WorkspaceRemoteProgressPhase,
} from "../../shared/workspace/workspace-remote-progress-types";

export type WorkspaceRemoteProgressMode = "pull" | "push" | "sync";

export interface WorkspaceRemoteProgressLabels {
  titlePull: string;
  titlePush: string;
  titleSync: string;
  fetchingRemote: string;
  fetchingRemoteStatus: string;
  fastForwarding: string;
  integratingRemote: string;
  pushingRemote: string;
}

export interface AccumulatedWorkspaceRemoteProgress {
  steps: WorkspaceRemoteProgressPhase[];
  activePhase: WorkspaceRemoteProgressPhase | null;
  detailsByPhase: Partial<Record<WorkspaceRemoteProgressPhase, string>>;
}

export interface WorkspaceRemoteProgressView {
  title: string;
  steps: StepProgressItem[];
  activeIndex: number;
}

export const EMPTY_WORKSPACE_REMOTE_PROGRESS: AccumulatedWorkspaceRemoteProgress =
  {
    steps: [],
    activePhase: null,
    detailsByPhase: {},
  };

const SYNC_FIXED_STEPS: readonly WorkspaceRemoteProgressPhase[] = [
  "fetching_remote",
  "integrating_remote",
  "pushing_remote",
];

function resolveNextSteps(
  prevSteps: WorkspaceRemoteProgressPhase[],
  eventSteps: readonly WorkspaceRemoteProgressPhase[],
  mode: WorkspaceRemoteProgressMode,
): { steps: WorkspaceRemoteProgressPhase[]; changed: boolean } {
  if (mode === "sync") {
    return prevSteps.length === 0
      ? { steps: [...SYNC_FIXED_STEPS], changed: true }
      : { steps: prevSteps, changed: false };
  }
  if (eventSteps.length > prevSteps.length) {
    return { steps: [...eventSteps], changed: true };
  }
  return { steps: prevSteps, changed: false };
}

export function reduceWorkspaceRemoteProgress(
  prev: AccumulatedWorkspaceRemoteProgress,
  event: WorkspaceRemoteProgressEvent,
  mode: WorkspaceRemoteProgressMode,
): AccumulatedWorkspaceRemoteProgress {
  if (mode === "sync") {
    if (event.operation === "push" && event.phase === "fetching_remote") {
      return prev;
    }
  } else if (event.operation !== mode) {
    return prev;
  }

  const { steps: nextSteps, changed: stepsChanged } = resolveNextSteps(
    prev.steps,
    event.steps,
    mode,
  );
  const eventIndex = nextSteps.indexOf(event.phase);
  if (eventIndex === -1) {
    return prev;
  }

  const prevIndex = prev.activePhase ? nextSteps.indexOf(prev.activePhase) : -1;
  if (eventIndex < prevIndex) {
    return prev;
  }

  const prevDetail = prev.detailsByPhase[event.phase];
  const hasDetailUpdate =
    event.detail !== undefined && event.detail !== prevDetail;
  const activeChanged = prev.activePhase !== event.phase;

  if (!stepsChanged && !activeChanged && !hasDetailUpdate) {
    return prev;
  }

  return {
    steps: nextSteps,
    activePhase: event.phase,
    detailsByPhase: hasDetailUpdate
      ? { ...prev.detailsByPhase, [event.phase]: event.detail }
      : prev.detailsByPhase,
  };
}

function resolveStepLabel(
  phase: WorkspaceRemoteProgressPhase,
  mode: WorkspaceRemoteProgressMode,
  labels: WorkspaceRemoteProgressLabels,
): string {
  switch (phase) {
    case "fetching_remote":
      return mode === "push"
        ? labels.fetchingRemoteStatus
        : labels.fetchingRemote;
    case "fast_forwarding":
      return labels.fastForwarding;
    case "integrating_remote":
      return labels.integratingRemote;
    case "pushing_remote":
      return labels.pushingRemote;
  }
}

function resolveDialogTitle(
  mode: WorkspaceRemoteProgressMode,
  labels: WorkspaceRemoteProgressLabels,
): string {
  switch (mode) {
    case "pull":
      return labels.titlePull;
    case "push":
      return labels.titlePush;
    case "sync":
      return labels.titleSync;
  }
}

export function buildWorkspaceRemoteProgressView({
  mode,
  progress,
  labels,
}: {
  mode: WorkspaceRemoteProgressMode;
  progress: AccumulatedWorkspaceRemoteProgress;
  labels: WorkspaceRemoteProgressLabels;
}): WorkspaceRemoteProgressView | null {
  if (progress.steps.length === 0 || progress.activePhase === null) {
    return null;
  }
  const activeIndex = progress.steps.indexOf(progress.activePhase);
  return {
    title: resolveDialogTitle(mode, labels),
    activeIndex,
    steps: progress.steps.map((phase, index) => ({
      key: phase,
      label: resolveStepLabel(phase, mode, labels),
      detail: progress.detailsByPhase[phase],
      status:
        index < activeIndex
          ? "done"
          : index === activeIndex
            ? "active"
            : "pending",
    })),
  };
}
