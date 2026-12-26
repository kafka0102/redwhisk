import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type RefObject,
  type SetStateAction,
} from "react";

import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import {
  listWorkflowRuns,
  type WorkflowRunDetail,
} from "../../../shared/commands/workflow-run-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import { subscribeTauriEvent } from "../../../shared/tauri-event/use-tauri-event";
import type { AgentSessionListItem } from "../agent-session-commands";
import { createSessionListRefreshScheduler } from "../session-list-refresh-scheduler";
import {
  WORKFLOW_NODE_UPDATED_EVENT,
  WORKFLOW_RUN_UPDATED_EVENT,
  isWorkflowRunEventForProject,
  type WorkflowNodeUpdatedEvent,
  type WorkflowRunUpdatedEvent,
} from "./workflow-run-events";
import {
  isSyntheticWorkflowSessionId,
  type WorkflowRunsProjectionResult,
} from "./workflow-run-projection";
import {
  createWorkflowRunsProjector,
  mergeWorkflowRunsWithStructuralSharing,
} from "./workflow-run-structural-sharing";

const WORKFLOW_RUN_REFRESH_DEBOUNCE_MS = 100;

export interface UseWorkflowRunsWorkbenchOptions {
  sessions: readonly AgentSessionListItem[];
  selectedSessionId: number | null;
  onSelectSessionId?: (sessionId: number | null) => void;
  pendingPermissionSessionIds?: ReadonlySet<number>;
  projectId?: number | null;
}

export interface UseWorkflowRunsWorkbenchResult extends WorkflowRunsProjectionResult {
  runs: WorkflowRunDetail[];
  isLoadingRuns: boolean;
  runsError: string | null;
  openMemberSessionIdsByRunId: Readonly<Record<number, number[]>>;
  openMemberTab: (runId: number, sessionId: number) => void;
  closeMemberTab: (runId: number, sessionId: number) => void;
  refreshRuns: () => Promise<WorkflowRunDetail[]>;
}

async function fetchWorkflowRunsSnapshot({
  projectId,
  seq,
  isMountedRef,
  requestSeqRef,
  tRef,
  setRuns,
  setRunsError,
  setIsLoadingRuns,
}: {
  projectId: number | null;
  seq: number;
  isMountedRef: RefObject<boolean>;
  requestSeqRef: MutableRefObject<number>;
  tRef: RefObject<ReturnType<typeof useI18n>["t"]>;
  setRuns: Dispatch<SetStateAction<WorkflowRunDetail[]>>;
  setRunsError: Dispatch<SetStateAction<string | null>>;
  setIsLoadingRuns: Dispatch<SetStateAction<boolean>>;
}): Promise<WorkflowRunDetail[]> {
  try {
    const response = await listWorkflowRuns(
      projectId != null ? { projectId } : {},
    );
    const nextRuns = Array.isArray(response?.runs) ? response.runs : [];
    if (isMountedRef.current && requestSeqRef.current === seq) {
      setRuns((prev) => mergeWorkflowRunsWithStructuralSharing(prev, nextRuns));
      setRunsError(null);
    }
    return nextRuns;
  } catch (error: unknown) {
    if (isMountedRef.current && requestSeqRef.current === seq) {
      setRunsError(getCommandErrorMessage(error, tRef.current));
    }
    return [];
  } finally {
    if (isMountedRef.current && requestSeqRef.current === seq) {
      setIsLoadingRuns(false);
    }
  }
}

