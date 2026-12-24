import type { TFunction } from "i18next";
import { useCallback, useEffect, useRef, useState } from "react";

import { isCommandError } from "../../shared/commands/command-error";
import { CompletionCancelledError } from "./use-issue-completion-flow";

export type EditRemoteSyncDecision = "retry" | "skip" | "cancel";

export interface EditRemoteSyncRetryPromptPayload {
  reasonMessage: string;
  detail: string;
  failedTargets: string[];
}

export interface EditRemoteSyncRetryDialogState extends EditRemoteSyncRetryPromptPayload {
  attemptId: number;
}

const REASON_GETTERS: Record<string, (t: TFunction) => string> = {
  unauthenticated: (t) => t("editRemoteSync.reasons.unauthenticated"),
  forbidden: (t) => t("editRemoteSync.reasons.forbidden"),
  offline: (t) => t("editRemoteSync.reasons.offline"),
  rate_limited: (t) => t("editRemoteSync.reasons.rate_limited"),
  cli_missing: (t) => t("editRemoteSync.reasons.cli_missing"),
  not_found: (t) => t("editRemoteSync.reasons.not_found"),
  gone: (t) => t("editRemoteSync.reasons.gone"),
};

function resolveReason(reason: unknown, t: TFunction): string {
  if (
    typeof reason === "string" &&
    Object.prototype.hasOwnProperty.call(REASON_GETTERS, reason)
  ) {
    return REASON_GETTERS[reason](t);
  }
  return t("editRemoteSync.reasons.unavailable");
}

function unavailablePrompt(
  detail: string,
  t: TFunction,
): EditRemoteSyncRetryPromptPayload {
  return {
    reasonMessage: t("editRemoteSync.reasons.unavailable"),
    detail,
    failedTargets: [],
  };
}

function sanitizeFailedTargets(targets: unknown): string[] {
  return Array.isArray(targets)
    ? targets.filter(
        (item): item is string =>
          typeof item === "string" && item.trim().length > 0,
      )
    : [];
}

export function extractEditRemoteSyncPromptFromError(
  error: unknown,
  t: TFunction,
): EditRemoteSyncRetryPromptPayload {
  if (!isCommandError(error)) {
    return unavailablePrompt("", t);
  }
  const remoteDetail = error.details?.find(
    (entry) => entry["@type"] === "RemoteUpdate",
  );
  if (!remoteDetail) {
    return unavailablePrompt(error.message, t);
  }
  return {
    reasonMessage: resolveReason(remoteDetail.reason, t),
    detail: typeof remoteDetail.detail === "string" ? remoteDetail.detail : "",
    failedTargets: sanitizeFailedTargets(remoteDetail.failedTargets),
  };
}

export function useEditRemoteSyncRetryPrompt() {
  const [dialogState, setDialogState] =
    useState<EditRemoteSyncRetryDialogState | null>(null);
  const attemptIdRef = useRef(0);
  const resolverRef = useRef<
    ((decision: EditRemoteSyncDecision) => void) | null
  >(null);

  useEffect(
    () => () => {
      const resolve = resolverRef.current;
      resolverRef.current = null;
      resolve?.("cancel");
    },
    [],
  );

  const requestDecision = useCallback(
    (
      prompt: EditRemoteSyncRetryPromptPayload,
    ): Promise<EditRemoteSyncDecision> =>
      new Promise((resolve) => {
        attemptIdRef.current += 1;
        resolverRef.current = resolve;
        setDialogState({ attemptId: attemptIdRef.current, ...prompt });
      }),
    [],
  );

  const resolveDecision = useCallback((decision: EditRemoteSyncDecision) => {
    const resolve = resolverRef.current;
    resolverRef.current = null;
    setDialogState(null);
    resolve?.(decision);
  }, []);

  return { dialogState, requestDecision, resolveDecision };
}

export async function saveIssueWithRemoteSyncRetry<TIssue>(args: {
  save: (skipRemoteSync: boolean) => Promise<TIssue>;
  requestDecision: (
    prompt: EditRemoteSyncRetryPromptPayload,
  ) => Promise<EditRemoteSyncDecision>;
  t: TFunction;
}): Promise<TIssue> {
  const { save, requestDecision, t } = args;
  let skipRemoteSync = false;
  while (true) {
    try {
      return await save(skipRemoteSync);
    } catch (error) {
      if (!(isCommandError(error) && error.reason === "remoteUpdateFailed")) {
        throw error;
      }
      const decision = await requestDecision(
        extractEditRemoteSyncPromptFromError(error, t),
      );
      if (decision === "cancel") {
        throw new CompletionCancelledError();
      }
      skipRemoteSync = decision === "skip";
    }
  }
}
