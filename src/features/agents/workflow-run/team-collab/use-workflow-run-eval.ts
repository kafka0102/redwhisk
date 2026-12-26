import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { getCommandErrorMessage } from "../../../../shared/commands/command-error";
import {
  applyRunEvalRecommendation,
  getWorkflowRunTelemetryAndEval,
  launchRunManualRetro,
  previewRunEvalRecommendation,
  recalculateWorkflowRunEval,
  type LaunchRunManualRetroInput,
  type LaunchRunManualRetroResponse,
  type PreviewRunEvalRecommendationInput,
  type RunEvalRecommendationPreview,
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

export interface ApplyRecommendationParams {
  recommendationId: string;
  anchorId?: string | null;
  instructionText?: string | null;
}

export interface UseWorkflowRunEvalOptions {
  runId: number;
  status: WorkflowRunStatus;
  onManualRetroLaunched?: (sessionId: number) => void;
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
  isLaunchingManualRetro: boolean;
  manualRetroErrorMessage: string | null;
  previewRecommendation: (
    input: PreviewRunEvalRecommendationInput,
  ) => Promise<RunEvalRecommendationPreview>;
  applyRecommendation: (
    target: string | ApplyRecommendationParams,
  ) => Promise<boolean>;
  launchManualRetro: (
    params: Omit<LaunchRunManualRetroInput, "runId">,
  ) => Promise<LaunchRunManualRetroResponse | null>;
  recalculate: () => Promise<void>;
  reload: () => void;
}

/**
 * 仅在 WorkflowRun 进入终态后拉取并维护 RunEval 评分、Telemetry、模板 Diff 采纳与定向 Retro 启动，防异步竞态。
 */
export function useWorkflowRunEval({
  runId,
  status,
  onManualRetroLaunched,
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
  const [isLaunchingManualRetro, setIsLaunchingManualRetro] = useState(false);
  const [manualRetroErrorMessage, setManualRetroErrorMessage] = useState<
    string | null
  >(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const activeRunIdRef = useRef(runId);
  const epochRef = useRef(0);
  const isRecalculatingRef = useRef(false);
  const isLaunchingRetroRef = useRef(false);
  const mountedRef = useRef(true);
  const onManualRetroLaunchedRef = useRef(onManualRetroLaunched);
  useLayoutEffect(() => {
    onManualRetroLaunchedRef.current = onManualRetroLaunched;
  }, [onManualRetroLaunched]);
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
    isLaunchingRetroRef.current = false;
    setApplyingRecommendationId(null);
    setApplyErrorById({});
    setIsRecalculating(false);
    setRecalculateErrorMessage(null);
    setIsLaunchingManualRetro(false);
    setManualRetroErrorMessage(null);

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

  const previewRecommendation = useCallback(
    (input: PreviewRunEvalRecommendationInput) =>
      previewRunEvalRecommendation(input),
    [],
  );

  const applyRecommendation = useCallback(
    async (target: string | ApplyRecommendationParams): Promise<boolean> => {
      if (!evalRecord || applyingRecommendationId !== null) return false;
      const recommendationId =
        typeof target === "string" ? target : target.recommendationId;
      const targetRec = evalRecord.recommendations.find(
        (rec) => rec.id === recommendationId,
      );
      if (!targetRec || targetRec.applied) return false;

      const requestRunId = runId;
      setApplyingRecommendationId(recommendationId);
      setApplyErrorById((prev) => {
        if (!(recommendationId in prev)) return prev;
        const next = { ...prev };
        delete next[recommendationId];
        return next;
      });

      const input =
        typeof target === "string"
          ? { evalId: evalRecord.id, recommendationId }
          : {
              evalId: evalRecord.id,
              recommendationId,
              ...(target.anchorId !== undefined
                ? { anchorId: target.anchorId }
                : {}),
              ...(target.instructionText !== undefined
                ? { instructionText: target.instructionText }
                : {}),
            };

      try {
        const updated = await applyRunEvalRecommendation(input);
        if (mountedRef.current && activeRunIdRef.current === requestRunId) {
          setEvalRecord(updated);
          return true;
        }
        return false;
      } catch (error: unknown) {
        if (mountedRef.current && activeRunIdRef.current === requestRunId) {
          setApplyErrorById((prev) => ({
            ...prev,
            [recommendationId]: getCommandErrorMessage(error, t),
          }));
        }
        return false;
      } finally {
        if (mountedRef.current && activeRunIdRef.current === requestRunId) {
          setApplyingRecommendationId(null);
        }
      }
    },
    [applyingRecommendationId, evalRecord, runId, t],
  );

  const launchManualRetro = useCallback(
    async (
      params: Omit<LaunchRunManualRetroInput, "runId">,
    ): Promise<LaunchRunManualRetroResponse | null> => {
      if (!isTerminal || isLaunchingRetroRef.current) return null;
      const requestEpoch = epochRef.current;
      isLaunchingRetroRef.current = true;
      setIsLaunchingManualRetro(true);
      setManualRetroErrorMessage(null);

      try {
        const res = await launchRunManualRetro({ runId, ...params });
        if (mountedRef.current && epochRef.current === requestEpoch) {
          onManualRetroLaunchedRef.current?.(res.sessionId);
          return res;
        }
        return null;
      } catch (error: unknown) {
        if (mountedRef.current && epochRef.current === requestEpoch) {
          setManualRetroErrorMessage(getCommandErrorMessage(error, t));
        }
        return null;
      } finally {
        if (mountedRef.current && epochRef.current === requestEpoch) {
          isLaunchingRetroRef.current = false;
          setIsLaunchingManualRetro(false);
        }
      }
    },
    [isTerminal, runId, t],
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
    isLaunchingManualRetro,
    manualRetroErrorMessage,
    previewRecommendation,
    applyRecommendation,
    launchManualRetro,
    recalculate,
    reload,
  };
}
