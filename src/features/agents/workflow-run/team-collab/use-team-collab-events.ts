import { useCallback, useEffect, useReducer, useRef, useState } from "react";

import { type AgentMessageAttachment } from "../../../../shared/commands/standalone-agent-session-commands";
import {
  listWorkflowRunEvents,
  type WorkflowProgressEvent,
  type WorkflowRunEventRecord,
} from "../../../../shared/commands/workflow-run-commands";
import { useTauriEvent } from "../../../../shared/tauri-event/use-tauri-event";
import {
  WORKFLOW_PROGRESS_EVENT,
  isWorkflowRunEventForProject,
} from "../workflow-run-events";
import type { TeamCollabPendingSteer } from "./team-collab-types";

export interface UseTeamCollabEventsInput {
  projectId: number | null;
  runId: number | null;
  onProgressEvent?: (event: WorkflowProgressEvent) => void;
}

export interface AddPendingSteerInput {
  clientId: string;
  nodeId: string;
  attempt: number;
  message: string;
  targetMemberName: string;
  createdAt?: number;
  attachments?: AgentMessageAttachment[];
}

export interface UseTeamCollabEventsResult {
  events: WorkflowRunEventRecord[];
  pendingSteers: TeamCollabPendingSteer[];
  isLoading: boolean;
  isInitialized: boolean;
  errorMessage: string | null;
  addPendingSteer: (input: AddPendingSteerInput) => void;
  markPendingSteerFailed: (clientId: string, errorMessage: string) => void;
  removePendingSteer: (clientId: string) => void;
  mergeConfirmedEvent: (
    event: WorkflowRunEventRecord,
    matchedClientId?: string,
  ) => void;
  reloadEvents: () => void;
}

interface TeamCollabEventsState {
  runKey: string | null;
  events: WorkflowRunEventRecord[];
  pendingSteers: TeamCollabPendingSteer[];
  isLoading: boolean;
  errorMessage: string | null;
}

type EventsAction =
  | { type: "PREPARE_RUN"; runKey: string | null; loading: boolean }
  | { type: "LOAD_SUCCESS"; incoming: readonly WorkflowRunEventRecord[] }
  | { type: "LOAD_ERROR"; errorMessage: string }
  | {
      type: "MERGE_EVENTS";
      incoming: readonly WorkflowRunEventRecord[];
      matchedClientId?: string;
    }
  | { type: "ADD_PENDING_STEER"; steer: TeamCollabPendingSteer }
  | { type: "MARK_PENDING_FAILED"; clientId: string; errorMessage: string }
  | { type: "REMOVE_PENDING_STEER"; clientId: string };

const INITIAL_STATE: TeamCollabEventsState = {
  runKey: null,
  events: [],
  pendingSteers: [],
  isLoading: false,
  errorMessage: null,
};

function readSteerMessage(payload: unknown): string {
  if (
    payload == null ||
    typeof payload !== "object" ||
    Array.isArray(payload)
  ) {
    return "";
  }
  const msg = (payload as Record<string, unknown>).message;
  return typeof msg === "string" ? msg.trim() : "";
}

function reconcilePendingWithSteerEvents(
  pending: readonly TeamCollabPendingSteer[],
  steerEvents: readonly WorkflowRunEventRecord[],
): TeamCollabPendingSteer[] {
  if (pending.length === 0) {
    return [];
  }
  const next = [...pending];
  for (const evt of steerEvents) {
    if (!evt.nodeId) continue;
    const msg = readSteerMessage(evt.payload);
    const idx = next.findIndex(
      (item) =>
        item.status === "delivering" &&
        item.nodeId === evt.nodeId &&
        item.attempt === evt.attempt &&
        item.message.trim() === msg,
    );
    if (idx !== -1) {
      next.splice(idx, 1);
    }
  }
  return next;
}

function mergeEventsAndReconcile(
  state: TeamCollabEventsState,
  incoming: readonly WorkflowRunEventRecord[],
  matchedClientId?: string,
): Pick<TeamCollabEventsState, "events" | "pendingSteers"> {
  const existingSeqs = new Set(state.events.map((e) => e.seq));
  const fresh = incoming.filter((e) => !existingSeqs.has(e.seq));
  const events =
    fresh.length > 0
      ? [...state.events, ...fresh].sort((a, b) => a.seq - b.seq)
      : state.events;

  if (matchedClientId) {
    return {
      events,
      pendingSteers: state.pendingSteers.filter(
        (item) => item.clientId !== matchedClientId,
      ),
    };
  }
  const steerEvents = fresh.filter((e) => e.eventType === "user_steer");
  return {
    events,
    pendingSteers:
      steerEvents.length > 0
        ? reconcilePendingWithSteerEvents(state.pendingSteers, steerEvents)
        : state.pendingSteers,
  };
}

