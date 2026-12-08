import { useCallback, useEffect, useRef, useState } from "react";

import { useI18n } from "../../../shared/i18n/i18n";
import { useTauriEvent } from "../../../shared/tauri-event/use-tauri-event";
import type { StandaloneSessionStartProgressEvent } from "../agent-session-commands";
import {
  STANDALONE_SESSION_START_PROGRESS_EVENT,
  createStandaloneStartRequestId,
  isStandaloneSessionStartProgressEvent,
} from "./standalone-session-events";

export interface UseStandaloneSessionStartProgressMessageOptions {
  projectId: number;
  requestId: string | null;
  isStartingSession: boolean;
  isSendingInitialMessage?: boolean;
}

/**
 * 订阅 `standalone-session-start-progress` 并按 `projectId` + `requestId` 过滤，
 * 返回当前加载弹窗文案（含 JSON 首条消息发送阶段）。
 */
export function useStandaloneSessionStartProgressMessage({
  projectId,
  requestId,
  isStartingSession,
  isSendingInitialMessage = false,
}: UseStandaloneSessionStartProgressMessageOptions): string {
  const { t } = useI18n();
  const [progress, setProgress] =
    useState<StandaloneSessionStartProgressEvent | null>(null);

  useTauriEvent(STANDALONE_SESSION_START_PROGRESS_EVENT, (payload) => {
    if (
      !isStandaloneSessionStartProgressEvent(payload) ||
      payload.projectId !== projectId ||
      requestId == null ||
      payload.requestId !== requestId
    ) {
      return;
    }
    setProgress(payload);
  });

  if (!isStartingSession && progress !== null) {
    setProgress(null);
  }

  if (!isStartingSession) {
    return t("agentsFeature.standaloneStartStarting");
  }
  if (isSendingInitialMessage) {
    return t("agentsFeature.standaloneStartSendingInitialMessage");
  }
  if (
    progress == null ||
    requestId == null ||
    progress.projectId !== projectId ||
    progress.requestId !== requestId
  ) {
    return t("agentsFeature.standaloneStartStarting");
  }
  if (progress.phase === "creating_worktree") {
    return t("agentsFeature.standaloneStartCreatingWorktree");
  }
  if (progress.phase === "running_setup_command") {
    return t("agentsFeature.standaloneStartRunningSetupCommand");
  }
  return t("agentsFeature.standaloneStartStarting");
}

export interface StandaloneSessionStartProgressState {
  isStarting: boolean;
  loadingMessage: string;
  beginStart: () => string | null;
  markSendingInitialMessage: () => void;
  finishStart: () => void;
}

/**
 * 统一管理独立会话启动提交态、并发防重入、`requestId` 生成与阶段文案。
 */
export function useStandaloneSessionStartProgress(
  projectId: number,
): StandaloneSessionStartProgressState {
  const [isStarting, setIsStarting] = useState(false);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [isSendingInitialMessage, setIsSendingInitialMessage] = useState(false);
  const isStartingRef = useRef(false);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const loadingMessage = useStandaloneSessionStartProgressMessage({
    projectId,
    requestId,
    isStartingSession: isStarting,
    isSendingInitialMessage,
  });

  const beginStart = useCallback((): string | null => {
    if (isStartingRef.current) {
      return null;
    }
    const nextRequestId = createStandaloneStartRequestId();
    isStartingRef.current = true;
    setIsStarting(true);
    setRequestId(nextRequestId);
    setIsSendingInitialMessage(false);
    return nextRequestId;
  }, []);

  const markSendingInitialMessage = useCallback(() => {
    if (isMountedRef.current) {
      setIsSendingInitialMessage(true);
    }
  }, []);

  const finishStart = useCallback(() => {
    isStartingRef.current = false;
    if (isMountedRef.current) {
      setIsStarting(false);
      setIsSendingInitialMessage(false);
      setRequestId(null);
    }
  }, []);

  return {
    isStarting,
    loadingMessage,
    beginStart,
    markSendingInitialMessage,
    finishStart,
  };
}
