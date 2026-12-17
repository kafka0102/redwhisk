export type SessionStartStepKey =
  | "creating_worktree"
  | "copying_worktree_includes"
  | "running_setup_command"
  | "starting_session"
  | "sending_initial_message";

export type SessionStartStepStatus = "done" | "active" | "pending";

export interface SessionStartStepItem {
  key: string;
  label: string;
  detail?: string;
  fullDetail?: string;
  status: SessionStartStepStatus;
}

export interface SessionStartStepLabels {
  creatingWorktree: string;
  worktreeBaseDetail?: string;
  copyingWorktreeIncludes: string;
  worktreeIncludeDetail?: string;
  runningSetupCommand: string;
  startingSession: string;
  sendingInitialMessage?: string;
}

export interface BuildSessionStartStepsInput {
  expectsWorktreeCreation: boolean;
  hasWorktreeInclude?: boolean;
  worktreeSetupCommand?: string | null;
  agentDetail?: string | null;
  includeInitialMessageStep?: boolean;
  initialMessagePreview?: string | null;
  reachedPhases?: readonly SessionStartStepKey[];
  commandsByPhase?: Partial<Record<SessionStartStepKey, string>>;
  labels: SessionStartStepLabels;
}

export interface BuildSessionStartStepsResult {
  steps: SessionStartStepItem[];
  activeIndex: number;
}

function toTrimmedNonEmpty(value?: string | null): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export function foldCommandSingleLine(raw: string): string {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" ; ");
}

export function formatSessionStartAgentDetail(
  primary?: string | null,
  secondary?: string | null,
): string | null {
  const trimmedPrimary = toTrimmedNonEmpty(primary);
  const trimmedSecondary = toTrimmedNonEmpty(secondary);
  if (trimmedPrimary && trimmedSecondary) {
    return `${trimmedPrimary} · ${trimmedSecondary}`;
  }
  return trimmedPrimary ?? trimmedSecondary ?? null;
}

export function buildSessionStartSteps(
  input: BuildSessionStartStepsInput,
): BuildSessionStartStepsResult {
  const reachedSet = new Set(input.reachedPhases ?? []);
  const commands = input.commandsByPhase ?? {};
  const rawSteps: Omit<SessionStartStepItem, "status">[] = [];

  if (input.expectsWorktreeCreation || reachedSet.has("creating_worktree")) {
    const detail =
      toTrimmedNonEmpty(commands.creating_worktree) ??
      toTrimmedNonEmpty(input.labels.worktreeBaseDetail);
    rawSteps.push({
      key: "creating_worktree",
      label: input.labels.creatingWorktree,
      detail,
      fullDetail: detail,
    });
  }

  const shouldIncludeWorktreeCopy =
    (input.expectsWorktreeCreation && Boolean(input.hasWorktreeInclude)) ||
    reachedSet.has("copying_worktree_includes");
  if (shouldIncludeWorktreeCopy) {
    const detail =
      toTrimmedNonEmpty(commands.copying_worktree_includes) ??
      toTrimmedNonEmpty(input.labels.worktreeIncludeDetail) ??
      ".worktreeinclude";
    rawSteps.push({
      key: "copying_worktree_includes",
      label: input.labels.copyingWorktreeIncludes,
      detail,
      fullDetail: detail,
    });
  }

  const configuredSetup = toTrimmedNonEmpty(input.worktreeSetupCommand);
  const shouldIncludeSetup =
    (input.expectsWorktreeCreation && Boolean(configuredSetup)) ||
    reachedSet.has("running_setup_command");
  if (shouldIncludeSetup) {
    const rawSetup =
      toTrimmedNonEmpty(commands.running_setup_command) ?? configuredSetup;
    rawSteps.push({
      key: "running_setup_command",
      label: input.labels.runningSetupCommand,
      detail: rawSetup ? foldCommandSingleLine(rawSetup) : undefined,
      fullDetail: rawSetup,
    });
  }

  const agentDetail = toTrimmedNonEmpty(input.agentDetail);
  rawSteps.push({
    key: "starting_session",
    label: input.labels.startingSession,
    detail: agentDetail,
    fullDetail: agentDetail,
  });

  if (input.includeInitialMessageStep) {
    const rawPreview = toTrimmedNonEmpty(input.initialMessagePreview);
    rawSteps.push({
      key: "sending_initial_message",
      label: input.labels.sendingInitialMessage ?? "",
      detail: rawPreview ? foldCommandSingleLine(rawPreview) : undefined,
      fullDetail: rawPreview,
    });
  }

  let activeIndex = 0;
  for (const phase of reachedSet) {
    const index = rawSteps.findIndex((step) => step.key === phase);
    if (index > activeIndex) {
      activeIndex = index;
    }
  }

  const steps: SessionStartStepItem[] = rawSteps.map((step, index) => ({
    ...step,
    status:
      index < activeIndex
        ? "done"
        : index === activeIndex
          ? "active"
          : "pending",
  }));

  return { steps, activeIndex };
}
