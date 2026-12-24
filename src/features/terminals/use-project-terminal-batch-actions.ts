import {
  useCallback,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";

import type { ConfirmDialogOptions } from "@/components/ui/confirm-dialog";
import { useConfirmDialog } from "@/components/ui/use-confirm-dialog";
import { useI18n } from "@/shared/i18n/i18n";
import { toast } from "@/shared/toast";
import {
  clearProjectTerminals,
  closeProjectTerminals,
  resetProjectTerminals,
} from "./project-terminal-commands";
import type {
  ProjectTerminalCardState,
  ProjectTerminalsActivityState,
} from "./project-terminals-activity-state";

export interface UseProjectTerminalBatchActionsOptions {
  projectId: number;
  terminalCards: ReadonlyArray<ProjectTerminalCardState>;
  onStateChange: Dispatch<SetStateAction<ProjectTerminalsActivityState>>;
  setTerminalStatusMessage: Dispatch<SetStateAction<string | null>>;
  reportTerminalActionError: (error: unknown) => void;
  clearEditingTerminal: () => void;
  onRemoveTerminalsCompleted?: () => void;
}

export interface UseProjectTerminalBatchActionsResult {
  mutatingTerminals: boolean;
  confirmationDialog: ReactNode;
  requestResetTerminals: () => Promise<void>;
  requestRemoveTerminals: () => Promise<void>;
  requestClearTerminals: () => Promise<void>;
}

/** 管理单项目终端的批量重置、移除与清空确认流程、互斥锁及状态更新。 */
export function useProjectTerminalBatchActions({
  projectId,
  terminalCards,
  onStateChange,
  setTerminalStatusMessage,
  reportTerminalActionError,
  clearEditingTerminal,
  onRemoveTerminalsCompleted,
}: UseProjectTerminalBatchActionsOptions): UseProjectTerminalBatchActionsResult {
  const { t } = useI18n();
  const { confirm, confirmationDialog } = useConfirmDialog();
  const [mutatingTerminals, setMutatingTerminals] = useState(false);

  const runConfirmedMutation = useCallback(
    async (options: ConfirmDialogOptions, action: () => Promise<void>) => {
      if (mutatingTerminals) return;
      const confirmed = await confirm(options);
      if (!confirmed) return;

      setTerminalStatusMessage(null);
      setMutatingTerminals(true);
      try {
        await action();
      } catch (error: unknown) {
        reportTerminalActionError(error);
      } finally {
        setMutatingTerminals(false);
      }
    },
    [
      confirm,
      mutatingTerminals,
      reportTerminalActionError,
      setTerminalStatusMessage,
    ],
  );

  const requestResetTerminals = useCallback(
    () =>
      runConfirmedMutation(
        {
          title: t("terminalsWorkspace.resetTerminalsConfirmTitle"),
          message:
            terminalCards.length > 0
              ? t("terminalsWorkspace.resetTerminalsConfirmMessage")
              : t("terminalsWorkspace.resetTerminalsEmptyConfirmMessage"),
          confirmLabel: t("terminalsWorkspace.resetTerminalsConfirmAction"),
        },
        async () => {
          const result = await resetProjectTerminals({ projectId });
          onStateChange((currentState) => {
            const selectedStillExists = result.terminals.some(
              (item) => item.configId === currentState.selectedConfigId,
            );
            return {
              ...currentState,
              hasHydrated: true,
              selectedConfigId: selectedStillExists
                ? currentState.selectedConfigId
                : (result.terminals[0]?.configId ?? null),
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
          } else {
            toast.success(t("terminalsWorkspace.resetTerminalsSuccess"));
          }
        },
      ),
    [
      onStateChange,
      projectId,
      runConfirmedMutation,
      setTerminalStatusMessage,
      t,
      terminalCards.length,
    ],
  );

  const requestRemoveTerminals = useCallback(
    () =>
      runConfirmedMutation(
        {
          title: t("terminalsWorkspace.removeTerminalsConfirmTitle"),
          message: t("terminalsWorkspace.removeTerminalsConfirmMessage"),
          confirmLabel: t("terminalsWorkspace.removeTerminalsConfirmAction"),
        },
        async () => {
          await closeProjectTerminals({ projectId });
          onStateChange((currentState) => ({
            ...currentState,
            selectedConfigId: null,
            selectedSessionTerminalId: null,
            terminalCards: [],
          }));
          clearEditingTerminal();
          onRemoveTerminalsCompleted?.();
          toast.success(t("terminalsWorkspace.removeTerminalsSuccess"));
        },
      ),
    [
      clearEditingTerminal,
      onRemoveTerminalsCompleted,
      onStateChange,
      projectId,
      runConfirmedMutation,
      t,
    ],
  );

  const requestClearTerminals = useCallback(
    () =>
      runConfirmedMutation(
        {
          title: t("terminalsWorkspace.clearTerminalsConfirmTitle"),
          message: t("terminalsWorkspace.clearTerminalsConfirmMessage"),
          confirmLabel: t("terminalsWorkspace.clearTerminalsConfirmAction"),
          confirmVariant: "destructive",
        },
        async () => {
          await clearProjectTerminals({ projectId });
          onStateChange((currentState) => ({
            ...currentState,
            hasHydrated: true,
            selectedConfigId: null,
            selectedSessionTerminalId: null,
            terminalCards: [],
          }));
          clearEditingTerminal();
          toast.success(t("terminalsWorkspace.clearTerminalsSuccess"));
        },
      ),
    [clearEditingTerminal, onStateChange, projectId, runConfirmedMutation, t],
  );

  return {
    mutatingTerminals,
    confirmationDialog,
    requestResetTerminals,
    requestRemoveTerminals,
    requestClearTerminals,
  };
}
