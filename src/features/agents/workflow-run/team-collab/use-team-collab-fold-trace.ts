import { useCallback, useEffect, useReducer, useRef } from "react";

import { readAgentTimeline } from "../../agent-session-commands";
import {
  createInitialState,
  messageStreamReducer,
} from "../../message-stream/message-stream-reducer";
import type { MessageStreamEntry } from "../../message-stream/message-stream-types";
import type {
  TeamCollabMemberSlotItem,
  TeamCollabSlotPhase,
} from "./team-collab-types";

const SETTLE_FLASH_MS = 1500;

export interface UseTeamCollabFoldTraceInput {
  projectId: number | null;
  runId: number | null;
  slots: readonly TeamCollabMemberSlotItem[];
}

export interface SlotTimelineTraceState {
  entries: MessageStreamEntry[];
  isLoading: boolean;
  errorMessage: string | null;
  loaded: boolean;
}

export interface UseTeamCollabFoldTraceResult {
  expandedSlotIds: ReadonlySet<string>;
  justSettledSlotId: string | null;
  traceBySlotId: Readonly<Record<string, SlotTimelineTraceState>>;
  toggleSlot: (slot: TeamCollabMemberSlotItem) => void;
  retrySlot: (slot: TeamCollabMemberSlotItem) => void;
}

interface FoldTraceState {
  expandedSlotIds: Set<string>;
  justSettledSlotId: string | null;
  traceBySlotId: Record<string, SlotTimelineTraceState>;
}

type FoldTraceAction =
  | { type: "RESET" }
  | { type: "SETTLE_SLOTS"; settledIds: string[]; latestId: string }
  | { type: "CLEAR_SETTLE_FLASH" }
  | { type: "SET_EXPANDED"; slotId: string; expanded: boolean }
  | { type: "SET_SLOT_TRACE"; slotId: string; trace: SlotTimelineTraceState };

function createEmptyFoldState(): FoldTraceState {
  return {
    expandedSlotIds: new Set<string>(),
    justSettledSlotId: null,
    traceBySlotId: {},
  };
}

function foldTraceReducer(
  state: FoldTraceState,
  action: FoldTraceAction,
): FoldTraceState {
  switch (action.type) {
    case "RESET":
      return createEmptyFoldState();
    case "SETTLE_SLOTS": {
      const nextExpanded = new Set(state.expandedSlotIds);
      let changed = false;
      for (const id of action.settledIds) {
        if (nextExpanded.delete(id)) changed = true;
      }
      return {
        ...state,
        expandedSlotIds: changed ? nextExpanded : state.expandedSlotIds,
        justSettledSlotId: action.latestId,
      };
    }
    case "CLEAR_SETTLE_FLASH":
      return { ...state, justSettledSlotId: null };
    case "SET_EXPANDED": {
      const nextExpanded = new Set(state.expandedSlotIds);
      if (action.expanded) {
        nextExpanded.add(action.slotId);
      } else {
        nextExpanded.delete(action.slotId);
      }
      return { ...state, expandedSlotIds: nextExpanded };
    }
    case "SET_SLOT_TRACE":
      return {
        ...state,
        traceBySlotId: {
          ...state.traceBySlotId,
          [action.slotId]: action.trace,
        },
      };
  }
}

/**
 * 管理小队协作流历史节点槽位的展开/折叠、按需 readAgentTimeline 回读缓存，
 * 以及节点离开 streaming 态时的原地自动折叠与高亮闪动状态机。
 */
