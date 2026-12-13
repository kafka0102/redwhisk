import { useCallback, useEffect, useRef, useState } from "react";

import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import {
  listAgentProfileModels,
  type ListAgentModelsResult,
} from "../../../shared/commands/standalone-agent-session-commands";
import { useI18n } from "../../../shared/i18n/i18n";

export interface ProfileModelsCacheEntry {
  status: "loading" | "ready" | "error";
  result: ListAgentModelsResult | null;
  errorMessage: string | null;
}

export function useTeamProfileModels() {
  const { t } = useI18n();
  const [modelsByProfileId, setModelsByProfileId] = useState<
    Record<number, ProfileModelsCacheEntry>
  >({});
  const cacheRef = useRef(modelsByProfileId);
  cacheRef.current = modelsByProfileId;
  const inFlightRef = useRef(
    new Map<number, Promise<ListAgentModelsResult | null>>(),
  );
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const ensureProfileModels = useCallback(
    async (
      profileId: number,
      forceRefresh = false,
    ): Promise<ListAgentModelsResult | null> => {
      if (!forceRefresh) {
        const inFlight = inFlightRef.current.get(profileId);
        if (inFlight) {
          return inFlight;
        }
        const cached = cacheRef.current[profileId];
        if (cached?.status === "ready") {
          return cached.result;
        }
      }

      setModelsByProfileId((prev) => ({
        ...prev,
        [profileId]: {
          status: "loading",
          result: prev[profileId]?.result ?? null,
          errorMessage: null,
        },
      }));

      const holder: { promise: Promise<ListAgentModelsResult | null> | null } =
        {
          promise: null,
        };
      const requestPromise = (async () => {
        try {
          const result = await listAgentProfileModels({
            projectId: null,
            agentProfileId: profileId,
            forceRefresh,
          });
          if (
            mountedRef.current &&
            inFlightRef.current.get(profileId) === holder.promise
          ) {
            setModelsByProfileId((prev) => ({
              ...prev,
              [profileId]: {
                status: "ready",
                result,
                errorMessage: null,
              },
            }));
          }
          return result;
        } catch (error: unknown) {
          if (
            mountedRef.current &&
            inFlightRef.current.get(profileId) === holder.promise
          ) {
            setModelsByProfileId((prev) => ({
              ...prev,
              [profileId]: {
                status: "error",
                result: null,
                errorMessage: getCommandErrorMessage(error, t),
              },
            }));
          }
          return null;
        } finally {
          if (inFlightRef.current.get(profileId) === holder.promise) {
            inFlightRef.current.delete(profileId);
          }
        }
      })();
      holder.promise = requestPromise;
      inFlightRef.current.set(profileId, requestPromise);
      return requestPromise;
    },
    [t],
  );

  const getCachedEntry = useCallback((profileId: number | null) => {
    if (profileId === null) {
      return undefined;
    }
    return cacheRef.current[profileId];
  }, []);

  return {
    modelsByProfileId,
    ensureProfileModels,
    getCachedEntry,
  };
}
