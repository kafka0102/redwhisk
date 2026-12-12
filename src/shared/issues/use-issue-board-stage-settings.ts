import { useCallback, useEffect, useRef, useState } from "react";

import { toCommandError, type CommandError } from "../commands/command-error";
import { useTauriEvent } from "../tauri-event/use-tauri-event";
import {
  getIssueBoardStageSettings,
  ISSUE_BOARD_STAGE_SETTINGS_CHANGED_EVENT,
  updateIssueBoardStageSettings,
  type IssueBoardStageSettingsChangedEvent,
  type IssueBoardStageSettingsRecord,
  type UpdateIssueBoardStageSettingsInput,
} from "./issue-board-stage-commands";
import { DEFAULT_ISSUE_BOARD_STAGE_SETTINGS } from "./issue-stages";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIssueBoardStageSettingsRecord(
  value: unknown,
): value is IssueBoardStageSettingsRecord {
  if (!isRecord(value)) {
    return false;
  }
  return (
    typeof value.enablePlanningStage === "boolean" &&
    typeof value.enableBlockedStage === "boolean" &&
    typeof value.enableCancelledStage === "boolean" &&
    typeof value.planningCount === "number" &&
    typeof value.blockedCount === "number" &&
    typeof value.cancelledCount === "number"
  );
}

export function isIssueBoardStageSettingsChangedEvent(
  payload: unknown,
): payload is IssueBoardStageSettingsChangedEvent {
  if (!isRecord(payload)) {
    return false;
  }
  return (
    isIssueBoardStageSettingsRecord(payload.settings) &&
    typeof payload.migratedIssueCount === "number" &&
    Array.isArray(payload.affectedProjectIds)
  );
}

export function useIssueBoardStageSettings() {
  const [settings, setSettings] = useState<IssueBoardStageSettingsRecord>(
    DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
  );
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<CommandError | null>(null);

  const isMountedRef = useRef(true);
  const isSavingRef = useRef(false);
  const settingsRevisionRef = useRef(0);

  useTauriEvent<unknown>(
    ISSUE_BOARD_STAGE_SETTINGS_CHANGED_EVENT,
    (payload) => {
      if (!isIssueBoardStageSettingsChangedEvent(payload)) {
        return;
      }
      settingsRevisionRef.current += 1;
      setSettings(payload.settings);
    },
  );

  useEffect(() => {
    isMountedRef.current = true;
    const requestRevision = settingsRevisionRef.current;

    void getIssueBoardStageSettings()
      .then((loaded) => {
        if (!isMountedRef.current) {
          return;
        }
        if (
          isIssueBoardStageSettingsRecord(loaded) &&
          requestRevision === settingsRevisionRef.current
        ) {
          settingsRevisionRef.current += 1;
          setSettings(loaded);
        }
      })
      .catch((loadError: unknown) => {
        if (!isMountedRef.current) {
          return;
        }
        setError(toCommandError(loadError));
      })
      .finally(() => {
        if (isMountedRef.current) {
          setIsLoading(false);
        }
      });

    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const saveSettings = useCallback(
    async (
      input: UpdateIssueBoardStageSettingsInput,
    ): Promise<IssueBoardStageSettingsRecord | null> => {
      if (isSavingRef.current) {
        return null;
      }
      isSavingRef.current = true;
      setIsSaving(true);
      setError(null);
      try {
        const updated = await updateIssueBoardStageSettings(input);
        if (isMountedRef.current) {
          settingsRevisionRef.current += 1;
          setSettings(updated);
        }
        return updated;
      } catch (saveError: unknown) {
        if (isMountedRef.current) {
          setError(toCommandError(saveError));
        }
        return null;
      } finally {
        isSavingRef.current = false;
        if (isMountedRef.current) {
          setIsSaving(false);
        }
      }
    },
    [],
  );

  return {
    settings,
    isLoading,
    isSaving,
    error,
    saveSettings,
  };
}
