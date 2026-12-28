import { useCallback, useEffect, useRef, useState } from "react";

import { getCommandErrorMessage } from "../commands/command-error";
import {
  listAgentProfileModels,
  type ListAgentModelsResult,
} from "../commands/standalone-agent-session-commands";
import { useI18n } from "../i18n/i18n";
import {
  readCachedProfileModels,
  writeCachedProfileModels,
} from "./agent-profile-models-cache-store";

export interface ProfileModelsCacheEntry {
  status: "loading" | "ready" | "error";
  result: ListAgentModelsResult | null;
  errorMessage: string | null;
}

export function useAgentProfileModelsCache() {
  const { t } = useI18n();
  const [modelsByProfileId, setModelsByProfileId] = useState<
    Record<number, ProfileModelsCacheEntry>
  >({});
  const cacheRef = useRef(modelsByProfileId);
  cacheRef.current = modelsByProfileId;
  const inFlightRef = useRef(
    new Map<number, Promise<ListAgentModelsResult | null>>(),
  );
  const refreshedInSessionRef = useRef(new Set<number>());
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
        if (
          refreshedInSessionRef.current.has(profileId) &&
          cached?.status === "ready"
        ) {
          return cached.result;
        }
      }

      const existingResult =
        cacheRef.current[profileId]?.result ??
        readCachedProfileModels(profileId);

      if (forceRefresh) {
        setModelsByProfileId((prev) => ({
          ...prev,
          [profileId]: {
            status: "loading",
            result: existingResult,
            errorMessage: null,
          },
        }));
      } else if (existingResult !== null) {
        setModelsByProfileId((prev) => ({
          ...prev,
          [profileId]: {
            status: "ready",
            result: existingResult,
            errorMessage: null,
          },
        }));
      } else {
        setModelsByProfileId((prev) => ({
          ...prev,
          [profileId]: {
            status: "loading",
            result: null,
            errorMessage: null,
          },
        }));
      }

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
          if (inFlightRef.current.get(profileId) !== holder.promise) {
            return result;
          }
          const { effectiveResult } = writeCachedProfileModels(
            profileId,
            result,
          );
          if (mountedRef.current) {
            refreshedInSessionRef.current.add(profileId);
            setModelsByProfileId((prev) => ({
              ...prev,
              [profileId]: {
                status: "ready",
                result: effectiveResult,
                errorMessage: null,
              },
            }));
          }
          return effectiveResult;
        } catch (error: unknown) {
          if (
            mountedRef.current &&
            inFlightRef.current.get(profileId) === holder.promise
          ) {
            if (forceRefresh) {
              setModelsByProfileId((prev) => ({
                ...prev,
                [profileId]: {
                  status: "error",
                  result: existingResult,
                  errorMessage: getCommandErrorMessage(error, t),
                },
              }));
            } else {
              setModelsByProfileId((prev) => ({
                ...prev,
                [profileId]: {
                  status: "ready",
                  result: existingResult,
                  errorMessage: null,
                },
              }));
            }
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

  const getCachedEntry = useCallback(
    (profileId: number | null): ProfileModelsCacheEntry | undefined => {
      if (profileId === null) {
        return undefined;
      }
      const inMemory = cacheRef.current[profileId];
      if (inMemory !== undefined) {
        return inMemory;
      }
      const persisted = readCachedProfileModels(profileId);
      if (persisted !== null) {
        return {
          status: "ready",
          result: persisted,
          errorMessage: null,
        };
      }
      return undefined;
    },
    [],
  );

  return {
    modelsByProfileId,
    ensureProfileModels,
    getCachedEntry,
  };
}