export function useWorkflowRunsWorkbench({
  sessions,
  selectedSessionId,
  onSelectSessionId,
  pendingPermissionSessionIds,
  projectId = null,
}: UseWorkflowRunsWorkbenchOptions): UseWorkflowRunsWorkbenchResult {
  const { t } = useI18n();
  const [runs, setRuns] = useState<WorkflowRunDetail[]>([]);
  const [isLoadingRuns, setIsLoadingRuns] = useState(true);
  const [runsError, setRunsError] = useState<string | null>(null);
  const [openMemberSessionIdsByRunId, setOpenMemberSessionIdsByRunId] =
    useState<Record<number, number[]>>({});

  const isMountedRef = useRef(true);
  const requestSeqRef = useRef(0);
  const onSelectSessionIdRef = useRef(onSelectSessionId);
  const tRef = useRef(t);

  useEffect(() => {
    onSelectSessionIdRef.current = onSelectSessionId;
    tRef.current = t;
  }, [onSelectSessionId, t]);

  const refreshRuns = useCallback(() => {
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    return fetchWorkflowRunsSnapshot({
      projectId,
      seq,
      isMountedRef,
      requestSeqRef,
      tRef,
      setRuns,
      setRunsError,
      setIsLoadingRuns,
    });
  }, [projectId]);

  useEffect(() => {
    isMountedRef.current = true;
    const scheduler = createSessionListRefreshScheduler({
      debounceMs: WORKFLOW_RUN_REFRESH_DEBOUNCE_MS,
      onRefresh: async () => {
        await refreshRuns();
      },
    });

    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    void fetchWorkflowRunsSnapshot({
      projectId,
      seq,
      isMountedRef,
      requestSeqRef,
      tRef,
      setRuns,
      setRunsError,
      setIsLoadingRuns,
    });

    const unsubRun = subscribeTauriEvent<WorkflowRunUpdatedEvent>(
      WORKFLOW_RUN_UPDATED_EVENT,
      (event) => {
        if (isWorkflowRunEventForProject(event, projectId)) {
          scheduler.schedule();
        }
      },
    );
    const unsubNode = subscribeTauriEvent<WorkflowNodeUpdatedEvent>(
      WORKFLOW_NODE_UPDATED_EVENT,
      (event) => {
        if (isWorkflowRunEventForProject(event, projectId)) {
          scheduler.schedule();
        }
      },
    );

    return () => {
      isMountedRef.current = false;
      scheduler.dispose();
      unsubRun();
      unsubNode();
    };
  }, [projectId, refreshRuns]);

  useEffect(() => {
    if (!isSyntheticWorkflowSessionId(selectedSessionId)) {
      return;
    }
    for (const detail of runs) {
      if (
        -detail.run.id === selectedSessionId &&
        detail.run.anchorSessionId != null
      ) {
        onSelectSessionIdRef.current?.(detail.run.anchorSessionId);
        break;
      }
    }
  }, [runs, selectedSessionId]);

  const openMemberTab = useCallback((runId: number, sessionId: number) => {
    if (isSyntheticWorkflowSessionId(sessionId)) {
      return;
    }
    setOpenMemberSessionIdsByRunId((prev) => {
      const existing = prev[runId] ?? [];
      if (existing.includes(sessionId)) {
        return prev;
      }
      return { ...prev, [runId]: [...existing, sessionId] };
    });
  }, []);

  const closeMemberTab = useCallback((runId: number, sessionId: number) => {
    setOpenMemberSessionIdsByRunId((prev) => {
      const existing = prev[runId];
      if (!existing || !existing.includes(sessionId)) {
        return prev;
      }
      const next = existing.filter((id) => id !== sessionId);
      if (next.length === 0) {
        const rest = { ...prev };
        delete rest[runId];
        return rest;
      }
      return { ...prev, [runId]: next };
    });
  }, []);

  const [projectWorkflowRunsWithSharing] = useState(() =>
    createWorkflowRunsProjector(),
  );

  const projection = useMemo(
    () =>
      projectWorkflowRunsWithSharing({
        sessions,
        runs,
        pendingPermissionSessionIds,
      }),
    [
      pendingPermissionSessionIds,
      projectWorkflowRunsWithSharing,
      runs,
      sessions,
    ],
  );

  return {
    ...projection,
    runs,
    isLoadingRuns,
    runsError,
    openMemberSessionIdsByRunId,
    openMemberTab,
    closeMemberTab,
    refreshRuns,
  };
}
