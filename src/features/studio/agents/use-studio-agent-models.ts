import { useCallback, useEffect, useMemo, useRef, useState } from "react";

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

export function useStudioAgentModels(activeProfileId: number | null) {
  const { t } = useI18n();
  const [modelsEntry, setModelsEntry] = useState<ProfileModelsEntry | null>(
    null,
  );
  const requestIdRef = useRef(0);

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
        setModelsEntry({
          profileId: activeProfileId,
          status: "ready",
          result,
          errorMessage: null,
        });
      })
      .catch((error: unknown) => {
        if (cancelled || requestId !== requestIdRef.current) return;
        setModelsEntry({
          profileId: activeProfileId,
          status: "error",
          result: null,
          errorMessage: getCommandErrorMessage(error, t),
        });
      });

    return () => {
      cancelled = true;
    };
  }, [activeProfileId, t]);

  const reprobeModels = useCallback(
    async (profileId: number) => {
      const requestId = ++requestIdRef.current;
      setModelsEntry((current) => ({
        profileId,
        status: "loading",
        result: current?.profileId === profileId ? current.result : null,
        errorMessage: null,
      }));
      try {
        const result = await listAgentProfileModels({
          projectId: null,
          agentProfileId: profileId,
          forceRefresh: true,
        });
        if (requestId !== requestIdRef.current) return;
        setModelsEntry({
          profileId,
          status: "ready",
          result,
          errorMessage: null,
        });
      } catch (error: unknown) {
        if (requestId !== requestIdRef.current) return;
        setModelsEntry({
          profileId,
          status: "error",
          result: null,
          errorMessage: getCommandErrorMessage(error, t),
        });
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
    return { status: "loading", result: null, errorMessage: null };
  }, [activeProfileId, modelsEntry]);

  return {
    modelsState,
    reprobeModels,
  };
}