function eventsReducer(
  state: TeamCollabEventsState,
  action: EventsAction,
): TeamCollabEventsState {
  switch (action.type) {
    case "PREPARE_RUN":
      if (state.runKey !== action.runKey) {
        return {
          runKey: action.runKey,
          events: [],
          pendingSteers: [],
          isLoading: action.loading,
          errorMessage: null,
        };
      }
      return { ...state, isLoading: action.loading, errorMessage: null };
    case "LOAD_SUCCESS": {
      const merged = mergeEventsAndReconcile(state, action.incoming);
      return { ...state, ...merged, isLoading: false, errorMessage: null };
    }
    case "LOAD_ERROR":
      return { ...state, isLoading: false, errorMessage: action.errorMessage };
    case "MERGE_EVENTS": {
      const merged = mergeEventsAndReconcile(
        state,
        action.incoming,
        action.matchedClientId,
      );
      return { ...state, ...merged };
    }
    case "ADD_PENDING_STEER":
      return {
        ...state,
        pendingSteers: [...state.pendingSteers, action.steer],
      };
    case "MARK_PENDING_FAILED":
      return {
        ...state,
        pendingSteers: state.pendingSteers.map((item) =>
          item.clientId === action.clientId
            ? { ...item, status: "failed", errorMessage: action.errorMessage }
            : item,
        ),
      };
    case "REMOVE_PENDING_STEER":
      return {
        ...state,
        pendingSteers: state.pendingSteers.filter(
          (item) => item.clientId !== action.clientId,
        ),
      };
  }
}

/**
 * 水合 Workflow Run 事件流并实时增量合并 WORKFLOW_PROGRESS_EVENT，
 * 管理乐观 user_steer 状态与 runId 切换/卸载时的请求 epoch 失效。
 */
export function useTeamCollabEvents(
  input: UseTeamCollabEventsInput,
): UseTeamCollabEventsResult {
  const { projectId, runId, onProgressEvent } = input;
  const expectedRunKey =
    runId == null ? null : `${projectId ?? "all"}:${runId}`;
  const [state, dispatch] = useReducer(eventsReducer, INITIAL_STATE);
  const [reloadNonce, setReloadNonce] = useState(0);
  const epochRef = useRef(0);
  const onProgressEventRef = useRef(onProgressEvent);

  useEffect(() => {
    onProgressEventRef.current = onProgressEvent;
  }, [onProgressEvent]);

  useEffect(() => {
    epochRef.current += 1;
    const epoch = epochRef.current;

    dispatch({
      type: "PREPARE_RUN",
      runKey: expectedRunKey,
      loading: runId != null,
    });

    if (runId == null) {
      return () => {
        epochRef.current += 1;
      };
    }

    void listWorkflowRunEvents({ runId })
      .then((res) => {
        if (epochRef.current !== epoch) return;
        dispatch({ type: "LOAD_SUCCESS", incoming: res.events });
      })
      .catch((err: unknown) => {
        if (epochRef.current !== epoch) return;
        dispatch({
          type: "LOAD_ERROR",
          errorMessage: err instanceof Error ? err.message : String(err),
        });
      });

    return () => {
      epochRef.current += 1;
    };
  }, [expectedRunKey, runId, reloadNonce]);

  useTauriEvent<WorkflowProgressEvent>(WORKFLOW_PROGRESS_EVENT, (payload) => {
    if (!isWorkflowRunEventForProject(payload, projectId)) return;
    if (runId == null || payload.runId !== runId) return;
    dispatch({ type: "MERGE_EVENTS", incoming: [payload] });
    onProgressEventRef.current?.(payload);
  });

  const addPendingSteer = useCallback(
    (item: AddPendingSteerInput) => {
      if (runId == null) return;
      dispatch({
        type: "ADD_PENDING_STEER",
        steer: {
          clientId: item.clientId,
          runId,
          nodeId: item.nodeId,
          attempt: item.attempt,
          message: item.message,
          targetMemberName: item.targetMemberName,
          createdAt: item.createdAt ?? Date.now(),
          status: "delivering",
          attachments: item.attachments,
        },
      });
    },
    [runId],
  );

  const markPendingSteerFailed = useCallback(
    (clientId: string, errorMessage: string) => {
      dispatch({ type: "MARK_PENDING_FAILED", clientId, errorMessage });
    },
    [],
  );

  const removePendingSteer = useCallback((clientId: string) => {
    dispatch({ type: "REMOVE_PENDING_STEER", clientId });
  }, []);

  const mergeConfirmedEvent = useCallback(
    (event: WorkflowRunEventRecord, matchedClientId?: string) => {
      if (runId == null || event.runId !== runId) return;
      dispatch({
        type: "MERGE_EVENTS",
        incoming: [event],
        matchedClientId,
      });
    },
    [runId],
  );

  const reloadEvents = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  return {
    events: state.events,
    pendingSteers: state.pendingSteers,
    isLoading: state.isLoading,
    isInitialized:
      runId == null || (state.runKey === expectedRunKey && !state.isLoading),
    errorMessage: state.errorMessage,
    addPendingSteer,
    markPendingSteerFailed,
    removePendingSteer,
    mergeConfirmedEvent,
    reloadEvents,
  };
}