export function useTeamCollabFoldTrace(
  input: UseTeamCollabFoldTraceInput,
): UseTeamCollabFoldTraceResult {
  const { projectId, runId, slots } = input;
  const [state, dispatch] = useReducer(
    foldTraceReducer,
    undefined,
    createEmptyFoldState,
  );

  const epochRef = useRef(0);
  const expandedRef = useRef<Set<string>>(new Set());
  const traceRef = useRef<Record<string, SlotTimelineTraceState>>({});
  const prevPhaseBySlotIdRef = useRef<Map<string, TeamCollabSlotPhase>>(
    new Map(),
  );
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearSettleTimer = useCallback(() => {
    if (settleTimerRef.current != null) {
      clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    expandedRef.current = state.expandedSlotIds;
    traceRef.current = state.traceBySlotId;
  }, [state]);

  useEffect(() => {
    epochRef.current += 1;
    clearSettleTimer();
    prevPhaseBySlotIdRef.current.clear();
    expandedRef.current = new Set();
    traceRef.current = {};
    dispatch({ type: "RESET" });

    return () => {
      epochRef.current += 1;
      clearSettleTimer();
    };
  }, [projectId, runId, clearSettleTimer]);

  useEffect(() => {
    const prevPhases = prevPhaseBySlotIdRef.current;
    const newlySettledIds: string[] = [];
    const nextPhases = new Map<string, TeamCollabSlotPhase>();

    for (const slot of slots) {
      nextPhases.set(slot.id, slot.phase);
      const prevPhase = prevPhases.get(slot.id);
      if (
        prevPhase === "streaming" &&
        (slot.phase === "settled" || slot.phase === "gate")
      ) {
        newlySettledIds.push(slot.id);
      }
    }
    prevPhaseBySlotIdRef.current = nextPhases;

    if (newlySettledIds.length === 0) return;

    const nextExpanded = new Set(expandedRef.current);
    for (const id of newlySettledIds) nextExpanded.delete(id);
    expandedRef.current = nextExpanded;

    const latestId = newlySettledIds[newlySettledIds.length - 1];
    dispatch({
      type: "SETTLE_SLOTS",
      settledIds: newlySettledIds,
      latestId,
    });
    clearSettleTimer();
    settleTimerRef.current = setTimeout(() => {
      settleTimerRef.current = null;
      dispatch({ type: "CLEAR_SETTLE_FLASH" });
    }, SETTLE_FLASH_MS);
  }, [slots, clearSettleTimer]);

  const setSlotTrace = useCallback(
    (slotId: string, trace: SlotTimelineTraceState) => {
      traceRef.current = { ...traceRef.current, [slotId]: trace };
      dispatch({ type: "SET_SLOT_TRACE", slotId, trace });
    },
    [],
  );

  const loadSlotTrace = useCallback(
    (slot: TeamCollabMemberSlotItem) => {
      if (
        projectId == null ||
        slot.sessionId == null ||
        slot.sessionId <= 0 ||
        slot.displayMode === "tui"
      ) {
        setSlotTrace(slot.id, {
          entries: [],
          isLoading: false,
          errorMessage: null,
          loaded: true,
        });
        return;
      }

      const epoch = epochRef.current;
      setSlotTrace(slot.id, {
        entries: traceRef.current[slot.id]?.entries ?? [],
        isLoading: true,
        errorMessage: null,
        loaded: false,
      });

      void readAgentTimeline({ projectId, sessionId: slot.sessionId })
        .then((res) => {
          if (epochRef.current !== epoch) return;
          const hydrated = messageStreamReducer(createInitialState(), {
            type: "HYDRATE",
            items: res.items,
            effort: res.effort,
            model: res.model,
            pendingPermissions: res.pendingPermissions,
          });
          setSlotTrace(slot.id, {
            entries: hydrated.entries,
            isLoading: false,
            errorMessage: null,
            loaded: true,
          });
        })
        .catch((err: unknown) => {
          if (epochRef.current !== epoch) return;
          setSlotTrace(slot.id, {
            entries: [],
            isLoading: false,
            errorMessage: err instanceof Error ? err.message : String(err),
            loaded: false,
          });
        });
    },
    [projectId, setSlotTrace],
  );

  const toggleSlot = useCallback(
    (slot: TeamCollabMemberSlotItem) => {
      const next = new Set(expandedRef.current);
      if (next.has(slot.id)) {
        next.delete(slot.id);
        expandedRef.current = next;
        dispatch({ type: "SET_EXPANDED", slotId: slot.id, expanded: false });
        return;
      }
      next.add(slot.id);
      expandedRef.current = next;
      dispatch({ type: "SET_EXPANDED", slotId: slot.id, expanded: true });
      const cached = traceRef.current[slot.id];
      if (cached?.loaded || cached?.isLoading) {
        return;
      }
      loadSlotTrace(slot);
    },
    [loadSlotTrace],
  );

  const retrySlot = useCallback(
    (slot: TeamCollabMemberSlotItem) => {
      if (!expandedRef.current.has(slot.id)) {
        const next = new Set(expandedRef.current);
        next.add(slot.id);
        expandedRef.current = next;
        dispatch({ type: "SET_EXPANDED", slotId: slot.id, expanded: true });
      }
      loadSlotTrace(slot);
    },
    [loadSlotTrace],
  );

  return {
    expandedSlotIds: state.expandedSlotIds,
    justSettledSlotId: state.justSettledSlotId,
    traceBySlotId: state.traceBySlotId,
    toggleSlot,
    retrySlot,
  };
}
