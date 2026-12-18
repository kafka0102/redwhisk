import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  PROJECT_LIST_CHANGED_EVENT,
  type ProjectListChangedEvent,
} from "../../shared/commands/project-management-commands";
import { subscribeTauriEvent } from "../../shared/tauri-event/use-tauri-event";
import { useWindowFocus } from "../../shared/window/use-window-focus";
import { mapPool } from "../../shared/workspace/map-pool";
import {
  getIssueSyncStatus,
  ISSUE_SYNC_CHANGED_EVENT,
  syncProjectIssues,
  type IssueSyncChangedEvent,
  type IssueSyncStatus,
  type SyncProjectIssuesOptions,
} from "./issue-mirror-commands";
import {
  useIssueAutoSync,
  usePageVisible,
  type AutoSyncResult,
} from "./use-issue-auto-sync";

const ALL_PROJECTS_AUTO_SYNC_INTERVAL_SECONDS = 60;
const ALL_PROJECTS_SYNC_CONCURRENCY = 4;

type ProjectSyncOutcome =
  | "synced"
  | "skipped"
  | "credential_expired"
  | "cache_failed";

export type AllProjectsIssueProvider = "github" | "gitlab";

export interface AllProjectsIssueSourceSettings {
  projectId: number;
  issueSourceMode: "local" | "remote" | "mixed";
  issueSyncEnabled: boolean;
  connection: {
    provider: AllProjectsIssueProvider | null;
  };
}

interface SyncMetadataSnapshot {
  scopeKey: string;
  syncableProjectIds: number[];
  autoSyncProjectIds: number[];
  provider: AllProjectsIssueProvider | null;
}

interface SyncStatusSnapshot {
  scopeKey: string;
  status: IssueSyncStatus | null;
}

export interface AllProjectsIssueSyncState {
  hasSyncableProjects: boolean;
  provider: AllProjectsIssueProvider | null;
  status: IssueSyncStatus | null;
  syncing: boolean;
  runSync: () => Promise<AutoSyncResult>;
  refresh: () => void;
}

function isSyncableSettings(
  settings: AllProjectsIssueSourceSettings | null | undefined,
): settings is AllProjectsIssueSourceSettings {
  return (
    settings != null &&
    (settings.issueSourceMode === "remote" ||
      settings.issueSourceMode === "mixed")
  );
}

function resolveAggregatedProvider(
  settingsList: readonly AllProjectsIssueSourceSettings[],
): AllProjectsIssueProvider | null {
  let resolved: AllProjectsIssueProvider | null = null;
  for (const item of settingsList) {
    const candidate = item.connection.provider;
    if (!candidate) {
      continue;
    }
    if (resolved === null) {
      resolved = candidate;
    } else if (resolved !== candidate) {
      return null;
    }
  }
  return resolved;
}

function aggregateIssueSyncStatus(
  statuses: readonly (IssueSyncStatus | null | undefined)[],
  fallbackError: string | null,
): IssueSyncStatus | null {
  let firstSyncError: string | null = null;
  let hasCredentialExpired = fallbackError === "credential_expired";
  let latestSyncedAt: number | null = null;
  for (const item of statuses) {
    if (!item) {
      continue;
    }
    if (item.syncError === "credential_expired") {
      hasCredentialExpired = true;
    }
    if (firstSyncError === null && item.syncError) {
      firstSyncError = item.syncError;
    }
    if (
      item.lastSyncedAt != null &&
      (latestSyncedAt === null || item.lastSyncedAt > latestSyncedAt)
    ) {
      latestSyncedAt = item.lastSyncedAt;
    }
  }
  const syncError = hasCredentialExpired
    ? "credential_expired"
    : (firstSyncError ?? fallbackError);
  if (latestSyncedAt === null && syncError === null) {
    return null;
  }
  return {
    lastSyncedAt: latestSyncedAt,
    syncError,
  };
}

function classifyProjectSyncOutcome(
  result: { outcome?: string | null } | null | undefined,
): ProjectSyncOutcome {
  if (
    result?.outcome === "credential_expired" ||
    result?.outcome === "cache_failed"
  ) {
    return result.outcome;
  }
  if (result?.outcome === "synced") {
    return "synced";
  }
  return result?.outcome == null ? "cache_failed" : "skipped";
}

