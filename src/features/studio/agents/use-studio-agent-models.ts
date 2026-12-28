import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  readCachedProfileModels,
  writeCachedProfileModels,
} from "../../../shared/agent-models/agent-profile-models-cache-store";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import {
  listAgentProfileModels,
  type ListAgentModelsResult,
} from "../../../shared/commands/standalone-agent-session-commands";
import { useI18n } from "../../../shared/i18n/i18n";

export interface AgentModelsState {
  status: "idle" | "loading" | "ready" | "error";
  result: ListAgentModelsResult | null;
  errorMessage: string | null;
}

interface ProfileModelsEntry extends AgentModelsState {
  profileId: number;
}

const INITIAL_MODELS_STATE: AgentModelsState = {
  status: "idle",
  result: null,
  errorMessage: null,
};

function resolveExistingResult(
  current: ProfileModelsEntry | null,
  profileId: number,
): ListAgentModelsResult | null {
  if (current?.profileId === profileId && current.result !== null) {
    return current.result;
  }
  return readCachedProfileModels(profileId);
}

export function useStudioAgentModels(activeProfileId: number | null) {
  const { t } = useI18n();
  const [modelsEntry, setModelsEntry] = useState<ProfileModelsEntry | null>(
    null,
  );
  const modelsEntryRef = useRef<ProfileModelsEntry | null>(null);
  const requestIdRef = useRef(0);

  useEffect(() => {
    return () => {
      requestIdRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (activeProfileId === null) {
      return;
    }
    let cancelled = false;
    const requestId = ++requestIdRef.current;
    void listAgentProfileModels({
      projectId: null,
      agentProfileId: activeProfileId,
      forceRefresh: false,
    })
      .then((result) => {
        if (cancelled || requestId !== requestIdRef.current) return;
        const { effectiveResult } = writeCachedProfileModels(
          activeProfileId,
          result,
        );
        const nextEntry: ProfileModelsEntry = {
          profileId: activeProfileId,
          status: "ready",
          result: effectiveResult,
          errorMessage: null,
        };
        modelsEntryRef.current = nextEntry;
        setModelsEntry(nextEntry);
      })
      .catch(() => {
        if (cancelled || requestId !== requestIdRef.current) return;
        const nextEntry: ProfileModelsEntry = {
          profileId: activeProfileId,
          status: "ready",
          result: resolveExistingResult(
            modelsEntryRef.current,
            activeProfileId,
          ),
          errorMessage: null,
        };
        modelsEntryRef.current = nextEntry;
        setModelsEntry(nextEntry);
      });

    return () => {
      cancelled = true;
    };
  }, [activeProfileId, t]);

  const reprobeModels = useCallback(
    async (profileId: number) => {
      const requestId = ++requestIdRef.current;
      const existingResult = resolveExistingResult(
        modelsEntryRef.current,
        profileId,
      );
      const loadingEntry: ProfileModelsEntry = {
        profileId,
        status: "loading",
        result: existingResult,
        errorMessage: null,
      };
      modelsEntryRef.current = loadingEntry;
      setModelsEntry(loadingEntry);
      try {
        const result = await listAgentProfileModels({
          projectId: null,
          agentProfileId: profileId,
          forceRefresh: true,
        });
        if (requestId !== requestIdRef.current) return;
        const { effectiveResult } = writeCachedProfileModels(profileId, result);
        const nextEntry: ProfileModelsEntry = {
          profileId,
          status: "ready",
          result: effectiveResult,
          errorMessage: null,
        };
        modelsEntryRef.current = nextEntry;
        setModelsEntry(nextEntry);
      } catch (error: unknown) {
        if (requestId !== requestIdRef.current) return;
        const errorEntry: ProfileModelsEntry = {
          profileId,
          status: "error",
          result: existingResult,
          errorMessage: getCommandErrorMessage(error, t),
        };
        modelsEntryRef.current = errorEntry;
        setModelsEntry(errorEntry);
      }
    },
    [t],
  );

  const modelsState: AgentModelsState = useMemo(() => {
    if (activeProfileId === null) {
      return INITIAL_MODELS_STATE;
    }
    if (modelsEntry && modelsEntry.profileId === activeProfileId) {
      return {
        status: modelsEntry.status,
        result: modelsEntry.result,
        errorMessage: modelsEntry.errorMessage,
      };
    }
    const persisted = readCachedProfileModels(activeProfileId);
    if (persisted !== null) {
      return {
        status: "ready",
        result: persisted,
        errorMessage: null,
      };
    }
    return { status: "loading", result: null, errorMessage: null };
  }, [activeProfileId, modelsEntry]);

  return {
    modelsState,
    reprobeModels,
  };
}
