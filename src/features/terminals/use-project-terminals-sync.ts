import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";

import { getCommandErrorMessage } from "../../shared/commands/command-error";
import type { useI18n } from "../../shared/i18n/i18n";
import { toast } from "../../shared/toast";
import {
  ensureProjectTerminals,
  listProjectTerminals,
  type EnsureProjectTerminalsResult,
  type ProjectTerminalSummary,
} from "./project-terminal-commands";
import { hasInactiveShellLikeTerminal } from "./project-terminal-shell-kind";
import type {
  ProjectSessionTerminalEntry,
  ProjectTerminalCardState,
  ProjectTerminalsActivityState,
} from "./project-terminals-activity-state";

const SHELL_ENSURE_MAX_ATTEMPTS = 3;
const SHELL_ENSURE_RETRY_DELAY_MS = 150;

export interface ActiveSessionTerminalsSyncPayload {
  activeTemporarySessionIds: number[];
  candidateSessionTerminalIds: number[];
}

export interface UseProjectTerminalsSyncOptions {
  projectId: number;
  hasHydrated: boolean;
  isVisible: boolean;
  sessionTerminals?: ReadonlyArray<ProjectSessionTerminalEntry>;
  onSyncActiveSessionTerminalIds?: (
    payload: ActiveSessionTerminalsSyncPayload,
  ) => void;
  onStateChange: Dispatch<SetStateAction<ProjectTerminalsActivityState>>;
  setTerminalStatusMessage: Dispatch<SetStateAction<string | null>>;
  t: ReturnType<typeof useI18n>["t"];
}