/** `All` 视图 Issues Tab 跨项目远端同步 hook：仅同步可见的 `remote` / `mixed` 项目。 */
export function useAllProjectsIssueSync({
  enabled,
  autoSyncEnabled,
  projectIds,
  loadProjectIssueSourceSettings,
}: {
  enabled: boolean;
  autoSyncEnabled: boolean;
  projectIds: readonly number[];
  loadProjectIssueSourceSettings: (
    projectId: number,
  ) => Promise<AllProjectsIssueSourceSettings>;
}): AllProjectsIssueSyncState {
  const projectIdsKey = projectIds.join(",");
  const stableProjectIds = useMemo(
    () => (projectIdsKey ? projectIdsKey.split(",").map(Number) : []),
    [projectIdsKey],
  );
  const activeScopeKey = enabled && projectIdsKey ? projectIdsKey : "";

  const [metadataSnapshot, setMetadataSnapshot] =
    useState<SyncMetadataSnapshot | null>(null);
  const [statusSnapshot, setStatusSnapshot] =
    useState<SyncStatusSnapshot | null>(null);
  const [syncingScopeKey, setSyncingScopeKey] = useState<string | null>(null);

  const pageVisible = usePageVisible();
  const windowFocused = useWindowFocus();

  const activeScopeKeyRef = useRef(activeScopeKey);
  const scopeEpochRef = useRef(0);
  const metadataSeqRef = useRef(0);
  const statusSeqRef = useRef(0);
  const syncTokenRef = useRef(0);
  const syncingRef = useRef(false);

  const scopedMetadata =
    activeScopeKey !== "" && metadataSnapshot?.scopeKey === activeScopeKey
      ? metadataSnapshot
      : null;
  const syncableProjectIds = useMemo(
    () => scopedMetadata?.syncableProjectIds ?? [],
    [scopedMetadata],
  );
  const autoSyncProjectIds = useMemo(
    () => scopedMetadata?.autoSyncProjectIds ?? [],
    [scopedMetadata],
  );
  const provider = scopedMetadata?.provider ?? null;
  const status =
    activeScopeKey !== "" && statusSnapshot?.scopeKey === activeScopeKey
      ? statusSnapshot.status
      : null;
  const syncing = activeScopeKey !== "" && syncingScopeKey === activeScopeKey;

  const syncableIdsRef = useRef<number[]>(syncableProjectIds);
  const autoSyncIdsRef = useRef<number[]>(autoSyncProjectIds);
  const loadSettingsRef = useRef(loadProjectIssueSourceSettings);

  useEffect(() => {
    activeScopeKeyRef.current = activeScopeKey;
    syncableIdsRef.current = syncableProjectIds;
    autoSyncIdsRef.current = autoSyncProjectIds;
    loadSettingsRef.current = loadProjectIssueSourceSettings;
  });

  const fetchAndStoreStatuses = useCallback(
    async (
      scopeKey: string,
      targetIds: readonly number[],
      fallbackError: string | null,
      epoch: number,
    ): Promise<void> => {
      const statusSeq = ++statusSeqRef.current;
      const statuses: Array<IssueSyncStatus | null> = new Array(
        targetIds.length,
      ).fill(null);
      await mapPool(
        targetIds,
        ALL_PROJECTS_SYNC_CONCURRENCY,
        async (id, index) => {
          if (epoch !== scopeEpochRef.current) {
            return;
          }
          statuses[index] = await getIssueSyncStatus(id).catch(() => null);
        },
      );
      if (
        epoch !== scopeEpochRef.current ||
        statusSeq !== statusSeqRef.current
      ) {
        return;
      }
      setStatusSnapshot({
        scopeKey,
        status: aggregateIssueSyncStatus(statuses, fallbackError),
      });
    },
    [],
  );

  const loadMetadataAndStatuses = useCallback(
    async (
      scopeKey: string,
      targetProjectIds: readonly number[],
      epoch: number,
    ): Promise<void> => {
      const metadataSeq = ++metadataSeqRef.current;
      const settingsResults: Array<AllProjectsIssueSourceSettings | null> =
        new Array(targetProjectIds.length).fill(null);
      await mapPool(
        targetProjectIds,
        ALL_PROJECTS_SYNC_CONCURRENCY,
        async (id, index) => {
          if (epoch !== scopeEpochRef.current) {
            return;
          }
          settingsResults[index] = await loadSettingsRef
            .current(id)
            .catch(() => null);
        },
      );
      if (
        epoch !== scopeEpochRef.current ||
        metadataSeq !== metadataSeqRef.current
      ) {
        return;
      }

      const syncable = settingsResults.filter(isSyncableSettings);
      const nextSyncableIds = syncable.map((item) => item.projectId);
      const nextAutoSyncIds = syncable
        .filter((item) => item.issueSyncEnabled)
        .map((item) => item.projectId);
      const nextProvider = resolveAggregatedProvider(syncable);

      setMetadataSnapshot({
        scopeKey,
        syncableProjectIds: nextSyncableIds,
        autoSyncProjectIds: nextAutoSyncIds,
        provider: nextProvider,
      });

      if (nextSyncableIds.length === 0) {
        setStatusSnapshot({ scopeKey, status: null });
        return;
      }
      await fetchAndStoreStatuses(scopeKey, nextSyncableIds, null, epoch);
    },
    [fetchAndStoreStatuses],
  );

  useEffect(() => {
    if (!activeScopeKey) {
      return undefined;
    }
    const epoch = scopeEpochRef.current;
    void loadMetadataAndStatuses(activeScopeKey, stableProjectIds, epoch);
    return () => {
      scopeEpochRef.current += 1;
      metadataSeqRef.current += 1;
      statusSeqRef.current += 1;
      syncTokenRef.current += 1;
      syncingRef.current = false;
      setSyncingScopeKey(null);
    };
  }, [activeScopeKey, loadMetadataAndStatuses, stableProjectIds]);

  const runSyncForIds = useCallback(
    async (
      resolveTargetIds: () => readonly number[],
      options?: SyncProjectIssuesOptions,
    ): Promise<AutoSyncResult> => {
      const scopeKey = activeScopeKeyRef.current;
      if (!scopeKey || syncingRef.current) {
        return "skipped";
      }
      const targetIds = [...resolveTargetIds()];
      if (targetIds.length === 0) {
        return "skipped";
      }

      const epoch = scopeEpochRef.current;
      const syncToken = ++syncTokenRef.current;
      syncingRef.current = true;
      setSyncingScopeKey(scopeKey);

      try {
        const outcomesByIndex: Array<ProjectSyncOutcome | null> = new Array(
          targetIds.length,
        ).fill(null);

        await mapPool(
          targetIds,
          ALL_PROJECTS_SYNC_CONCURRENCY,
          async (id, index) => {
            if (epoch !== scopeEpochRef.current) {
              return;
            }
            try {
              const result = options
                ? await syncProjectIssues(id, options)
                : await syncProjectIssues(id);
              outcomesByIndex[index] = classifyProjectSyncOutcome(result);
            } catch {
              outcomesByIndex[index] = "cache_failed";
            }
          },
        );
        if (epoch !== scopeEpochRef.current) {
          return "skipped";
        }

        // 并发乱序完成时按确定性优先级聚合：credential_expired 优先于 cache_failed。
        const firstError =
          outcomesByIndex.find((outcome) => outcome === "credential_expired") ??
          outcomesByIndex.find((outcome) => outcome === "cache_failed") ??
          null;
        const hasSynced = outcomesByIndex.includes("synced");

        await fetchAndStoreStatuses(
          scopeKey,
          syncableIdsRef.current,
          firstError,
          epoch,
        );
        if (epoch !== scopeEpochRef.current) {
          return "skipped";
        }
        if (firstError !== null) {
          return "failed";
        }
        return hasSynced ? "synced" : "skipped";
      } finally {
        if (syncToken === syncTokenRef.current) {
          syncingRef.current = false;
          setSyncingScopeKey(null);
        }
      }
    },
    [fetchAndStoreStatuses],
  );

  const runSync = useCallback(
    (): Promise<AutoSyncResult> =>
      runSyncForIds(() => syncableIdsRef.current, { fullSync: true }),
    [runSyncForIds],
  );

  const runAutoSync = useCallback(
    (): Promise<AutoSyncResult> => runSyncForIds(() => autoSyncIdsRef.current),
    [runSyncForIds],
  );

  const { noteManualResult } = useIssueAutoSync({
    isActive:
      autoSyncEnabled &&
      Boolean(activeScopeKey) &&
      pageVisible &&
      windowFocused &&
      autoSyncProjectIds.length > 0,
    intervalSeconds: ALL_PROJECTS_AUTO_SYNC_INTERVAL_SECONDS,
    runSync: runAutoSync,
  });

  const refresh = useCallback(() => {
    void runSync().then(noteManualResult);
  }, [noteManualResult, runSync]);

  useEffect(() => {
    if (!activeScopeKey) {
      return undefined;
    }
    return subscribeTauriEvent<IssueSyncChangedEvent>(
      ISSUE_SYNC_CHANGED_EVENT,
      (payload) => {
        if (
          typeof payload?.projectId !== "number" ||
          !syncableIdsRef.current.includes(payload.projectId)
        ) {
          return;
        }
        void fetchAndStoreStatuses(
          activeScopeKey,
          syncableIdsRef.current,
          null,
          scopeEpochRef.current,
        );
      },
    );
  }, [activeScopeKey, fetchAndStoreStatuses]);

  useEffect(() => {
    if (!activeScopeKey) {
      return undefined;
    }
    return subscribeTauriEvent<ProjectListChangedEvent>(
      PROJECT_LIST_CHANGED_EVENT,
      () => {
        void loadMetadataAndStatuses(
          activeScopeKey,
          stableProjectIds,
          scopeEpochRef.current,
        );
      },
    );
  }, [activeScopeKey, loadMetadataAndStatuses, stableProjectIds]);

  return {
    hasSyncableProjects: syncableProjectIds.length > 0,
    provider,
    status,
    syncing,
    runSync,
    refresh,
  };
}
