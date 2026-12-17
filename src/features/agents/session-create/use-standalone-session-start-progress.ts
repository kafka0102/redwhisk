import { useCallback, useEffect, useRef, useState } from "react";

import {
  buildSessionStartSteps,
  formatSessionStartAgentDetail,
  type SessionStartStepItem,
  type SessionStartStepKey,
} from "../../../shared/agents/session-start-progress";
import { useI18n } from "../../../shared/i18n/i18n";
import { useTauriEvent } from "../../../shared/tauri-event/use-tauri-event";
import type { StandaloneSessionStartContext } from "../single-window/single-window-draft-session";
import {
  STANDALONE_SESSION_START_PROGRESS_EVENT,
  createStandaloneStartRequestId,
  isStandaloneSessionStartProgressEvent,
} from "./standalone-session-events";

export interface StandaloneSessionStartProgressView {
  title: string;
  steps: SessionStartStepItem[];
  activeIndex: number;
}

export interface StandaloneSessionStartProgressState {
  isStarting: boolean;
  startProgress: StandaloneSessionStartProgressView;
  beginStart: (context?: StandaloneSessionStartContext) => string | null;
  markSendingInitialMessage: () => void;
  finishStart: () => void;
}

interface AccumulatedProgressState {
  reachedPhases: SessionStartStepKey[];
  commandsByPhase: Partial<Record<SessionStartStepKey, string>>;
}

const EMPTY_PROGRESS_STATE: AccumulatedProgressState = {
  reachedPhases: [],
  commandsByPhase: {},
};

function appendProgressPhase(
  prev: AccumulatedProgressState,
  phase: SessionStartStepKey,
  command?: string,
): AccumulatedProgressState {
  const hasPhase = prev.reachedPhases.includes(phase);
  const prevCommand = prev.commandsByPhase[phase];
  if (hasPhase && (command === undefined || command === prevCommand)) {
    return prev;
  }
  return {
    reachedPhases: hasPhase
      ? prev.reachedPhases
      : [...prev.reachedPhases, phase],
    commandsByPhase:
      command !== undefined
        ? { ...prev.commandsByPhase, [phase]: command }
        : prev.commandsByPhase,
  };
}

/**
 * 统一管理独立会话启动提交态、并发防重入、`requestId` 过滤与步骤进度状态。
 */
export function useStandaloneSessionStartProgress(
  projectId: number,
): StandaloneSessionStartProgressState {
  const { t } = useI18n();
  const [isStarting, setIsStarting] = useState(false);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [startContext, setStartContext] =
    useState<StandaloneSessionStartContext | null>(null);
  const [progress, setProgress] =
    useState<AccumulatedProgressState>(EMPTY_PROGRESS_STATE);
  const isStartingRef = useRef(false);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useTauriEvent(STANDALONE_SESSION_START_PROGRESS_EVENT, (payload) => {
    if (
      !isStandaloneSessionStartProgressEvent(payload) ||
      payload.projectId !== projectId ||
      requestId == null ||
      payload.requestId !== requestId
    ) {
      return;
    }
    setProgress((prev) =>
      appendProgressPhase(prev, payload.phase, payload.command),
    );
  });

  const beginStart = useCallback(
    (context?: StandaloneSessionStartContext): string | null => {
      if (isStartingRef.current) {
        return null;
      }
      const nextRequestId = createStandaloneStartRequestId();
      isStartingRef.current = true;
      setIsStarting(true);
      setRequestId(nextRequestId);
      setStartContext(context ?? null);
      setProgress(EMPTY_PROGRESS_STATE);
      return nextRequestId;
    },
    [],
  );

  const markSendingInitialMessage = useCallback(() => {
    if (isMountedRef.current) {
      setProgress((prev) =>
        appendProgressPhase(prev, "sending_initial_message"),
      );
    }
  }, []);

  const finishStart = useCallback(() => {
    isStartingRef.current = false;
    if (isMountedRef.current) {
      setIsStarting(false);
      setRequestId(null);
      setStartContext(null);
      setProgress(EMPTY_PROGRESS_STATE);
    }
  }, []);

  const targetBranch = startContext?.targetBranch.trim() ?? "";
  const agentDetail = formatSessionStartAgentDetail(
    startContext?.agentName,
    startContext?.modelId,
  );
  const { steps, activeIndex } = buildSessionStartSteps({
    expectsWorktreeCreation: startContext?.workspaceMode === "worktree",
    hasWorktreeInclude: startContext?.hasWorktreeInclude,
    worktreeSetupCommand: startContext?.worktreeSetupCommand,
    agentDetail,
    includeInitialMessageStep: startContext?.displayMode === "json",
    initialMessagePreview: startContext?.initialMessage,
    reachedPhases: progress.reachedPhases,
    commandsByPhase: progress.commandsByPhase,
    labels: {
      creatingWorktree: t("agentsFeature.standaloneStartStepWorktree"),
      worktreeBaseDetail: targetBranch
        ? t("agentsFeature.standaloneStartStepWorktreeBase", {
            branch: targetBranch,
          })
        : undefined,
      copyingWorktreeIncludes: t(
        "agentsFeature.standaloneStartStepWorktreeInclude",
      ),
      runningSetupCommand: t("agentsFeature.standaloneStartStepSetup"),
      startingSession: t("agentsFeature.standaloneStartStepSession"),
      sendingInitialMessage: t(
        "agentsFeature.standaloneStartStepInitialMessage",
      ),
    },
  });

  return {
    isStarting,
    startProgress: {
      title: t("agentsFeature.standaloneStartStarting"),
      steps,
      activeIndex,
    },
    beginStart,
    markSendingInitialMessage,
    finishStart,
  };
}