function mapTerminalSummariesToCards(
  terminals: ProjectTerminalSummary[],
): ProjectTerminalCardState[] {
  return terminals.map((terminal) => ({
    configId: terminal.configId,
    sessionId: terminal.sessionId,
    name: terminal.name,
    workingDir: terminal.workingDir,
    launchCommand: terminal.launchCommand,
  }));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

/**
 * 负责项目终端列表的首次挂载水合与「从隐藏切回可见」时的静默实态对账。
 * 切回时仅查询 `listProjectTerminals`，不闪烁 loading、也不强制重启已 exit 的 shell。
 */
export function useProjectTerminalsSync({
  projectId,
  hasHydrated,
  isVisible,
  sessionTerminals,
  onSyncActiveSessionTerminalIds,
  onStateChange,
  setTerminalStatusMessage,
  t,
}: UseProjectTerminalsSyncOptions) {
  const [hydratingTerminals, setHydratingTerminals] = useState(false);

  const isMountedRef = useRef(true);
  const isVisibleRef = useRef(isVisible);
  const prevIsVisibleRef = useRef(isVisible);
  const hasHydratedRef = useRef(hasHydrated);
  const pendingVisibleRefreshRef = useRef(false);
  const didEnsureDuringHydrateRef = useRef(false);
  const hydrateSeqRef = useRef(0);
  const visibleRefreshSeqRef = useRef(0);
  const isHydratingRef = useRef(false);
  const sessionTerminalsRef = useRef(sessionTerminals);
  const onSyncRef = useRef(onSyncActiveSessionTerminalIds);
  const tRef = useRef(t);

  useEffect(() => {
    hasHydratedRef.current = hasHydrated;
    sessionTerminalsRef.current = sessionTerminals;
    onSyncRef.current = onSyncActiveSessionTerminalIds;
    tRef.current = t;
  }, [hasHydrated, onSyncActiveSessionTerminalIds, sessionTerminals, t]);

  const captureCandidateSessionTerminalIds = useCallback(
    () =>
      (sessionTerminalsRef.current ?? []).map(
        (entry) => entry.terminalSessionId,
      ),
    [],
  );

  const syncActiveSessionTerminalsIfPresent = useCallback(
    (
      activeTemporarySessionIds: number[] | undefined,
      candidateSessionTerminalIds: number[],
    ) => {
      if (activeTemporarySessionIds === undefined) {
        return;
      }
      onSyncRef.current?.({
        activeTemporarySessionIds,
        candidateSessionTerminalIds,
      });
    },
    [],
  );

  const applyTerminalList = useCallback(
    (terminals: ProjectTerminalSummary[]) => {
      hasHydratedRef.current = true;
      onStateChange((currentState) => {
        const selectedStillExists = terminals.some(
          (terminal) => terminal.configId === currentState.selectedConfigId,
        );
        return {
          ...currentState,
          hasHydrated: true,
          selectedConfigId: selectedStillExists
            ? currentState.selectedConfigId
            : (terminals[0]?.configId ?? null),
          terminalCards: mapTerminalSummariesToCards(terminals),
        };
      });
    },
    [onStateChange],
  );

  const reportShellEnsureFailures = useCallback(
    (result: EnsureProjectTerminalsResult) => {
      if (result.shellFailures.length === 0) {
        return;
      }
      const summary = result.shellFailures
        .map((failure) => `${failure.name}: ${failure.message}`)
        .join("; ");
      setTerminalStatusMessage(summary);
      toast.error(summary);
    },
    [setTerminalStatusMessage],
  );

  const refreshTerminalsOnVisible = useCallback(async () => {
    const seq = ++visibleRefreshSeqRef.current;
    const candidateSessionTerminalIds = captureCandidateSessionTerminalIds();

    try {
      const listResult = await listProjectTerminals({ projectId });
      if (
        !isMountedRef.current ||
        !isVisibleRef.current ||
        seq !== visibleRefreshSeqRef.current
      ) {
        return;
      }
      setTerminalStatusMessage(null);
      applyTerminalList(listResult.terminals);
      syncActiveSessionTerminalsIfPresent(
        listResult.activeTemporarySessionIds,
        candidateSessionTerminalIds,
      );
    } catch (error: unknown) {
      if (
        isMountedRef.current &&
        isVisibleRef.current &&
        seq === visibleRefreshSeqRef.current
      ) {
        setTerminalStatusMessage(getCommandErrorMessage(error, tRef.current));
      }
    }
  }, [
    applyTerminalList,
    captureCandidateSessionTerminalIds,
    projectId,
    setTerminalStatusMessage,
    syncActiveSessionTerminalsIfPresent,
  ]);

  const hydrateTerminals = useCallback(async () => {
    const seq = ++hydrateSeqRef.current;
    visibleRefreshSeqRef.current += 1;
    isHydratingRef.current = true;
    const candidateSessionTerminalIds = captureCandidateSessionTerminalIds();
    didEnsureDuringHydrateRef.current = false;
    setHydratingTerminals(true);
    setTerminalStatusMessage(null);

    try {
      const listResult = await listProjectTerminals({ projectId });
      if (!isMountedRef.current || seq !== hydrateSeqRef.current) {
        return;
      }

      let terminals = listResult.terminals;

      if (hasInactiveShellLikeTerminal(terminals)) {
        didEnsureDuringHydrateRef.current = true;
        for (
          let attempt = 0;
          attempt < SHELL_ENSURE_MAX_ATTEMPTS;
          attempt += 1
        ) {
          const ensured = await ensureProjectTerminals({ projectId });
          if (!isMountedRef.current || seq !== hydrateSeqRef.current) {
            return;
          }
          terminals = ensured.terminals;
          reportShellEnsureFailures(ensured);
          if (!hasInactiveShellLikeTerminal(terminals)) {
            break;
          }
          if (attempt + 1 < SHELL_ENSURE_MAX_ATTEMPTS) {
            await sleep(SHELL_ENSURE_RETRY_DELAY_MS);
            if (!isMountedRef.current || seq !== hydrateSeqRef.current) {
              return;
            }
          }
        }
      }

      visibleRefreshSeqRef.current += 1;
      applyTerminalList(terminals);
      syncActiveSessionTerminalsIfPresent(
        listResult.activeTemporarySessionIds,
        candidateSessionTerminalIds,
      );
    } catch (error: unknown) {
      if (isMountedRef.current && seq === hydrateSeqRef.current) {
        setTerminalStatusMessage(getCommandErrorMessage(error, tRef.current));
        hasHydratedRef.current = true;
        onStateChange((currentState) => ({
          ...currentState,
          hasHydrated: true,
        }));
      }
    } finally {
      if (isMountedRef.current && seq === hydrateSeqRef.current) {
        isHydratingRef.current = false;
        setHydratingTerminals(false);
        if (pendingVisibleRefreshRef.current && isVisibleRef.current) {
          pendingVisibleRefreshRef.current = false;
          void refreshTerminalsOnVisible();
        }
      }
    }
  }, [
    applyTerminalList,
    captureCandidateSessionTerminalIds,
    onStateChange,
    projectId,
    refreshTerminalsOnVisible,
    reportShellEnsureFailures,
    setTerminalStatusMessage,
    syncActiveSessionTerminalsIfPresent,
  ]);

  useEffect(() => {
    isMountedRef.current = true;
    const timeoutId = window.setTimeout(() => {
      void hydrateTerminals();
    }, 0);

    return () => {
      isMountedRef.current = false;
      isHydratingRef.current = false;
      window.clearTimeout(timeoutId);
    };
  }, [hydrateTerminals]);

  useEffect(() => {
    isVisibleRef.current = isVisible;
    const wasVisible = prevIsVisibleRef.current;
    prevIsVisibleRef.current = isVisible;
    if (!wasVisible && isVisible) {
      if (hasHydratedRef.current && !isHydratingRef.current) {
        void refreshTerminalsOnVisible();
      } else {
        pendingVisibleRefreshRef.current = true;
      }
    }
  }, [isVisible, refreshTerminalsOnVisible]);

  const invalidatePendingVisibleRefresh = useCallback(() => {
    visibleRefreshSeqRef.current += 1;
  }, []);

  const consumeHydrateEnsureAttempt = useCallback(() => {
    const attempted = didEnsureDuringHydrateRef.current;
    didEnsureDuringHydrateRef.current = false;
    return attempted;
  }, []);

  return {
    hydratingTerminals,
    consumeHydrateEnsureAttempt,
    invalidatePendingVisibleRefresh,
  };
}
