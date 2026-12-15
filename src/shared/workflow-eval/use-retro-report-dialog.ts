import { useEffect, useRef, useState } from "react";

import { getCommandErrorMessage } from "../commands/command-error";
import { copyTextToClipboard } from "../commands/copy-text-to-clipboard";
import {
  listProjects,
  type ProjectListItem,
} from "../commands/project-management-commands";
import {
  generateRetroReport,
  launchRetroDeepDiveSession,
  listRetroReports,
  type RetroDimensionKey,
  type RetroReportRecord,
  type RetroScope,
} from "../commands/workflow-eval-commands";
import { useI18n } from "../i18n/i18n";
import { formatRetroReportMarkdown } from "./retro-markdown";

function buildInitialExpanded(
  report: RetroReportRecord | null,
): Record<RetroDimensionKey, boolean> {
  const result: Record<RetroDimensionKey, boolean> = {
    navigation: false,
    automation_checks: false,
    conventions: false,
    agents_md: false,
    tool_economy: false,
    gate_config: false,
    error_recovery: false,
  };
  if (!report) return result;
  for (const bucket of report.dimensions) {
    if (bucket.items.length > 0) {
      result[bucket.dimension] = true;
    }
  }
  return result;
}

export interface UseRetroReportDialogOptions {
  open: boolean;
  scope: RetroScope;
  projectId: number | null;
  workflowDefinitionId: number | null;
  runId: number | null;
  onOpenDeepDiveSession?: (sessionId: number) => void;
}

export function useRetroReportDialog({
  open,
  scope,
  projectId,
  workflowDefinitionId,
  runId,
  onOpenDeepDiveSession,
}: UseRetroReportDialogOptions) {
  const { t } = useI18n();
  const [projects, setProjects] = useState<ProjectListItem[]>([]);
  const [projectSelection, setProjectSelection] = useState<{
    baseProjectId: number | null;
    chosenId: number | null;
  }>({ baseProjectId: projectId, chosenId: null });
  const [report, setReport] = useState<RetroReportRecord | null>(null);
  const [loadedQueryKey, setLoadedQueryKey] = useState<string | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isLaunching, setIsLaunching] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [expandedDims, setExpandedDims] = useState<
    Record<RetroDimensionKey, boolean>
  >(() => buildInitialExpanded(null));

  const copyTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const userChosenId =
    projectSelection.baseProjectId === projectId
      ? projectSelection.chosenId
      : null;

  const setSelectedProjectId = (nextProjectId: number) => {
    setProjectSelection({
      baseProjectId: projectId,
      chosenId: nextProjectId,
    });
  };

  useEffect(() => {
    if (!open || scope !== "workflow_aggregate") return;
    let cancelled = false;
    void listProjects()
      .then((res) => {
        if (!cancelled) {
          setProjects(res.projects);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setProjects([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, scope]);

  const effectiveProjectId =
    userChosenId ??
    projectId ??
    (scope === "workflow_aggregate" ? (projects[0]?.id ?? null) : null);

  const queryKey =
    open && effectiveProjectId != null
      ? `${effectiveProjectId}:${scope}:${workflowDefinitionId ?? ""}:${runId ?? ""}`
      : null;

  useEffect(() => {
    if (queryKey === null || effectiveProjectId == null) {
      return;
    }

    let cancelled = false;
    const filterRunId = scope === "single_run" ? runId : null;

    void listRetroReports({
      projectId: effectiveProjectId,
      workflowDefinitionId,
      runId: filterRunId,
      limit: 10,
    })
      .then((res) => {
        if (cancelled) return;
        const matched =
          res.reports.find((item) => item.scope === scope) ?? null;
        setReport(matched);
        setExpandedDims(buildInitialExpanded(matched));
        setErrorMessage(null);
        setLoadedQueryKey(queryKey);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setReport(null);
        setErrorMessage(getCommandErrorMessage(error, t));
        setLoadedQueryKey(queryKey);
      });

    return () => {
      cancelled = true;
    };
  }, [effectiveProjectId, queryKey, runId, scope, t, workflowDefinitionId]);

  const isLoading = queryKey !== null && loadedQueryKey !== queryKey;

  async function handleGenerate() {
    if (effectiveProjectId == null || isGenerating) return;
    setIsGenerating(true);
    setErrorMessage(null);
    try {
      const created = await generateRetroReport({
        projectId: effectiveProjectId,
        workflowDefinitionId,
        runId: scope === "single_run" ? runId : null,
      });
      if (mountedRef.current) {
        setReport(created);
        setExpandedDims(buildInitialExpanded(created));
      }
    } catch (error: unknown) {
      if (mountedRef.current) {
        setErrorMessage(getCommandErrorMessage(error, t));
      }
    } finally {
      if (mountedRef.current) setIsGenerating(false);
    }
  }

  async function handleCopyMarkdown() {
    if (!report) return;
    const ok = await copyTextToClipboard(formatRetroReportMarkdown(report, t));
    if (!mountedRef.current) return;
    if (!ok) {
      setErrorMessage(t("agentsFeature.workflowRun.retroCopyFailed"));
      return;
    }
    setCopied(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) setCopied(false);
    }, 2_000);
  }

  async function handleLaunchDeepDive() {
    if (!report || isLaunching) return;
    setIsLaunching(true);
    setErrorMessage(null);
    try {
      const res = await launchRetroDeepDiveSession({ reportId: report.id });
      if (mountedRef.current) {
        setReport((curr) =>
          curr && curr.id === res.reportId
            ? { ...curr, deepDiveSessionId: res.sessionId }
            : curr,
        );
        onOpenDeepDiveSession?.(res.sessionId);
      }
    } catch (error: unknown) {
      if (mountedRef.current) {
        setErrorMessage(getCommandErrorMessage(error, t));
      }
    } finally {
      if (mountedRef.current) setIsLaunching(false);
    }
  }

  function toggleDimension(dimension: RetroDimensionKey) {
    setExpandedDims((prev) => ({
      ...prev,
      [dimension]: !prev[dimension],
    }));
  }

  return {
    projects,
    effectiveProjectId,
    setSelectedProjectId,
    report,
    isLoading,
    isGenerating,
    isLaunching,
    errorMessage,
    copied,
    expandedDims,
    toggleDimension,
    handleGenerate,
    handleCopyMarkdown,
    handleLaunchDeepDive,
  };
}
