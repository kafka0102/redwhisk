import { useRef, useState } from "react";

import {
  getDisplayModeDefaults,
  type AgentDisplayMode,
} from "../../../shared/agents/agent-display-mode";
import type { AgentType } from "../../../shared/agents/agent-type";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import type { useI18n } from "../../../shared/i18n/i18n";
import {
  switchAgentSessionDisplayMode,
  type AgentSessionStatus,
} from "../agent-session-commands";

type Translate = ReturnType<typeof useI18n>["t"];

interface UseSessionDisplayModeSwitchOptions {
  projectId: number | null;
  sessionId: number | null;
  agentType: AgentType | null;
  displayMode: AgentDisplayMode;
  sessionStatus: AgentSessionStatus;
  isCompleted: boolean;
  t: Translate;
  showAlert: (options: { message: string; type: "error" }) => void;
  onDisplayModeSwitchError?: (error: unknown) => void;
}

/**
 * 管理顶栏菜单内的展示形式切换门控、运行中二次确认、防重入状态与错误展示。
 */
export function useSessionDisplayModeSwitch({
  projectId,
  sessionId,
  agentType,
  displayMode,
  sessionStatus,
  isCompleted,
  t,
  showAlert,
  onDisplayModeSwitchError,
}: UseSessionDisplayModeSwitchOptions) {
  const [isSwitchConfirmOpen, setIsSwitchConfirmOpen] = useState(false);
  const [isSwitchingDisplayMode, setIsSwitchingDisplayMode] = useState(false);
  const isSwitchingRef = useRef(false);

  const [prevSessionId, setPrevSessionId] = useState(sessionId);
  const [prevIsCompleted, setPrevIsCompleted] = useState(isCompleted);
  if (sessionId !== prevSessionId || isCompleted !== prevIsCompleted) {
    setPrevSessionId(sessionId);
    setPrevIsCompleted(isCompleted);
    setIsSwitchConfirmOpen(false);
  }

  const switchTarget =
    !isCompleted &&
    projectId != null &&
    sessionId != null &&
    agentType != null &&
    getDisplayModeDefaults(agentType).canSwitch
      ? { projectId, sessionId }
      : null;
  const switchModeLabel = switchTarget
    ? displayMode === "json"
      ? t("agentsFeature.switchToTerminal")
      : t("agentsFeature.switchToMessages")
    : null;

  function resolveSwitchTarget(): {
    projectId: number;
    sessionId: number;
  } | null {
    if (
      switchTarget === null ||
      isSwitchingDisplayMode ||
      isSwitchingRef.current
    ) {
      return null;
    }
    return switchTarget;
  }

  function closeSwitchConfirm() {
    if (isSwitchingDisplayMode || isSwitchingRef.current) {
      return;
    }
    setIsSwitchConfirmOpen(false);
  }

  async function executeDisplayModeSwitch() {
    const target = resolveSwitchTarget();
    if (!target) {
      return;
    }
    isSwitchingRef.current = true;
    setIsSwitchingDisplayMode(true);
    try {
      await switchAgentSessionDisplayMode(target);
    } catch (error) {
      if (onDisplayModeSwitchError) {
        onDisplayModeSwitchError(error);
      } else {
        showAlert({ message: getCommandErrorMessage(error, t), type: "error" });
      }
    } finally {
      isSwitchingRef.current = false;
      setIsSwitchingDisplayMode(false);
    }
  }

  function handleRequestDisplayModeSwitch() {
    if (!resolveSwitchTarget()) {
      return;
    }
    if (sessionStatus === "running") {
      setIsSwitchConfirmOpen(true);
      return;
    }
    void executeDisplayModeSwitch();
  }

  return {
    switchModeLabel,
    isSwitchConfirmOpen,
    closeSwitchConfirm,
    isSwitchingDisplayMode,
    executeDisplayModeSwitch,
    handleRequestDisplayModeSwitch,
  };
}
