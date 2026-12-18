import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { subscribeTauriEvent } from "../../shared/tauri-event/use-tauri-event";
import { useWindowFocus } from "../../shared/window/use-window-focus";
import { mapPool } from "../../shared/workspace/map-pool";
import {
  CHANGE_REQUEST_SYNC_CHANGED_EVENT,
  listProjectChangeRequests,
  syncProjectChangeRequests,
  type ChangeRequestFilter,
  type ChangeRequestListResponse,
  type ChangeRequestSyncChangedEvent,
} from "./change-request-commands";
import type { IssueSyncStatus } from "./issue-mirror-commands";
import {
  useIssueAutoSync,
  usePageVisible,
  type AutoSyncResult,
} from "./use-issue-auto-sync";

const CHANGE_REQUEST_SYNC_CONCURRENCY = 4;

export interface ChangeRequestData {
  filter: ChangeRequestFilter;
  response: ChangeRequestListResponse | null;
  status: IssueSyncStatus | null;
  syncError: string | null;
  syncing: boolean;
  selectFilter: (filter: ChangeRequestFilter) => void;
  reload: () => Promise<void>;
  runSync: () => Promise<AutoSyncResult>;
  noteManualResult: (result: AutoSyncResult) => void;
}

export function useChangeRequestData({
  autoSyncEnabled = true,
  enabled = true,
  projectId,
  projectIds,
  sourceMode,
}: {
  autoSyncEnabled?: boolean;
  enabled?: boolean;
  projectId: number | null;
  projectIds?: readonly number[];
  sourceMode: "local" | "remote" | "mixed" | null;
}): ChangeRequestData {
  const [filter, setFilter] = useState<ChangeRequestFilter>("open");
  const [responseState, setResponseState] = useState<{
    projectId: number | null;
    response: ChangeRequestListResponse | null;
  } | null>(null);
  const [syncErrorState, setSyncErrorState] = useState<{
    projectId: number | null;
    syncError: string | null;
  } | null>(null);
  const [syncing, setSyncing] = useState(false);
  const filterRef = useRef<ChangeRequestFilter>(filter);
  const requestIdRef = useRef(0);
  const projectEpochRef = useRef(0);
  const syncTokenRef = useRef(0);
  const inFlightListRef = useRef<{
    filter: ChangeRequestFilter;
    needsReload: boolean;
    promise: Promise<void>;
  } | null>(null);
  const loadListRef = useRef<(filter: ChangeRequestFilter) => Promise<void>>(
    () => Promise.resolve(),
  );
  const syncingRef = useRef(false);
  const pageVisible = usePageVisible();
  const windowFocused = useWindowFocus();
  const projectIdsKey = projectIds ? projectIds.join(",") : "";
  const stableProjectIds = useMemo(
    () => (projectIdsKey ? projectIdsKey.split(",").map(Number) : []),
    [projectIdsKey],
  );
  const canSync =
    projectId === null
      ? enabled
      : enabled && (sourceMode === "remote" || sourceMode === "mixed");

  useEffect(() => {
    return () => {
      projectEpochRef.current += 1;
      syncTokenRef.current += 1;
      syncingRef.current = false;
      setSyncing(false);
    };
  }, [projectId]);

  const loadList = useCallback(
    (nextFilter: ChangeRequestFilter): Promise<void> => {
      const inFlight = inFlightListRef.current;
      if (inFlight?.filter === nextFilter) {
        inFlight.needsReload = true;
        return inFlight.promise;
      }
      const requestId = requestIdRef.current + 1;
      requestIdRef.current = requestId;
      const promise = listProjectChangeRequests({
        projectId,
        filter: nextFilter,
      }).then((next) => {
        if (requestId === requestIdRef.current) {
          setResponseState({ projectId, response: next });
          setSyncErrorState({ projectId, syncError: null });
        }
      });
      const entry = {
        filter: nextFilter,
        needsReload: false,
        promise,
      };
      inFlightListRef.current = entry;
      const finish = () => {
        if (inFlightListRef.current === entry) {
          inFlightListRef.current = null;
          if (entry.needsReload && filterRef.current === entry.filter) {
            void loadListRef.current(entry.filter).catch(() => undefined);
          }
        }
      };
      void promise.then(finish, finish);
      return promise;
    },
    [projectId],
  );

  useEffect(() => {
    loadListRef.current = loadList;
  }, [loadList]);

  const reload = useCallback(
    (): Promise<void> => loadList(filterRef.current),
    [loadList],
  );

  useEffect(() => {
    filterRef.current = filter;
  }, [filter]);

  useEffect(() => {
    if (!canSync) {
      requestIdRef.current += 1;
      inFlightListRef.current = null;
      return;
    }
    void loadList(filter).catch(() => undefined);
    return () => {
      requestIdRef.current += 1;
      inFlightListRef.current = null;
    };
  }, [canSync, filter, loadList]);

  const runSync = useCallback(async (): Promise<AutoSyncResult> => {
    if (!canSync) {
      return "skipped";
    }
    if (syncingRef.current) {
      return "skipped";
    }
    if (projectId === null && stableProjectIds.length === 0) {
      return "skipped";
    }

    const epoch = projectEpochRef.current;
    const syncToken = syncTokenRef.current + 1;
    syncTokenRef.current = syncToken;
    syncingRef.current = true;
    setSyncing(true);
    try {
      if (projectId !== null) {
        const result = await syncProjectChangeRequests(projectId);
        if (epoch !== projectEpochRef.current) {
          return "skipped";
        }
        if (
          result.outcome === "cache_failed" ||
          result.outcome === "credential_expired"
        ) {
          setSyncErrorState({
            projectId,
            syncError: result.errorCode ?? result.outcome,
          });
          return "failed";
        }
        setSyncErrorState({ projectId, syncError: null });
        await reload();
        return result.outcome === "synced" ? "synced" : "skipped";
      }

      type AllProjectSyncOutcome =
        | { kind: "synced" }
        | { kind: "skipped" }
        | { kind: "credential_expired" | "cache_failed"; message: string };

      const outcomesByIndex: Array<AllProjectSyncOutcome | null> = new Array(
        stableProjectIds.length,
      ).fill(null);

      await mapPool(
        stableProjectIds,
        CHANGE_REQUEST_SYNC_CONCURRENCY,
        async (id, index) => {
          if (epoch !== projectEpochRef.current) {
            return;
          }
          try {
            const result = await syncProjectChangeRequests(id);
            if (
              result.outcome === "cache_failed" ||
              result.outcome === "credential_expired"
            ) {
              outcomesByIndex[index] = {
                kind: result.outcome,
                message: result.errorCode ?? result.outcome,
              };
            } else if (result.outcome === "synced") {
              outcomesByIndex[index] = { kind: "synced" };
            } else {
              outcomesByIndex[index] = { kind: "skipped" };
            }
          } catch {
            outcomesByIndex[index] = {
              kind: "cache_failed",
              message: "cache_failed",
            };
          }
        },
      );

      if (epoch !== projectEpochRef.current) {
        return "skipped";
      }

      // 并发乱序完成时按确定性优先级聚合：credential_expired 优先于 cache_failed。
      const credentialExpired = outcomesByIndex.find(
        (item): item is { kind: "credential_expired"; message: string } =>
          item?.kind === "credential_expired",
      );
      const cacheFailed = outcomesByIndex.find(
        (item): item is { kind: "cache_failed"; message: string } =>
          item?.kind === "cache_failed",
      );
      const selectedError = credentialExpired ?? cacheFailed ?? null;

      if (selectedError !== null) {
        setSyncErrorState({
          projectId: null,
          syncError: selectedError.message,
        });
        return "failed";
      }
      const hasSynced = outcomesByIndex.some((item) => item?.kind === "synced");
      setSyncErrorState({ projectId: null, syncError: null });
      await reload();
      return hasSynced ? "synced" : "skipped";
    } catch {
      if (epoch === projectEpochRef.current) {
        setSyncErrorState({ projectId, syncError: "cache_failed" });
        return "failed";
      }
      return "skipped";
    } finally {
      if (syncToken === syncTokenRef.current) {
        syncingRef.current = false;
        setSyncing(false);
      }
    }
  }, [canSync, projectId, reload, stableProjectIds]);

  const { noteManualResult } = useIssueAutoSync({
    isActive: autoSyncEnabled && canSync && pageVisible && windowFocused,
    intervalSeconds: 60,
    runSync,
  });

  const selectFilter = useCallback((nextFilter: ChangeRequestFilter) => {
    filterRef.current = nextFilter;
    setFilter(nextFilter);
  }, []);

  useEffect(() => {
    if (!canSync) {
      return;
    }
    return subscribeTauriEvent<ChangeRequestSyncChangedEvent>(
      CHANGE_REQUEST_SYNC_CHANGED_EVENT,
      (payload) => {
        if (payload.outcome !== "synced") {
          return;
        }
        const matchesProject =
          projectId !== null
            ? payload.projectId === projectId
            : stableProjectIds.includes(payload.projectId);
        if (!matchesProject) {
          return;
        }
        void reload().catch(() => undefined);
      },
    );
  }, [canSync, projectId, reload, stableProjectIds]);

  const response =
    responseState?.projectId === projectId ? responseState.response : null;
  const syncError =
    syncErrorState?.projectId === projectId ? syncErrorState.syncError : null;

  const status: IssueSyncStatus | null =
    response == null && syncError == null
      ? null
      : {
          lastSyncedAt: response?.lastSyncedAt ?? null,
          syncError: syncError ?? response?.syncError ?? null,
        };

  return {
    filter,
    response,
    status,
    syncError,
    syncing,
    selectFilter,
    reload,
    runSync,
    noteManualResult,
  };
}
