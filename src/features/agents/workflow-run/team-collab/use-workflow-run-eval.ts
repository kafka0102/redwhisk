import { useCallback, useEffect, useRef, useState } from "react";

import { getCommandErrorMessage } from "../../../../shared/commands/command-error";
import {
  applyRunEvalRecommendation,
  getWorkflowRunTelemetryAndEval,
  recalculateWorkflowRunEval,
  type WorkflowRunEvalRecord,
  type WorkflowRunNodeTelemetryRecord,
} from "../../../../shared/commands/workflow-eval-commands";
import type { WorkflowRunStatus } from "../../../../shared/commands/workflow-run-commands";
import { useI18n } from "../../../../shared/i18n/i18n";

export function isTerminalWorkflowRunStatus(
  status: WorkflowRunStatus,
): boolean {
  return (
    status === "completed" || status === "failed" || status === "cancelled"
  );
}

export interface UseWorkflowRunEvalOptions {
  runId: number;
  status: WorkflowRunStatus;
}

export interface UseWorkflowRunEvalResult {
  evalRecord: WorkflowRunEvalRecord | null;
  telemetry: WorkflowRunNodeTelemetryRecord[];
  isLoading: boolean;
  errorMessage: string | null;
  applyingRecommendationId: string | null;
  applyErrorById: Record<string, string>;
  isRecalculating: boolean;
  recalculateErrorMessage: string | null;
  applyRecommendation: (recommendationId: string) => Promise<void>;
  recalculate: () => Promise<void>;
  reload: () => void;
}

/**
 * 仅在 WorkflowRun 进入终态后拉取并维护 RunEval 评分与 Telemetry 汇总，支持采纳建议并防竞态。
 */
export function useWorkflowRunEval({
  runId,
  status,
}: UseWorkflowRunEvalOptions): UseWorkflowRunEvalResult {
  const { t } = useI18n();
  const isTerminal = isTerminalWorkflowRunStatus(status);
  const [evalRecord, setEvalRecord] = useState<WorkflowRunEvalRecord | null>(
    null,
  );
  const [telemetry, setTelemetry] = useState<WorkflowRunNodeTelemetryRecord[]>(
    [],
  );
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [applyingRecommendationId, setApplyingRecommendationId] = useState<
    string | null
  >(null);
  const [applyErrorById, setApplyErrorById] = useState<Record<string, string>>(
    {},
  );
  const [isRecalculating, setIsRecalculating] = useState(false);
  const [recalculateErrorMessage, setRecalculateErrorMessage] = useState<
    string | null
  >(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const activeRunIdRef = useRef(runId);
  const epochRef = useRef(0);
  const isRecalculatingRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    epochRef.current += 1;
    activeRunIdRef.current = runId;
    isRecalculatingRef.current = false;
    setApplyingRecommendationId(null);
    setApplyErrorById({});
    setIsRecalculating(false);
    setRecalculateErrorMessage(null);

    if (!isTerminal) {
      setEvalRecord(null);
      setTelemetry([]);
      setIsLoading(false);
      setErrorMessage(null);
      return;
    }

    let cancelled = false;
    setIsLoading(true);
    setErrorMessage(null);

    void getWorkflowRunTelemetryAndEval({ runId })
      .then((response) => {
        if (cancelled) return;
        setTelemetry(response.telemetry);
        setEvalRecord(response.eval);
        setIsLoading(false);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setTelemetry([]);
        setEvalRecord(null);
        setErrorMessage(getCommandErrorMessage(error, t));
        setIsLoading(false);
      });

    return () => {
      cancelled = true;
      epochRef.current += 1;
    };
  }, [isTerminal, reloadNonce, runId, t]);

  const reload = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  const applyRecommendation = useCallback(
    async (recommendationId: string) => {
      if (!evalRecord || applyingRecommendationId !== null) return;
      const target = evalRecord.recommendations.find(
        (rec) => rec.id === recommendationId,
      );
      if (!target || target.applied) return;

      const requestRunId = runId;
      setApplyingRecommendationId(recommendationId);
      setApplyErrorById((prev) => {
        if (!(recommendationId in prev)) return prev;
        const next = { ...prev };
        delete next[recommendationId];
        return next;
      });

      try {
        const updated = await applyRunEvalRecommendation({
          evalId: evalRecord.id,
          recommendationId,
        });
        if (mountedRef.current && activeRunIdRef.current === requestRunId) {
          setEvalRecord(updated);
        }
      } catch (error: unknown) {
        if (mountedRef.current && activeRunIdRef.current === requestRunId) {
          setApplyErrorById((prev) => ({
            ...prev,
            [recommendationId]: getCommandErrorMessage(error, t),
          }));
        }
      } finally {
        if (mountedRef.current && activeRunIdRef.current === requestRunId) {
          setApplyingRecommendationId(null);
        }
      }
    },
    [applyingRecommendationId, evalRecord, runId, t],
  );

  const recalculate = useCallback(async () => {
    if (!isTerminal || isRecalculatingRef.current) return;
    const requestRunId = runId;
    const requestEpoch = epochRef.current;
    isRecalculatingRef.current = true;
    setIsRecalculating(true);
    setRecalculateErrorMessage(null);

    try {
      const updated = await recalculateWorkflowRunEval({ runId: requestRunId });
      if (epochRef.current === requestEpoch) {
        setEvalRecord(updated);
      }
    } catch (error: unknown) {
      if (epochRef.current === requestEpoch) {
        setRecalculateErrorMessage(getCommandErrorMessage(error, t));
      }
    } finally {
      if (epochRef.current === requestEpoch) {
        isRecalculatingRef.current = false;
        setIsRecalculating(false);
      }
    }
  }, [isTerminal, runId, t]);

  return {
    evalRecord,
    telemetry,
    isLoading,
    errorMessage,
    applyingRecommendationId,
    applyErrorById,
    isRecalculating,
    recalculateErrorMessage,
    applyRecommendation,
    recalculate,
    reload,
  };
}
