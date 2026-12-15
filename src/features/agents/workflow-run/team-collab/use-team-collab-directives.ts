import { useCallback, useEffect, useReducer, useRef, useState } from "react";

import { getCommandErrorMessage } from "../../../../shared/commands/command-error";
import {
  decideWorkflowPlanRevision,
  listChildIssues,
  listWorkflowPlanRevisions,
  type ChildIssueRecord,
  type WorkflowPlanRevisionRecord,
} from "../../../../shared/commands/workflow-directive-commands";
import type { WorkflowProgressEvent } from "../../../../shared/commands/workflow-run-commands";
import { useI18n } from "../../../../shared/i18n/i18n";

export interface UseTeamCollabDirectivesInput {
  projectId: number | null;
  runId: number | null;
  issueId: number | null;
  onRefreshRun?: () => void;
}

export interface UseTeamCollabDirectivesResult {
  planRevisions: WorkflowPlanRevisionRecord[];
  childIssues: ChildIssueRecord[];
  submittingRevisionId: number | null;
  revisionErrorById: Readonly<Record<number, string>>;
  approvePlanRevision: (revisionId: number) => Promise<void>;
  rejectPlanRevision: (revisionId: number) => Promise<void>;
  handleProgressEvent: (event: WorkflowProgressEvent) => void;
  reloadDirectives: () => void;
}

interface DirectivesState {
  planRevisions: WorkflowPlanRevisionRecord[];
  childIssues: ChildIssueRecord[];
  submittingRevisionId: number | null;
  revisionErrorById: Record<number, string>;
}

const INITIAL_STATE: DirectivesState = {
  planRevisions: [],
  childIssues: [],
  submittingRevisionId: null,
  revisionErrorById: {},
};

type DirectivesAction =
  | { type: "RESET" }
  | { type: "SET_REVISIONS"; revisions: WorkflowPlanRevisionRecord[] }
  | { type: "SET_CHILD_ISSUES"; issues: ChildIssueRecord[] }
  | { type: "START_DECIDE"; revisionId: number }
  | { type: "DECIDE_SUCCESS"; revision: WorkflowPlanRevisionRecord }
  | { type: "DECIDE_ERROR"; revisionId: number; message: string }
  | { type: "DECIDE_SETTLED" };

function directivesReducer(
  state: DirectivesState,
  action: DirectivesAction,
): DirectivesState {
  switch (action.type) {
    case "RESET":
      return INITIAL_STATE;
    case "SET_REVISIONS":
      return { ...state, planRevisions: action.revisions };
    case "SET_CHILD_ISSUES":
      return { ...state, childIssues: action.issues };
    case "START_DECIDE": {
      const nextErrors = { ...state.revisionErrorById };
      delete nextErrors[action.revisionId];
      return {
        ...state,
        submittingRevisionId: action.revisionId,
        revisionErrorById: nextErrors,
      };
    }
    case "DECIDE_SUCCESS":
      return {
        ...state,
        planRevisions: state.planRevisions.map((item) =>
          item.id === action.revision.id ? action.revision : item,
        ),
      };
    case "DECIDE_ERROR":
      return {
        ...state,
        revisionErrorById: {
          ...state.revisionErrorById,
          [action.revisionId]: action.message,
        },
      };
    case "DECIDE_SETTLED":
      return { ...state, submittingRevisionId: null };
  }
}

/**
 * 管理小队协作流中的计划修订提案（`listWorkflowPlanRevisions` / `decideWorkflowPlanRevision`）
 * 与子 Issue 列表（`listChildIssues`）的加载、事件刷新和并发安全。
 */
export function useTeamCollabDirectives(
  input: UseTeamCollabDirectivesInput,
): UseTeamCollabDirectivesResult {
  const { projectId, runId, issueId, onRefreshRun } = input;
  const { t } = useI18n();
  const [state, dispatch] = useReducer(directivesReducer, INITIAL_STATE);
  const [reloadNonce, setReloadNonce] = useState(0);
  const epochRef = useRef(0);

  useEffect(() => {
    epochRef.current += 1;
    const epoch = epochRef.current;

    if (runId == null || runId <= 0) {
      dispatch({ type: "RESET" });
      return () => {
        epochRef.current += 1;
      };
    }

    void listWorkflowPlanRevisions({ runId })
      .then((res) => {
        if (epochRef.current !== epoch) return;
        dispatch({ type: "SET_REVISIONS", revisions: res.revisions });
      })
      .catch(() => {
        if (epochRef.current !== epoch) return;
        dispatch({ type: "SET_REVISIONS", revisions: [] });
      });

    if (projectId != null && projectId > 0 && issueId != null && issueId > 0) {
      void listChildIssues({ projectId, parentIssueId: issueId })
        .then((res) => {
          if (epochRef.current !== epoch) return;
          dispatch({ type: "SET_CHILD_ISSUES", issues: res.issues });
        })
        .catch(() => {
          if (epochRef.current !== epoch) return;
          dispatch({ type: "SET_CHILD_ISSUES", issues: [] });
        });
    } else {
      dispatch({ type: "SET_CHILD_ISSUES", issues: [] });
    }

    return () => {
      epochRef.current += 1;
    };
  }, [issueId, projectId, reloadNonce, runId]);

  const reloadDirectives = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  const handleProgressEvent = useCallback(
    (payload: WorkflowProgressEvent) => {
      if (
        payload.eventType === "plan_revision_proposed" ||
        payload.eventType === "plan_revision_applied" ||
        payload.eventType === "plan_revision_rejected" ||
        payload.eventType === "child_issue_created" ||
        payload.eventType === "child_stage_advanced" ||
        payload.eventType === "child_barrier_released"
      ) {
        reloadDirectives();
      }
    },
    [reloadDirectives],
  );

  const decideRevision = useCallback(
    async (revisionId: number, approve: boolean) => {
      const requestEpoch = epochRef.current;
      dispatch({ type: "START_DECIDE", revisionId });
      try {
        const res = await decideWorkflowPlanRevision({
          revisionId,
          approve,
        });
        if (epochRef.current !== requestEpoch) return;
        dispatch({ type: "DECIDE_SUCCESS", revision: res.revision });
        onRefreshRun?.();
      } catch (error: unknown) {
        if (epochRef.current !== requestEpoch) return;
        dispatch({
          type: "DECIDE_ERROR",
          revisionId,
          message: getCommandErrorMessage(error, t),
        });
      } finally {
        if (epochRef.current === requestEpoch) {
          dispatch({ type: "DECIDE_SETTLED" });
        }
      }
    },
    [onRefreshRun, t],
  );

  const approvePlanRevision = useCallback(
    (revisionId: number) => decideRevision(revisionId, true),
    [decideRevision],
  );

  const rejectPlanRevision = useCallback(
    (revisionId: number) => decideRevision(revisionId, false),
    [decideRevision],
  );

  return {
    planRevisions: state.planRevisions,
    childIssues: state.childIssues,
    submittingRevisionId: state.submittingRevisionId,
    revisionErrorById: state.revisionErrorById,
    approvePlanRevision,
    rejectPlanRevision,
    handleProgressEvent,
    reloadDirectives,
  };
}
