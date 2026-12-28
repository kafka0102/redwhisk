import {
  useCallback,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";

import { startProjectTerminal } from "./project-terminal-commands";
import type { ProjectTerminalsActivityState } from "./project-terminals-activity-state";

export interface UseProjectTerminalStartOptions {
  projectId: number;
  invalidatePendingVisibleRefresh: () => void;
  onStateChange: Dispatch<SetStateAction<ProjectTerminalsActivityState>>;
  reportTerminalActionError: (error: unknown) => void;
  setTerminalStatusMessage: Dispatch<SetStateAction<string | null>>;
}

export interface UseProjectTerminalStartResult {
  startingConfigIds: number[];
  startTerminal: (configId: number) => Promise<void>;
}

/**
 * 负责单项目终端的原地幂等启动、按 configId 防并发重入与陈旧可见刷新失效。
 */
export function useProjectTerminalStart({
  projectId,
  invalidatePendingVisibleRefresh,
  onStateChange,
  reportTerminalActionError,
  setTerminalStatusMessage,
}: UseProjectTerminalStartOptions): UseProjectTerminalStartResult {
  const [startingConfigIds, setStartingConfigIds] = useState<number[]>([]);
  const inFlightConfigIdsRef = useRef<Set<number>>(new Set());

  const startTerminal = useCallback(
    async (configId: number): Promise<void> => {
      if (inFlightConfigIdsRef.current.has(configId)) {
        return;
      }

      inFlightConfigIdsRef.current.add(configId);
      setStartingConfigIds(Array.from(inFlightConfigIdsRef.current));
      setTerminalStatusMessage(null);

      try {
        const result = await startProjectTerminal({ projectId, configId });
        invalidatePendingVisibleRefresh();
        onStateChange((currentState) => ({
          ...currentState,
          terminalCards: currentState.terminalCards.map((card) =>
            card.configId === configId
              ? {
                  configId: result.terminal.configId,
                  sessionId: result.terminal.sessionId,
                  name: result.terminal.name,
                  workingDir: result.terminal.workingDir,
                  launchCommand: result.terminal.launchCommand,
                }
              : card,
          ),
        }));
      } catch (error: unknown) {
        reportTerminalActionError(error);
      } finally {
        inFlightConfigIdsRef.current.delete(configId);
        setStartingConfigIds(Array.from(inFlightConfigIdsRef.current));
      }
    },
    [
      invalidatePendingVisibleRefresh,
      onStateChange,
      projectId,
      reportTerminalActionError,
      setTerminalStatusMessage,
    ],
  );

  return {
    startingConfigIds,
    startTerminal,
  };
}
