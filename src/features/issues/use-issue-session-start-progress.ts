import { useState } from "react";

import {
  buildSessionStartSteps,
  type SessionStartStepItem,
  type SessionStartStepKey,
} from "../../shared/agents/session-start-progress";
import { useI18n } from "../../shared/i18n/i18n";
import { useTauriEvent } from "../../shared/tauri-event/use-tauri-event";
import type { IssueStartAttemptContext } from "./issue-run/issue-run-submit";
import {
  ISSUE_SESSION_START_PROGRESS_EVENT,
  isIssueSessionStartProgressEvent,
} from "./issue-session-events";

export interface UseIssueSessionStartProgressOptions {
  projectId: number;
  issueId: number | null;
  isStartingSession: boolean;
  startContext: IssueStartAttemptContext | null;
}

export interface IssueSessionStartProgressState {
  title: string;
  steps: SessionStartStepItem[];
  activeIndex: number;
}

interface AccumulatedProgressState {
  reachedPhases: SessionStartStepKey[];
  commandsByPhase: Partial<Record<SessionStartStepKey, string>>;
}

const EMPTY_PROGRESS_STATE: AccumulatedProgressState = {
  reachedPhases: [],
  commandsByPhase: {},
};

/**
 * 订阅当前 Issue 的启动进度事件并结合提交上下文推导出实时步骤清单。
 */
export function useIssueSessionStartProgress({
  projectId,
  issueId,
  isStartingSession,
  startContext,
}: UseIssueSessionStartProgressOptions): IssueSessionStartProgressState {
  const { t } = useI18n();
  const [progress, setProgress] =
    useState<AccumulatedProgressState>(EMPTY_PROGRESS_STATE);

  useTauriEvent(ISSUE_SESSION_START_PROGRESS_EVENT, (payload) => {
    if (
      !isStartingSession ||
      !isIssueSessionStartProgressEvent(payload) ||
      payload.projectId !== projectId ||
      issueId == null ||
      payload.issueId !== issueId
    ) {
      return;
    }
    setProgress((prev) => {
      const hasPhase = prev.reachedPhases.includes(payload.phase);
      const nextCommand = payload.command;
      const prevCommand = prev.commandsByPhase[payload.phase];
      if (
        hasPhase &&
        (nextCommand === undefined || nextCommand === prevCommand)
      ) {
        return prev;
      }
      return {
        reachedPhases: hasPhase
          ? prev.reachedPhases
          : [...prev.reachedPhases, payload.phase],
        commandsByPhase:
          nextCommand !== undefined
            ? { ...prev.commandsByPhase, [payload.phase]: nextCommand }
            : prev.commandsByPhase,
      };
    });
  });

  if (!isStartingSession && progress.reachedPhases.length > 0) {
    setProgress(EMPTY_PROGRESS_STATE);
  }

  const targetBranch = startContext?.targetBranch.trim() ?? "";
  const { steps, activeIndex } = buildSessionStartSteps({
    expectsWorktreeCreation:
      startContext !== null &&
      startContext.workspaceMode === "worktree" &&
      !startContext.isReopen,
    hasWorktreeInclude: startContext?.hasWorktreeInclude,
    worktreeSetupCommand: startContext?.worktreeSetupCommand,
    agentDetail: startContext?.sessionDetail,
    reachedPhases: progress.reachedPhases,
    commandsByPhase: progress.commandsByPhase,
    labels: {
      creatingWorktree: t("issues.sessionStartStepWorktree"),
      worktreeBaseDetail: targetBranch
        ? t("issues.sessionStartStepWorktreeBase", { branch: targetBranch })
        : undefined,
      copyingWorktreeIncludes: t("issues.sessionStartStepWorktreeInclude"),
      runningSetupCommand: t("issues.sessionStartStepSetup"),
      startingSession:
        startContext?.launchMode === "workflow"
          ? t("issues.sessionStartStepWorkflowSession")
          : t("issues.sessionStartStepSession"),
    },
  });

  return {
    title: t("issues.sessionStarting"),
    steps,
    activeIndex,
  };
}
