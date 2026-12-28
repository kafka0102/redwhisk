import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type SetStateAction,
} from "react";

import { toast } from "../../shared/toast";
import { ensureProjectTerminals } from "./project-terminal-commands";
import type {
  ProjectTerminalCardState,
  ProjectTerminalsActivityState,
} from "./project-terminals-activity-state";

export type ProjectTerminalExternalAction =
  | {
      kind: "create" | "activate" | "reset" | "remove" | "clear";
      token: number;
    }
  | { kind: "edit" | "delete"; configId: number; token: number };

export interface UseProjectTerminalExternalActionsOptions {
  projectId: number;
  externalTerminalAction: ProjectTerminalExternalAction | null;
  hasHydrated: boolean;
  hydratingTerminals: boolean;
  creatingTerminal: boolean;
  terminalCards: ReadonlyArray<ProjectTerminalCardState>;
  consumeHydrateEnsureAttempt: () => boolean;
  handleCreateTerminal: () => Promise<boolean | null>;
  handleDeleteTerminal: (configId: number) => Promise<void>;
  requestResetTerminals: () => Promise<void>;
  requestRemoveTerminals: () => Promise<void>;
  requestClearTerminals: () => Promise<void>;
  onExternalCreateSettled?: (token: number, succeeded: boolean) => void;
  onStateChange: Dispatch<SetStateAction<ProjectTerminalsActivityState>>;
  setCreatingTerminal: Dispatch<SetStateAction<boolean>>;
  setEditingTerminal: Dispatch<SetStateAction<ProjectTerminalCardState | null>>;
  setTerminalStatusMessage: Dispatch<SetStateAction<string | null>>;
  reportTerminalActionError: (error: unknown) => void;
}

/**
 * 处理来自外部入口（如快捷键、命令面板、侧栏菜单）触发的一次性项目终端动作。
 */
export function useProjectTerminalExternalActions({
  projectId,
  externalTerminalAction,
  hasHydrated,
  hydratingTerminals,
  creatingTerminal,
  terminalCards,
  consumeHydrateEnsureAttempt,
  handleCreateTerminal,
  handleDeleteTerminal,
  requestResetTerminals,
  requestRemoveTerminals,
  requestClearTerminals,
  onExternalCreateSettled,
  onStateChange,
  setCreatingTerminal,
  setEditingTerminal,
  setTerminalStatusMessage,
  reportTerminalActionError,
}: UseProjectTerminalExternalActionsOptions): void {
  const lastHandledExternalTokenRef = useRef<number | null>(null);
  const externalActionHandlersRef = useRef({
    handleActivateTerminals: (): Promise<boolean | null> =>
      Promise.resolve(null),
    handleCreateTerminal,
    handleDeleteTerminal,
    onExternalCreateSettled,
    requestClearTerminals,
    requestRemoveTerminals,
    requestResetTerminals,
    terminalCards,
  });

  const handleActivateTerminals = useCallback(async (): Promise<
    boolean | null
  > => {
    const cards = externalActionHandlersRef.current.terminalCards;
    if (cards.some((card) => card.sessionId !== 0)) {
      return true;
    }
    if (cards.length === 0) {
      return externalActionHandlersRef.current.handleCreateTerminal();
    }
    if (consumeHydrateEnsureAttempt()) {
      return false;
    }
    if (creatingTerminal) {
      return null;
    }

    setTerminalStatusMessage(null);
    setCreatingTerminal(true);

    try {
      const result = await ensureProjectTerminals({ projectId });
      onStateChange((currentState) => {
        const firstActive = result.terminals.find(
          (item) => item.sessionId !== 0,
        );
        return {
          ...currentState,
          hasHydrated: true,
          selectedConfigId:
            firstActive?.configId ?? result.terminals[0]?.configId ?? null,
          selectedSessionTerminalId: null,
          terminalCards: result.terminals.map((item) => ({
            configId: item.configId,
            sessionId: item.sessionId,
            name: item.name,
            workingDir: item.workingDir,
            launchCommand: item.launchCommand,
          })),
        };
      });
      if (result.shellFailures.length > 0) {
        const summary = result.shellFailures
          .map((failure) => `${failure.name}: ${failure.message}`)
          .join("; ");
        setTerminalStatusMessage(summary);
        toast.error(summary);
      }
      return result.terminals.some((item) => item.sessionId !== 0);
    } catch (error: unknown) {
      reportTerminalActionError(error);
      return false;
    } finally {
      setCreatingTerminal(false);
    }
  }, [
    consumeHydrateEnsureAttempt,
    creatingTerminal,
    onStateChange,
    projectId,
    reportTerminalActionError,
    setCreatingTerminal,
    setTerminalStatusMessage,
  ]);

  useEffect(() => {
    externalActionHandlersRef.current = {
      handleActivateTerminals,
      handleCreateTerminal,
      handleDeleteTerminal,
      onExternalCreateSettled,
      requestClearTerminals,
      requestRemoveTerminals,
      requestResetTerminals,
      terminalCards,
    };
  }, [
    handleActivateTerminals,
    handleCreateTerminal,
    handleDeleteTerminal,
    onExternalCreateSettled,
    requestClearTerminals,
    requestRemoveTerminals,
    requestResetTerminals,
    terminalCards,
  ]);

  useEffect(() => {
    if (!externalTerminalAction) {
      return;
    }
    if (!hasHydrated || hydratingTerminals) {
      return;
    }
    if (lastHandledExternalTokenRef.current === externalTerminalAction.token) {
      return;
    }

    const action = externalTerminalAction;
    const timeoutId = window.setTimeout(() => {
      lastHandledExternalTokenRef.current = action.token;

      const settleAction = (
        actionToken: number,
        promise: Promise<boolean | null>,
      ) => {
        void promise.then((succeeded) => {
          if (succeeded !== null) {
            externalActionHandlersRef.current.onExternalCreateSettled?.(
              actionToken,
              succeeded,
            );
          }
        });
      };

      switch (action.kind) {
        case "create":
          settleAction(
            action.token,
            externalActionHandlersRef.current.handleCreateTerminal(),
          );
          return;
        case "activate":
          settleAction(
            action.token,
            externalActionHandlersRef.current.handleActivateTerminals(),
          );
          return;
        case "reset":
          void externalActionHandlersRef.current.requestResetTerminals();
          return;
        case "remove":
          void externalActionHandlersRef.current.requestRemoveTerminals();
          return;
        case "clear":
          void externalActionHandlersRef.current.requestClearTerminals();
          return;
        case "edit": {
          const targetCard =
            externalActionHandlersRef.current.terminalCards.find(
              (card) => card.configId === action.configId,
            ) ?? null;
          if (targetCard) {
            setEditingTerminal(targetCard);
          }
          return;
        }
        case "delete":
          void externalActionHandlersRef.current.handleDeleteTerminal(
            action.configId,
          );
          return;
      }
    }, 0);

    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [
    externalTerminalAction,
    hasHydrated,
    hydratingTerminals,
    setEditingTerminal,
  ]);
}
