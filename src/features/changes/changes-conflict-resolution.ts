import type { TFunction } from "i18next";

import { isCommandError } from "../../shared/commands/command-error";

export type ChangesConflictContext =
  | {
      kind: "pull_conflict";
      currentBranch: string | null;
      upstream: string | null;
      shouldPush: boolean;
    }
  | {
      kind: "push_diverged";
      currentBranch: string | null;
      upstream: string | null;
      shouldPush: true;
    }
  | {
      kind: "merge_conflict";
      currentBranch: string | null;
      sourceBranch: string;
      shouldPush: false;
    };

interface ChangesConflictDialogCopy {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
}

function isValidationErrorWithReason(error: unknown, reason: string): boolean {
  return (
    isCommandError(error) &&
    error.code === "AGENT_SESSION_VALIDATION_FAILED" &&
    error.reason === reason
  );
}

function normalizeBranchLabel(value: string | null): string | null {
  if (value == null) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function isPullConflictError(error: unknown): boolean {
  return isValidationErrorWithReason(error, "pullAbortedDueToConflict");
}

export function isPushDivergedError(error: unknown): boolean {
  return isValidationErrorWithReason(error, "pushRequiresManualSync");
}

export function isMergeConflictError(error: unknown): boolean {
  return isValidationErrorWithReason(error, "mergeAbortedDueToConflict");
}

export function getChangesConflictDialogCopy(
  context: ChangesConflictContext,
  t: TFunction,
): ChangesConflictDialogCopy {
  const confirmLabel = t("changesConflictResolution.confirm");
  const cancelLabel = t("changesConflictResolution.cancel");

  if (context.kind === "pull_conflict") {
    return {
      title: t("changesConflictResolution.title"),
      message: context.shouldPush
        ? t("changesConflictResolution.messagePullConflictAndPush")
        : t("changesConflictResolution.messagePullConflictOnly"),
      confirmLabel,
      cancelLabel,
    };
  }

  if (context.kind === "push_diverged") {
    return {
      title: t("changesConflictResolution.divergedTitle"),
      message: t("changesConflictResolution.messagePushDiverged"),
      confirmLabel,
      cancelLabel,
    };
  }

  return {
    title: t("changesConflictResolution.title"),
    message: t("changesConflictResolution.messageMergeConflict", {
      sourceBranch: context.sourceBranch,
    }),
    confirmLabel,
    cancelLabel,
  };
}

export function buildChangesConflictPrompt(
  context: ChangesConflictContext,
  t: TFunction,
): string {
  const currentBranch = normalizeBranchLabel(context.currentBranch);

  if (context.kind === "merge_conflict") {
    if (currentBranch) {
      return t("changesConflictResolution.promptMergeWithBranch", {
        sourceBranch: context.sourceBranch,
        currentBranch,
      });
    }
    return t("changesConflictResolution.promptMergeGeneric", {
      sourceBranch: context.sourceBranch,
    });
  }

  const upstream = normalizeBranchLabel(context.upstream);
  if (context.shouldPush) {
    if (currentBranch && upstream) {
      return t("changesConflictResolution.promptSyncWithUpstream", {
        currentBranch,
        upstream,
      });
    }
    if (currentBranch) {
      return t("changesConflictResolution.promptSyncWithBranch", {
        currentBranch,
      });
    }
    return t("changesConflictResolution.promptSyncGeneric");
  }

  if (currentBranch && upstream) {
    return t("changesConflictResolution.promptPullWithUpstream", {
      currentBranch,
      upstream,
    });
  }
  if (currentBranch) {
    return t("changesConflictResolution.promptPullWithBranch", {
      currentBranch,
    });
  }
  return t("changesConflictResolution.promptPullGeneric");
}
