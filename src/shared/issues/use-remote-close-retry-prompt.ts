import type { TFunction } from "i18next";
import { useCallback, useEffect, useRef, useState } from "react";

import { isCommandError } from "../commands/command-error";
import type {
  RemoteCloseDecision,
  RemoteCloseErrorInfo,
} from "./remote-close-types";

export interface RemoteCloseRetryPromptPayload {
  reasonMessage: string;
  detail: string;
  failedTargets: string[];
}

export interface RemoteCloseRetryDialogState extends RemoteCloseRetryPromptPayload {
  attemptId: number;
}

export interface RemoteCloseFlowResultLike {
  message: string;
  remoteCloseError?: RemoteCloseErrorInfo | null;
}

type AdvanceInput<TStatus extends string> = {
  projectId: number;
  issueId: number;
  targetStatus: TStatus;
  skipRemoteClose?: boolean;
};

type AdvanceRetryArgs<TIssue, TStatus extends string> = {
  projectId: number;
  issueId: number;
  targetStatus: TStatus;
  advance: (input: AdvanceInput<TStatus>) => Promise<TIssue>;
  requestRemoteCloseRetry: (
    prompt: RemoteCloseRetryPromptPayload,
  ) => Promise<RemoteCloseDecision>;
  t: TFunction;
  onLoadingChange?: (loading: boolean) => void;
};

const REASON_GETTERS: Record<string, (t: TFunction) => string> = {
  unauthenticated: (t) => t("completionRemoteClose.reasons.unauthenticated"),
  forbidden: (t) => t("completionRemoteClose.reasons.forbidden"),
  offline: (t) => t("completionRemoteClose.reasons.offline"),
  rate_limited: (t) => t("completionRemoteClose.reasons.rate_limited"),
  cli_missing: (t) => t("completionRemoteClose.reasons.cli_missing"),
  not_found: (t) => t("completionRemoteClose.reasons.not_found"),
  gone: (t) => t("completionRemoteClose.reasons.gone"),
};

function resolveReason(reason: unknown, t: TFunction): string {
  if (
    typeof reason === "string" &&
    Object.prototype.hasOwnProperty.call(REASON_GETTERS, reason)
  ) {
    return REASON_GETTERS[reason](t);
  }
  return t("completionRemoteClose.reasons.unavailable");
}

function unavailablePrompt(
  detail: string,
  t: TFunction,
): RemoteCloseRetryPromptPayload {
  return {
    reasonMessage: t("completionRemoteClose.reasons.unavailable"),
    detail,
    failedTargets: [],
  };
}

const PLACEHOLDER_FLOW_MESSAGE = "promptRemoteCloseRetry";

function sanitizeFailedTargets(targets: unknown): string[] {
  return Array.isArray(targets)
    ? targets.filter(
        (item): item is string =>
          typeof item === "string" && item.trim().length > 0,
      )
    : [];
}

function stripFlowPlaceholder(message: string): string {
  return message.trim() === PLACEHOLDER_FLOW_MESSAGE ? "" : message;
}

export function extractRemoteCloseRetryPromptFromError(
  error: unknown,
  t: TFunction,
): RemoteCloseRetryPromptPayload {
  if (!isCommandError(error)) return unavailablePrompt("", t);
  const remoteDetail = error.details?.find(
    (entry) => entry["@type"] === "RemoteClose",
  );
  if (!remoteDetail) return unavailablePrompt(error.message, t);
  return {
    reasonMessage: resolveReason(remoteDetail.reason, t),
    detail: typeof remoteDetail.detail === "string" ? remoteDetail.detail : "",
    failedTargets: sanitizeFailedTargets(remoteDetail.failedTargets),
  };
}

export function extractRemoteCloseRetryPromptFromFlowResult(
  result: RemoteCloseFlowResultLike,
  t: TFunction,
): RemoteCloseRetryPromptPayload {
  const info = result.remoteCloseError;
  const fallbackMessage = stripFlowPlaceholder(result.message);
  if (!info) return unavailablePrompt(fallbackMessage, t);
  const detail = stripFlowPlaceholder(info.detail);
  return {
    reasonMessage: resolveReason(info.reason, t),
    detail: detail.trim().length > 0 ? detail : fallbackMessage,
    failedTargets: sanitizeFailedTargets(info.failedTargets),
  };
}

export function useRemoteCloseRetryPrompt() {
  const [dialogState, setDialogState] =
    useState<RemoteCloseRetryDialogState | null>(null);
  const attemptIdRef = useRef(0);
  const resolverRef = useRef<((d: RemoteCloseDecision) => void) | null>(null);

  useEffect(
    () => () => {
      resolverRef.current = null;
    },
    [],
  );

  const requestDecision = useCallback(
    (prompt: RemoteCloseRetryPromptPayload): Promise<RemoteCloseDecision> =>
      new Promise((resolve) => {
        attemptIdRef.current += 1;
        resolverRef.current = resolve;
        setDialogState({ attemptId: attemptIdRef.current, ...prompt });
      }),
    [],
  );

  const resolveDecision = useCallback((decision: RemoteCloseDecision) => {
    const resolve = resolverRef.current;
    resolverRef.current = null;
    setDialogState(null);
    resolve?.(decision);
  }, []);

  return { dialogState, requestDecision, resolveDecision };
}

export async function advanceIssueStatusWithRemoteCloseRetry<
  TIssue,
  TStatus extends string,
>(args: AdvanceRetryArgs<TIssue, TStatus>): Promise<TIssue> {
  const { projectId, issueId, targetStatus, advance, t, onLoadingChange } =
    args;
  let skipRemoteClose = false;
  while (true) {
    onLoadingChange?.(true);
    try {
      const issue = await advance(
        skipRemoteClose
          ? { projectId, issueId, targetStatus, skipRemoteClose: true }
          : { projectId, issueId, targetStatus },
      );
      onLoadingChange?.(false);
      return issue;
    } catch (error) {
      onLoadingChange?.(false);
      if (!(isCommandError(error) && error.reason === "remoteCloseFailed")) {
        throw error;
      }
      const decision = await args.requestRemoteCloseRetry(
        extractRemoteCloseRetryPromptFromError(error, t),
      );
      skipRemoteClose = decision === "skip";
    }
  }
}
